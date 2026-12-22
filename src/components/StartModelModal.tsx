import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Copy, Cpu, ExternalLink, FolderOpen, Play, Rocket, RotateCcw } from "lucide-react";
import { LogConsole } from "./LogConsole";
import { CopyErrorButton } from "./CopyErrorButton";
import { Badge, Button, Field, Modal, Switch, cx, inputClass } from "./ui";
import { ContextBudgetHint } from "./ContextBudgetHint";
import { useToast } from "./toast";
import { api, errText, type Config, type ContextPlanParams, type ModelEntry, type StartFailure } from "../lib/api";
import { copyText } from "../lib/clipboard";
import { formatBytes, parseArgs } from "../lib/format";
import { usePageLive } from "../lib/usePageLive";
import { useI18n } from "../lib/i18n";

type Phase = "form" | "starting" | "error";

interface FieldErrors {
  alias?: string;
  timeout?: string;
  ctx?: string;
  nPredict?: string;
  nGpuLayers?: string;
}

function parseIntStrict(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^-?\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isSafeInteger(n) ? n : null;
}

/**
 * Start-configuration modal (design doc §8.2 / M1):
 * confirm per-launch parameters, then spawn llama-server and wait for /health.
 */
export function StartModelModal({
  model,
  config,
  onClose,
  onGoSettings,
}: {
  model: ModelEntry | null;
  config?: Config;
  onClose: () => void;
  onGoSettings: () => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();
  const vramQuery = useQuery({ queryKey: ["vram"], queryFn: api.getVramTotalBytes, staleTime: 30_000 });
  const vramBytes = vramQuery.data ?? null;

  const [alias, setAlias] = useState("");
  const [timeoutSec, setTimeoutSec] = useState("120");
  const [ctxSize, setCtxSize] = useState("4096");
  const [ctxAuto, setCtxAuto] = useState(true);
  const [nPredict, setNPredict] = useState("-1");
  const [nGpuLayers, setNGpuLayers] = useState("999");
  const [extraArgs, setExtraArgs] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});

  const [phase, setPhase] = useState<Phase>("form");
  const [failure, setFailure] = useState<StartFailure | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [liveLogs, setLiveLogs] = useState<string[]>([]);
  const busyRef = useRef(false);
  const failureRef = useRef<HTMLDivElement>(null);

  // Reset the form whenever a different model is opened.
  useEffect(() => {
    if (!model) return;
    setAlias(model.name);
    setTimeoutSec(String(config?.default_start_timeout_sec ?? 120));
    setCtxSize(String(model.ctx_size));
    setCtxAuto(model.ctx_size_auto ?? false);
    setNPredict(String(model.n_predict));
    setNGpuLayers(String(model.n_gpu_layers));
    setExtraArgs(model.extra_args.join(" "));
    setErrors({});
    setFailure(null);
    setPhase("form");
    setElapsedMs(0);
    setLiveLogs([]);
  }, [model, config?.default_start_timeout_sec]);

  // Poll the in-memory log ring while starting so the modal shows live tail lines.
  // Pause while the window is hidden/unfocused.
  const live = usePageLive(phase === "starting");
  useEffect(() => {
    if (phase !== "starting" || !live) return;
    let cancelled = false;
    const pull = async () => {
      try {
        const lines = await api.getActiveLogs(10);
        if (!cancelled) setLiveLogs(lines);
      } catch {
        /* transient — next tick retries */
      }
    };
    void pull();
    const timer = window.setInterval(() => void pull(), 600);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [phase, live]);

  // Bring the failure panel (log path + tail) into view when startup fails.
  useEffect(() => {
    if (phase === "error") {
      failureRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [phase, failure]);

  // Elapsed timer while waiting for /health.
  useEffect(() => {
    if (phase !== "starting") return;
    const started = Date.now();
    setElapsedMs(0);
    const timer = window.setInterval(() => setElapsedMs(Date.now() - started), 200);
    return () => window.clearInterval(timer);
  }, [phase]);

  const planParams = useMemo<ContextPlanParams | null>(() => {
    if (!model) return null;
    const args = parseArgs(extraArgs);
    if (args.some((a) => /[\u0000-\u001F\u007F-\u009F]/.test(a))) return null;
    if (args.reduce((n, a) => n + Array.from(a).length, 0) > 4096) return null;
    const params: ContextPlanParams = { ctx_size_auto: ctxAuto, extra_args: args };
    const ngl = parseIntStrict(nGpuLayers);
    if (ngl !== null && ngl >= -1 && ngl <= 99_999) params.n_gpu_layers = ngl;
    if (!ctxAuto) {
      const ctx = parseIntStrict(ctxSize);
      if (ctx === null || ctx < 128 || ctx > 4_194_304) return null;
      params.ctx_size = ctx;
    }
    return params;
  }, [model, ctxAuto, ctxSize, nGpuLayers, extraArgs]);

  const planQuery = useQuery({
    queryKey: ["contextPlan", model?.id ?? "", planParams, "start"],
    queryFn: () => api.getContextPlan(model!.id, planParams!),
    enabled: model !== null && planParams !== null && phase !== "starting",
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  if (!model) return null;

  const starting = phase === "starting";
  const hasBinary = Boolean(config?.llama_server_path?.trim());
  const bigMoe = model.is_moe && vramBytes !== null && model.size_bytes > vramBytes;

  const validate = (): { ok: true; values: { timeout: number; ctx: number; np: number; ngl: number } } | { ok: false } => {
    const next: FieldErrors = {};
    const aliasTrimmed = alias.trim();
    if (aliasTrimmed.length > 120) next.alias = t("别名不能超过 120 个字符");
    else if ([...aliasTrimmed].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f)) next.alias = t("别名不能包含控制字符");
    const timeout = parseIntStrict(timeoutSec);
    if (timeout === null || timeout < 1 || timeout > 3600) next.timeout = t("启动超时需在 1-3600 秒之间");
    const ctx = parseIntStrict(ctxSize);
    if (!ctxAuto && (ctx === null || ctx < 128 || ctx > 4_194_304)) next.ctx = t("需在 128-4194304 之间");
    const np = parseIntStrict(nPredict);
    if (np === null || np < -1) next.nPredict = t("-1 表示不限制，或填写非负整数");
    const ngl = parseIntStrict(nGpuLayers);
    if (ngl === null || ngl < -1 || ngl > 99_999) next.nGpuLayers = t("需在 -1-99999 之间");
    setErrors(next);
    if (Object.keys(next).length > 0) return { ok: false };
    return { ok: true, values: { timeout: timeout!, ctx: ctxAuto ? model.ctx_size : ctx!, np: np!, ngl: ngl! } };
  };

  const handleStart = async () => {
    if (busyRef.current) return;
    if (!hasBinary) {
      toast("error", t("尚未配置 llama-server.exe，请先在设置页配置"));
      return;
    }
    const checked = validate();
    if (!checked.ok) return;
    busyRef.current = true;
    setPhase("starting");
    setFailure(null);
    setElapsedMs(0);
    try {
      const result = await api.startModel(model.id, {
        alias: alias.trim() || undefined,
        timeout_sec: checked.values.timeout,
        ...(ctxAuto ? {} : { ctx_size: checked.values.ctx }),
        n_predict: checked.values.np,
        n_gpu_layers: checked.values.ngl,
        extra_args: parseArgs(extraArgs),
      });
      if (result.ok) {
        toast("success", t("已启动「{name}」，llama-server 监听 127.0.0.1:{port}", { name: model.name, port: result.instance.port }));
        await queryClient.invalidateQueries({ queryKey: ["active"] });
        onClose();
        return;
      }
      setFailure(result.error);
      setPhase("error");
      void queryClient.invalidateQueries({ queryKey: ["active"] });
    } catch (err) {
      setFailure({ code: "internal", message: errText(err), log_path: null, log_tail: [] });
      setPhase("error");
    } finally {
      busyRef.current = false;
    }
  };

  const copyLogPath = async () => {
    if (!failure?.log_path) return;
    const ok = await copyText(failure.log_path);
    toast(ok ? "success" : "error", ok ? t("已复制日志文件路径") : t("复制失败，请手动选择路径"));
  };

  const openLogDir = async () => {
    if (!failure?.log_path) return;
    try {
      await api.revealPath(failure.log_path);
    } catch (err) {
      toast("error", errText(err));
    }
  };

  const timeoutNum = parseIntStrict(timeoutSec) ?? 120;
  const elapsedSec = (elapsedMs / 1000).toFixed(1);

  return (
    <Modal
      open
      onClose={() => {
        if (!starting) onClose();
      }}
      title={t("启动模型")}
      subtitle={t("确认本次启动参数后，LlamaValet 将停止当前实例（若有）并启动 llama-server 提供推理服务。")}
      icon={<Play className="h-[18px] w-[18px]" />}
      size="lg"
      closeOnBackdrop={!starting}
      footer={
        phase === "error" ? (
          <>
            <Button variant="ghost" onClick={onClose}>
              {t("关闭")}</Button>
            <Button variant="primary" icon={<RotateCcw className="h-4 w-4" />} onClick={() => void handleStart()}>
              {t("重试启动")}</Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose} disabled={starting}>
              {t("取消")}</Button>
            <Button
              variant="primary"
              icon={<Rocket className="h-4 w-4" />}
              loading={starting}
              disabled={!hasBinary}
              onClick={() => void handleStart()}
            >
              {starting ? t("正在启动…") : t("启动推理服务")}
            </Button>
          </>
        )
      }
    >
      <div>
        {/* Model summary */}
        <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="break-all text-[13.5px] font-semibold text-slate-900">{model.name}</span>
            {model.quantization ? <Badge tone="violet">{model.quantization}</Badge> : null}
            <span className="ml-auto shrink-0 text-[12px] tabular-nums text-slate-500">{formatBytes(model.size_bytes)}</span>
          </div>
          <div className="mt-1.5 break-all font-mono text-[11.5px] leading-4 text-slate-500">{model.primary_file}</div>
          {model.shard_count > 1 && (
            <div className="mt-1 text-[11.5px] text-slate-500">{t("共 {shard_count}个分片，llama-server 将加载主文件并自动读取其余分片", { shard_count: model.shard_count })}</div>
          )}
        </div>

        {!hasBinary && (
          <div className="mt-5 flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3.5 text-[12.5px] leading-5 text-amber-800">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <div className="min-w-0 flex-1">
              {t("尚未配置")}{" "}<span className="font-mono">llama-server.exe</span> {t("路径，无法启动模型。")}</div>
            <Button variant="secondary" size="sm" onClick={onGoSettings} className="shrink-0">
              {t("去设置")}</Button>
          </div>
        )}

        {bigMoe && (
          <div className="mt-5 flex items-start gap-2.5 rounded-xl border border-sky-200 bg-sky-50/80 px-4 py-3.5 text-[12.5px] leading-5 text-sky-900">
            <Cpu className="mt-0.5 h-4 w-4 shrink-0 text-sky-600" />
            <div className="min-w-0 flex-1">
              <div className="font-medium">
                {t("MoE 架构 · 模型体积 {formatBytes}大于显存 {formatBytes1}", { formatBytes: formatBytes(model.size_bytes), formatBytes1: formatBytes(vramBytes ?? 0) })}</div>
              <div className="mt-0.5 text-sky-800/80">
                {t("默认启动参数已改用")}{" "}<span className="font-mono">--n-cpu-moe 999</span>{t("：专家权重保留在 CPU，其余层由 llama.cpp 自动卸载到 GPU； 不再传")}<span className="font-mono">--n-gpu-layers 999</span>{t("，避免显存不足导致启动失败。")}</div>
            </div>
          </div>
        )}

        {/* Alias */}
        <div className="mt-6">
          <Field
            label={t("别名 --alias")}
            error={errors.alias}
            hint={t("API 请求中 model 字段使用的名称；留空则默认与模型名称相同")}
          >
            <input
              className={cx(inputClass, errors.alias && "border-rose-300 focus:border-rose-400 focus:ring-rose-500/20")}
              value={alias}
              disabled={starting}
              onChange={(e) => {
                setAlias(e.target.value);
                setErrors((prev) => ({ ...prev, alias: undefined }));
              }}
              placeholder={model.name}
              spellCheck={false}
            />
          </Field>
        </div>

        {/* Launch params */}
        <div className="mt-5 grid grid-cols-1 gap-x-5 gap-y-5 sm:grid-cols-2">
          <Field label={t("启动超时（秒）")} error={errors.timeout} hint={t("等待 /health 就绪的最长时间")}>
            <input
              className={cx(inputClass, "font-mono tabular-nums", errors.timeout && "border-rose-300 focus:border-rose-400 focus:ring-rose-500/20")}
              type="number"
              min={1}
              max={3600}
              value={timeoutSec}
              disabled={starting}
              onChange={(e) => {
                setTimeoutSec(e.target.value);
                setErrors((prev) => ({ ...prev, timeout: undefined }));
              }}
            />
          </Field>
          <Field
            label={t("上下文长度 --ctx-size")}
            error={errors.ctx}
            hint={ctxAuto ? t("自动模式：按模型原生上下文与当前可用显存/内存选择") : t("手动输入上下文长度；关闭自动后可设置，建议至少 32768 以适配主流 Agent")}
          >
            <input
              className={cx(inputClass, "font-mono tabular-nums", errors.ctx && "border-rose-300 focus:border-rose-400 focus:ring-rose-500/20", ctxAuto && "disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-500")}
              type="number"
              min={128}
              value={ctxAuto ? String(planQuery.data?.ctx_size ?? model.ctx_size) : ctxSize}
              disabled={starting || ctxAuto}
              onChange={(e) => {
                setCtxSize(e.target.value);
                setErrors((prev) => ({ ...prev, ctx: undefined }));
              }}
            />
          </Field>
          <Field label={t("最大生成 --n-predict")} error={errors.nPredict} hint={t("-1 表示不限制")}>
            <input
              className={cx(inputClass, "font-mono tabular-nums", errors.nPredict && "border-rose-300 focus:border-rose-400 focus:ring-rose-500/20")}
              type="number"
              min={-1}
              value={nPredict}
              disabled={starting}
              onChange={(e) => {
                setNPredict(e.target.value);
                setErrors((prev) => ({ ...prev, nPredict: undefined }));
              }}
            />
          </Field>
          <Field
            label={t("GPU 层数 --n-gpu-layers")}
            error={errors.nGpuLayers}
            hint={
              nGpuLayers.trim() === "-1"
                ? t("auto：不传 --n-gpu-layers，由 llama.cpp 自动决定卸载层数（大 MoE 模型默认）")
                : t("999 表示全部卸载到 GPU；-1 表示不传 --n-gpu-layers，由 llama.cpp 自动决定")
            }
          >
            <input
              className={cx(inputClass, "font-mono tabular-nums", errors.nGpuLayers && "border-rose-300 focus:border-rose-400 focus:ring-rose-500/20")}
              type="number"
              min={-1}
              value={nGpuLayers}
              disabled={starting}
              onChange={(e) => {
                setNGpuLayers(e.target.value);
                setErrors((prev) => ({ ...prev, nGpuLayers: undefined }));
              }}
            />
          </Field>
        </div>

        <div className="mt-5 flex items-center justify-between gap-4 rounded-xl border border-slate-200 px-4 py-3">
          <div className="min-w-0">
            <div className="text-[13px] font-medium text-slate-700">{t("自动上下文长度（推荐）")}</div>
            <div className="mt-0.5 text-[11.5px] leading-5 text-slate-500">
              {t("根据模型原生上下文、KV 缓存估算与当前可用显存/内存自动选择，兼顾主流 Agent 需求与资源安全")}
            </div>
          </div>
          <Switch
            checked={ctxAuto}
            onChange={(next) => {
              if (!next && planQuery.data) setCtxSize(String(planQuery.data.ctx_size));
              setCtxAuto(next);
            }}
            label={t("自动上下文长度（推荐）")}
          />
        </div>
        {planQuery.data && <ContextBudgetHint plan={planQuery.data} />}
        {planQuery.error && (
          <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-[12px] text-rose-700">
            {errText(planQuery.error)}
          </div>
        )}

        <div className="mt-5">
          <Field
            label={t("自定义参数（extra_args）")}
            hint={t("追加到命令行末尾，空白分隔；含空格的参数用英文双引号包裹。基础参数已包含 --model / --host 127.0.0.1 / --port 8080 / --ctx-size / --n-predict / --metrics；--n-gpu-layers 仅在层数 ≥ 0 时传入。")}
          >
            <textarea
              className={cx(inputClass, "h-auto min-h-[64px] resize-y py-2 font-mono text-[12px] leading-5")}
              value={extraArgs}
              disabled={starting}
              onChange={(e) => setExtraArgs(e.target.value)}
              placeholder={t("例如 --threads 8 --flash-attn on --cache-type-k q8_0")}
              spellCheck={false}
            />
          </Field>
        </div>

        <p className="mt-4 text-[11.5px] leading-5 text-slate-400">
          {t("以上参数仅对本次启动生效，不会修改模型登记的默认值；要保存默认值请使用行内的「编辑参数」。")}
          {ctxAuto && ` ${t("仅本次启动覆盖；切换自动只会影响本次启动，不会修改模型默认值")}`}</p>

        {/* Starting indicator */}
        {starting && (
          <div className="mt-5 rounded-xl border border-indigo-200 bg-indigo-50/70 px-4 py-4">
            <div className="flex items-center gap-2 text-[13px] font-medium text-indigo-700">
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-indigo-400 opacity-70" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-indigo-500" />
              </span>
              {t("正在启动 llama-server 并等待 /health 就绪…")}<span className="ml-auto font-mono text-[12px] tabular-nums text-indigo-600">
                {elapsedSec}s / {timeoutNum}s
              </span>
            </div>
            <div className="relative mt-3 h-1.5 overflow-hidden rounded-full bg-indigo-100">
              <div className="animate-scan-sweep absolute inset-y-0 w-2/5 rounded-full bg-gradient-to-r from-indigo-500 to-violet-500" />
            </div>
            <p className="mt-2 text-[11.5px] text-indigo-700/80">{t("加载大模型可能需要数十秒，请保持窗口开启。")}</p>
            {liveLogs.length > 0 && (
              <LogConsole lines={liveLogs} className="mt-3 max-h-40" emptyText={t("等待 llama-server 日志输出…")} />
            )}
          </div>
        )}

        {/* Failure panel */}
        {phase === "error" && failure && (
          <div ref={failureRef} className="mt-5 overflow-hidden rounded-xl border border-rose-200 bg-rose-50/70">
            <div className="flex items-start gap-2.5 px-4 py-3">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-semibold text-rose-700">{t("启动失败")}</div>
                <div className="mt-0.5 break-words text-[12.5px] leading-5 text-rose-700/90">{failure.message}</div>
                <CopyErrorButton
                  className="mt-2"
                  title={t("llama-server 启动失败")}
                  message={failure.message}
                  logPath={failure.log_path}
                  logTail={failure.log_tail}
                  extra={{
                    模型: model?.name ?? "",
                    主文件: model?.primary_file ?? "",
                    上下文: ctxAuto ? planQuery.data?.ctx_size ?? model?.ctx_size : parseIntStrict(ctxSize) ?? model?.ctx_size,
                  }}
                />
              </div>
            </div>
            {failure.log_path && (
              <div className="border-t border-rose-200/70 px-4 py-2.5">
                <div className="text-[11px] font-medium text-rose-600/80">{t("日志文件")}</div>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <span className="min-w-0 flex-1 break-all font-mono text-[11.5px] text-slate-700">{failure.log_path}</span>
                  <Button variant="secondary" size="sm" icon={<Copy className="h-3.5 w-3.5" />} onClick={() => void copyLogPath()}>
                    {t("复制路径")}</Button>
                  <Button variant="secondary" size="sm" icon={<FolderOpen className="h-3.5 w-3.5" />} onClick={() => void openLogDir()}>
                    {t("打开所在目录")}</Button>
                </div>
              </div>
            )}
            <div className="border-t border-rose-200/70 px-4 py-2.5">
              <div className="text-[11px] font-medium text-rose-600/80">
                {t("日志尾部{p}", { p: failure.log_tail.length > 0 ? t("（最后 {length} 行）", { length: failure.log_tail.length }) : "" })}
              </div>
              {failure.log_tail.length > 0 ? (
                <pre className="app-scroll mt-1.5 max-h-48 overflow-auto rounded-lg bg-slate-950 px-3 py-2 font-mono text-[11px] leading-4 text-slate-200">
                  {failure.log_tail.join("\n")}
                </pre>
              ) : (
                <div className="mt-1 font-mono text-[11.5px] text-slate-500">{t("（暂无日志输出）")}</div>
              )}
            </div>
          </div>
        )}

        {phase === "form" && (
          <div className="mt-5 flex items-center gap-1.5 text-[11.5px] text-slate-400">
            <ExternalLink className="h-3.5 w-3.5" />
            {t("启动成功后 llama-server 监听")}{" "}<span className="font-mono text-slate-500">http://127.0.0.1:8080</span>{t("（不对局域网暴露）")}</div>
        )}
      </div>
    </Modal>
  );
}

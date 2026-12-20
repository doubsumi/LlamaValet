import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Copy, FolderOpen, Loader2, MessagesSquare, Square, Terminal } from "lucide-react";
import { PageHeader } from "../components/PageHeader";
import { LogConsole } from "../components/LogConsole";
import { Badge, Button, Card, Dot, EmptyState } from "../components/ui";
import { useToast } from "../components/toast";
import { api, errText, type ActiveInstance } from "../lib/api";
import { copyText } from "../lib/clipboard";
import { formatNumber, formatRatioPercent, formatSpeed } from "../lib/format";
import { usePageLive } from "../lib/usePageLive";
import { useI18n } from "../lib/i18n";

const STATE_META: Record<ActiveInstance["state"], { label: string; tone: "emerald" | "amber" | "rose" }> = {
  starting: { label: "Starting", tone: "amber" },
  running: { label: "Running", tone: "emerald" },
  stopping: { label: "Stopping", tone: "amber" },
  failed: { label: "Failed", tone: "rose" },
};

export function SessionsPage({ isActive }: { isActive: boolean }) {
  const { t } = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();
  const live = usePageLive(isActive);
  const activeQuery = useQuery({
    queryKey: ["active"],
    queryFn: api.getActiveInstance,
    enabled: isActive,
    refetchInterval: live ? 1500 : false,
  });
  const active = activeQuery.data ?? null;
  const snapshot = active?.snapshot ?? null;
  const genSpeed =
    snapshot?.live_generation_tps ??
    (snapshot && snapshot.generated_tokens_total > 0 ? snapshot.predicted_tokens_seconds : null);
  const liveTokens = snapshot?.live_generation_tokens ?? null;
  const [showRaw, setShowRaw] = useState(false);
  const logsQuery = useQuery({
    queryKey: ["active-logs", "sessions"],
    queryFn: () => api.getActiveLogs(200),
    enabled: isActive && Boolean(active),
    refetchInterval: live && active ? 800 : false,
  });
  const lines = logsQuery.data ?? [];

  const copyPath = async () => {
    if (!active?.log_file) return;
    const ok = await copyText(active.log_file);
    toast(ok ? "success" : "error", ok ? t("已复制日志文件路径") : t("复制失败，请手动选择路径"));
  };

  const openDir = async () => {
    if (!active?.log_file) return;
    try {
      await api.revealPath(active.log_file);
    } catch (err) {
      toast("error", errText(err));
    }
  };

  const handleStop = async () => {
    try {
      await api.stopActive();
      toast("success", t("已停止 llama-server"));
      await queryClient.invalidateQueries({ queryKey: ["active"] });
    } catch (err) {
      toast("error", errText(err));
    }
  };

  return (
    <div>
      <PageHeader
        title={t("会话")}
        description={t("当前活跃模型上的推理会话：实时推理指标（/metrics 与 /slots）、原始指标数据与 llama-server 日志尾行。")}
      />

      {!active ? (
        <Card>
          <EmptyState
            icon={<MessagesSquare className="h-6 w-6" />}
            title={t("暂无进行中的会话")}
            description={
              <>
                {t("启动模型后，这里会实时展示活跃实例的信息与 llama-server 日志尾行（内存缓冲保留最后 200 行）。")}</>
            }
          />
        </Card>
      ) : (
        <div className="space-y-5">
          <Card className="p-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h2 className="break-all text-[19px] font-semibold leading-tight text-slate-900">{active.model_name}</h2>
                  <Badge tone={STATE_META[active.state].tone}>
                    <Dot tone={STATE_META[active.state].tone} pulse={active.state === "running" || active.state === "starting"} />
                    {STATE_META[active.state].label}
                  </Badge>
                  {active.quantization && <Badge tone="violet">{active.quantization}</Badge>}
                </div>
                <p className="mt-1.5 text-[12.5px] text-slate-500">
                  <span className="font-mono">PID {active.pid}</span>
                  <span className="mx-2 text-slate-300">·</span>
                  <span className="font-mono">http://127.0.0.1:{active.port}</span>
                  <span className="mx-2 text-slate-300">·</span>
                  {t("启动于")}{" "}<span className="tabular-nums">{active.started_at.replace("T", " ").slice(0, 19)}</span>
                </p>
                {active.state === "failed" && active.error && (
                  <p className="mt-2 break-words text-[12.5px] leading-5 text-rose-600">{active.error}</p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {active.state !== "failed" && (
                  <Button variant="danger-soft" size="sm" icon={<Square className="h-3.5 w-3.5 fill-current" />} onClick={() => void handleStop()}>
                    {t("停止服务")}</Button>
                )}
                {active.state === "failed" && (
                  <Button variant="secondary" size="sm" onClick={() => void handleStop()}>
                    {t("清除失败状态")}</Button>
                )}
              </div>
            </div>

            <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <InfoTile label={t("别名 --alias")} value={active.alias || active.model_name} mono />
              <InfoTile label={t("上下文 --ctx-size")} value={String(active.ctx_size)} mono />
              <InfoTile label={t("最大生成 --n-predict")} value={active.n_predict < 0 ? t("-1（不限制）") : String(active.n_predict)} mono />
              <InfoTile
                label={t("GPU 层数 --n-gpu-layers")}
                value={active.n_gpu_layers < 0 ? t("auto（不传该参数）") : String(active.n_gpu_layers)}
                mono
              />
            </div>

            {active.extra_args.length > 0 && (
              <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-2.5 font-mono text-[11.5px] leading-5 text-slate-600">
                extra_args: {active.extra_args.join(" ")}
              </div>
            )}
          </Card>

          <Card className="p-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-[15px] font-semibold text-slate-900">{t("实时推理指标")}</h3>
                  {snapshot && (
                    <span
                      className="text-[11px] text-slate-400"
                      data-tooltip={t("最近一次 /metrics 采样：{sampled_at}", { sampled_at: snapshot.sampled_at })}
                    >
                      {t("采样 {slice}", { slice: snapshot.sampled_at.slice(11, 19) })}</span>
                  )}
                </div>
                <p className="mt-0.5 text-xs text-slate-500">
                  {t("每秒抓取 /metrics 与 /slots；可展开查看原始 Prometheus 文本")}</p>
              </div>
              {snapshot && (
                <Button
                  variant="secondary"
                  size="sm"
                  icon={showRaw ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                  onClick={() => setShowRaw((v) => !v)}
                >
                  {showRaw ? t("收起 /metrics 原始数据") : t("展开 /metrics 原始数据")}
                </Button>
              )}
            </div>

            {active.state !== "running" ? (
              <p className="mt-4 rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-4 py-4 text-[12.5px] text-slate-500">
                {t("实例未运行，暂无实时推理指标。")}</p>
            ) : !snapshot ? (
              <p className="mt-4 flex items-center rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-4 py-4 text-[12.5px] text-slate-500">
                <Loader2 className="mr-2 h-4 w-4 animate-spin text-indigo-500" />
                {t("等待首次 /metrics 采样…")}</p>
            ) : (
              <>
                <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                  <InfoTile label="Prompt Tokens" value={formatNumber(snapshot.prompt_tokens_total)} mono />
                  <InfoTile label="Generated Tokens" value={formatNumber(snapshot.generated_tokens_total)} mono />
                  <InfoTile label={t("Prompt 速度")} value={formatSpeed(snapshot.prompt_tokens_seconds)} mono />
                  <InfoTile label={t("生成速度")} value={formatSpeed(genSpeed)} mono />
                  <InfoTile
                    label={t("KV Cache 占用")}
                    value={
                      snapshot.kv_cache_usage_ratio != null
                        ? formatRatioPercent(snapshot.kv_cache_usage_ratio, 1)
                        : t("—（当前构建未导出）")
                    }
                    mono
                  />
                  <InfoTile
                    label={t("并发槽位 used / total")}
                    value={snapshot.concurrent_slots ? `${snapshot.concurrent_slots[0]} / ${snapshot.concurrent_slots[1]}` : "—"}
                    mono
                  />
                  <InfoTile
                    label={t("正在处理请求")}
                    value={
                      snapshot.requests_processing > 0 && liveTokens != null
                        ? t("{requests_processing}（已解码 {formatNumber}）", { requests_processing: snapshot.requests_processing, formatNumber: formatNumber(liveTokens) })
                        : String(snapshot.requests_processing)
                    }
                    mono
                  />
                  <InfoTile label={t("排队请求")} value={String(snapshot.requests_deferred)} mono />
                </div>
                {showRaw && (
                  <div className="mt-4">
                    <LogConsole lines={snapshot.raw.split("\n").filter(Boolean)} className="h-[260px]" />
                  </div>
                )}
              </>
            )}
          </Card>

          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5">
              <div className="flex items-center gap-2 text-[13px] font-medium text-slate-700">
                <Terminal className="h-4 w-4 text-indigo-500" />
                {t("日志尾行")}<span className="text-[12px] font-normal text-slate-400">
                  {t("· 最后 {length}行（环形缓冲最多 200 行，每 0.8s 刷新）", { length: lines.length })}</span>
              </div>
              <div className="flex items-center gap-2">
                <Button variant="secondary" size="sm" icon={<Copy className="h-3.5 w-3.5" />} onClick={() => void copyPath()}>
                  {t("复制路径")}</Button>
                <Button variant="secondary" size="sm" icon={<FolderOpen className="h-3.5 w-3.5" />} onClick={() => void openDir()}>
                  {t("打开所在目录")}</Button>
              </div>
            </div>
            <div className="px-5 py-4">
              <div className="mb-2.5 break-all font-mono text-[11.5px] text-slate-500">{active.log_file}</div>
              <LogConsole lines={lines} className="h-[44vh] max-h-[460px] min-h-[200px]" />
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}

function InfoTile({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="rounded-xl border border-slate-100 bg-slate-50/70 px-3.5 py-3">
      <div className="text-[11px] text-slate-400">{label}</div>
      <div className={`mt-1 break-all text-[13px] font-medium text-slate-800 ${mono ? "font-mono tabular-nums" : ""}`}>{value}</div>
    </div>
  );
}

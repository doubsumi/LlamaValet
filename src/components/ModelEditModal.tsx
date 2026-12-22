import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FileStack, Info, PencilLine, Save } from "lucide-react";
import { Badge, Button, Field, Modal, Switch, cx, inputClass } from "./ui";
import { api, errText, type ContextPlanParams, type ModelEntry, type ModelPatch } from "../lib/api";
import { ContextBudgetHint } from "./ContextBudgetHint";
import { formatBytes, parseArgs, splitPath } from "../lib/format";
import { useI18n } from "../lib/i18n";

interface Props {
  model: ModelEntry | null;
  onClose: () => void;
  onSaved: (updated: ModelEntry) => void;
}

export function ModelEditModal({ model, onClose, onSaved }: Props) {
  const { t } = useI18n();
  const open = model !== null;
  const [name, setName] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [ctxSize, setCtxSize] = useState("");
  const [ctxAuto, setCtxAuto] = useState(true);
  const [nPredict, setNPredict] = useState("");
  const [nGpuLayers, setNGpuLayers] = useState("");
  const [extraArgs, setExtraArgs] = useState("");
  const [supportsTools, setSupportsTools] = useState(true);
  const [supportsChat, setSupportsChat] = useState(true);
  const [supportsCompletion, setSupportsCompletion] = useState(true);
  const [supportsEmbeddings, setSupportsEmbeddings] = useState(false);
  const [recommended, setRecommended] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!model) return;
    setName(model.name);
    setDisplayName(model.display_name ?? "");
    setCtxSize(String(model.ctx_size));
    setCtxAuto(model.ctx_size_auto ?? false);
    setNPredict(String(model.n_predict));
    setNGpuLayers(String(model.n_gpu_layers));
    setExtraArgs(model.extra_args.join(" "));
    setSupportsTools(model.supports_tools);
    setSupportsChat(model.supports_chat);
    setSupportsCompletion(model.supports_completion);
    setSupportsEmbeddings(model.supports_embeddings);
    setRecommended(model.recommended);
    setError(null);
    setSaving(false);
  }, [model]);

  const planParams = useMemo<ContextPlanParams | null>(() => {
    if (!model) return null;
    const args = parseArgs(extraArgs);
    if (args.some((a) => /[\u0000-\u001F\u007F-\u009F]/.test(a))) return null;
    if (args.reduce((n, a) => n + Array.from(a).length, 0) > 4096) return null;
    const params: ContextPlanParams = { ctx_size_auto: ctxAuto, extra_args: args };
    const ngl = Number(nGpuLayers);
    if (Number.isInteger(ngl) && ngl >= -1 && ngl <= 99_999) params.n_gpu_layers = ngl;
    if (!ctxAuto) {
      const ctx = Number(ctxSize);
      if (!Number.isInteger(ctx) || ctx < 128 || ctx > 4_194_304) return null;
      params.ctx_size = ctx;
    }
    return params;
  }, [model, ctxAuto, ctxSize, nGpuLayers, extraArgs]);

  const planQuery = useQuery({
    queryKey: ["contextPlan", model?.id ?? "", planParams],
    queryFn: () => api.getContextPlan(model!.id, planParams!),
    enabled: open && planParams !== null,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  if (!model) return null;

  const primary = splitPath(model.primary_file);

  const validate = (): ModelPatch | string => {
    const trimmed = name.trim();
    if (!trimmed) return t("模型名称不能为空");
    const ctx = Number(ctxSize);
    if (!ctxAuto && (!Number.isInteger(ctx) || ctx < 128 || ctx > 4_194_304)) return t("上下文长度需为 128-4194304 之间的整数");
    const np = Number(nPredict);
    if (!Number.isInteger(np) || np < -1) return t("n_predict 需为 -1（不限制）或非负整数");
    const ngl = Number(nGpuLayers);
    if (!Number.isInteger(ngl) || ngl < -1 || ngl > 99_999) return t("GPU 层数需为 -1-99999 之间的整数");
    const extraArgsList = parseArgs(extraArgs);
    if (extraArgsList.some((a) => /[\u0000-\u001F\u007F-\u009F]/.test(a))) {
      return t("自定义参数不能包含控制字符");
    }
    if (extraArgsList.reduce((n, a) => n + Array.from(a).length, 0) > 4096) {
      return t("自定义参数总长度不能超过 4096 个字符");
    }
    return {
      name: trimmed,
      display_name: displayName.trim(),
      ...(ctxAuto ? { ctx_size_auto: true } : { ctx_size: ctx, ctx_size_auto: false }),
      n_predict: np,
      n_gpu_layers: ngl,
      extra_args: extraArgsList,
      supports_tools: supportsTools,
      supports_chat: supportsChat,
      supports_completion: supportsCompletion,
      supports_embeddings: supportsEmbeddings,
      recommended,
    };
  };

  const handleSave = async () => {
    const patch = validate();
    if (typeof patch === "string") {
      setError(patch);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const updated = await api.updateModel(model.id, patch);
      onSaved(updated);
    } catch (err) {
      setError(errText(err));
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={saving ? () => {} : onClose}
      title={t("编辑模型参数")}
      subtitle={t("这些参数会在启动该模型时作为默认值使用（由代理自动切换时同样生效）。")}
      icon={<PencilLine className="h-[18px] w-[18px]" />}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            {t("取消")}</Button>
          <Button variant="primary" icon={<Save className="h-4 w-4" />} loading={saving} onClick={handleSave}>
            {t("保存更改")}</Button>
        </>
      }
    >
      {/* Read-only file info */}
      <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3.5">
        <div className="flex items-start gap-2.5">
          <FileStack className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
          <div className="min-w-0 flex-1">
            <div className="break-all font-mono text-[12px] leading-5 text-slate-700">{model.primary_file}</div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {model.quantization && <Badge tone="violet">{model.quantization}</Badge>}
              {model.is_moe && (
                <Badge tone="sky" title={model.architecture ? t("MoE 架构：{architecture}", { architecture: model.architecture }) : t("MoE 架构")}>
                  MoE{model.expert_count ? t(" · {expert_count} 专家", { expert_count: model.expert_count }) : ""}
                </Badge>
              )}
              <Badge tone="slate">{formatBytes(model.size_bytes)}</Badge>
              {model.shard_count > 1 && (
                <Badge tone="sky" title={model.files.join("\n")}>
                  {t("{shard_count}分片", { shard_count: model.shard_count })}</Badge>
              )}
              <span className="ml-auto text-[11px] text-slate-400" data-tooltip={t("添加于 {added_at}", { added_at: model.added_at })}>
                {t("添加于 {slice}", { slice: model.added_at.slice(0, 10) })}</span>
            </div>
          </div>
        </div>
      </div>

      <div className="mt-6 grid grid-cols-1 gap-x-5 gap-y-5 sm:grid-cols-2">
        <Field label={t("模型名称")} hint={t("唯一标识，也是 Agent 请求中 model 字段使用的名称；量化与参数规模始终依据模型文件名，不随名称修改")}>
          <input
            className={inputClass}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("例如 Qwen2.5-7B-Instruct-Q4_K_M")}
            spellCheck={false}
            autoFocus
          />
        </Field>
        <Field label={t("显示名称（可选）")} hint={t("仅用于界面与 /api/agent/config 的 display_name；留空自动生成")}>
          <input
            className={inputClass}
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder={t("例如 Qwen2.5-7B-Instruct (Q4_K_M)")}
            spellCheck={false}
          />
        </Field>
      </div>

      <div className="mt-5 grid grid-cols-1 gap-x-5 gap-y-5 sm:grid-cols-3">
        <Field
          label={t("上下文长度 --ctx-size")}
          hint={ctxAuto ? t("自动模式：按模型原生上下文与当前可用显存/内存选择") : t("手动输入上下文长度；关闭自动后可设置，建议至少 32768 以适配主流 Agent")}
        >
          <input
            className={cx(inputClass, "font-mono tabular-nums disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-500")}
            type="number"
            min={128}
            disabled={ctxAuto}
            value={ctxAuto ? String(planQuery.data?.ctx_size ?? model.ctx_size) : ctxSize}
            onChange={(e) => setCtxSize(e.target.value)}
          />
        </Field>
        <Field label={t("最大生成 --n-predict")} hint={t("-1 表示不限制")}>
          <input
            className={cx(inputClass, "font-mono tabular-nums")}
            type="number"
            min={-1}
            value={nPredict}
            onChange={(e) => setNPredict(e.target.value)}
          />
        </Field>
        <Field
          label={t("GPU 层数 --n-gpu-layers")}
          hint={nGpuLayers.trim() === "-1" ? t("auto：不传 --n-gpu-layers，由 llama.cpp 自动决定（大 MoE 模型默认）") : t("999 表示全部卸载到 GPU；-1 表示不传 --n-gpu-layers，由 llama.cpp 自动决定")}
        >
          <input
            className={cx(inputClass, "font-mono tabular-nums")}
            type="number"
            min={-1}
            value={nGpuLayers}
            onChange={(e) => setNGpuLayers(e.target.value)}
          />
        </Field>
      </div>

      <div className="mt-5 rounded-xl border border-slate-200">
        <ToggleRow
          label={t("自动上下文长度（推荐）")}
          desc={t("根据模型原生上下文、KV 缓存估算与当前可用显存/内存自动选择，兼顾主流 Agent 需求与资源安全")}
          checked={ctxAuto}
          onChange={(next) => {
            if (!next && planQuery.data) setCtxSize(String(planQuery.data.ctx_size));
            setCtxAuto(next);
          }}
        />
      </div>
      {planQuery.data && <ContextBudgetHint plan={planQuery.data} className="mt-3" />}
      {planQuery.error && (
        <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-[12px] text-rose-700">
          {errText(planQuery.error)}
        </div>
      )}

      <div className="mt-5">
        <Field
          label={t("自定义参数（extra_args）")}
          hint={t("追加到 llama-server 命令行末尾，空白分隔；含空格的参数用英文双引号包裹。基础参数已包含 --model / --host 127.0.0.1 / --port 8080 / --ctx-size / --n-predict / --metrics；--n-gpu-layers 仅在层数 ≥ 0 时传入。")}
        >
          <textarea
            className={cx(inputClass, "h-auto min-h-[68px] resize-y py-2 font-mono text-[12px] leading-5")}
            value={extraArgs}
            onChange={(e) => setExtraArgs(e.target.value)}
            placeholder={t("例如 --threads 8 --flash-attn on --cache-type-k q8_0")}
            spellCheck={false}
          />
        </Field>
      </div>

      {/* Agent capability flags */}
      <div className="mt-6">
        <div className="mb-3 flex items-center gap-1.5 text-[13px] font-medium text-slate-700">
          <Info className="h-3.5 w-3.5 text-slate-400" />
          {t("Agent 能力标签")}<span className="font-normal text-slate-400">{t("（/api/agent/config 中展示给 Agent 客户端）")}</span>
        </div>
        <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
          <ToggleRow
            label={t("推荐模型")}
            desc={t("recommended：告诉 Agent 这是推荐使用的模型")}
            checked={recommended}
            onChange={setRecommended}
          />
          <ToggleRow
            label={t("支持工具调用")}
            desc={t("supports_tools：模型可通过 chat/completions 使用 function calling")}
            checked={supportsTools}
            onChange={setSupportsTools}
          />
          <ToggleRow
            label={t("支持 Chat")}
            desc={t("supports_chat：可作为 /v1/chat/completions 的目标")}
            checked={supportsChat}
            onChange={setSupportsChat}
          />
          <ToggleRow
            label={t("支持 Completion")}
            desc={t("supports_completion：可作为 /v1/completions 的目标")}
            checked={supportsCompletion}
            onChange={setSupportsCompletion}
          />
          <ToggleRow
            label={t("支持 Embeddings")}
            desc={t("supports_embeddings：允许 /v1/embeddings 请求，启动时自动附加 --embedding 进入嵌入模式（如 bge / nomic 等嵌入模型；嵌入模式下不支持对话生成）")}
            checked={supportsEmbeddings}
            onChange={setSupportsEmbeddings}
          />
        </div>
      </div>

      {error && (
        <div className="mt-5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-[13px] leading-5 text-rose-700">
          {error}
        </div>
      )}

      <div className="mt-5 text-[11px] text-slate-400">
        {t("文件目录：")}<span className="font-mono">{primary.dir || "—"}</span>
      </div>
    </Modal>
  );
}

function ToggleRow({
  label,
  desc,
  checked,
  onChange,
}: {
  label: string;
  desc: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 px-5 py-3">
      <div className="min-w-0">
        <div className="text-[13px] font-medium text-slate-700">{label}</div>
        <div className="mt-0.5 truncate text-[11.5px] text-slate-500" data-tooltip={desc}>
          {desc}
        </div>
      </div>
      <Switch checked={checked} onChange={onChange} label={label} />
    </div>
  );
}

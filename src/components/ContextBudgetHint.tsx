import { AlertTriangle, CheckCircle2, Info } from "lucide-react";
import type { ContextPlan } from "../lib/api";
import { formatBytes } from "../lib/format";
import { useI18n, type TranslationKey } from "../lib/i18n";
import { cx } from "./ui";

const ROUTE_LABEL = {
  gpu: "GPU 权重 + GPU KV 缓存",
  gpu_kv_cpu: "GPU 权重 + 系统内存 KV 缓存",
  moe_cpu_experts: "MoE 专家 CPU 卸载 + GPU KV 缓存",
  mixed: "部分 GPU 卸载（权重与 KV 按层分布）",
  cpu: "CPU 推理（权重与 KV 在系统内存）",
} as const satisfies Record<string, TranslationKey>;

/** Context budget preview shared by model editing and launch modals. */
export function ContextBudgetHint({ plan, className }: { plan: ContextPlan; className?: string }) {
  const { t } = useI18n();
  const warnings: string[] = [];

  if (!plan.memory_known) {
    warnings.push(t("暂未获取到可用内存信息，已采用保守上下文"));
  } else if (!plan.model_fits_memory) {
    warnings.push(t("当前可用显存/内存不足以稳定容纳模型权重与运行开销；请关闭其他占用显存/内存的程序，或降低 GPU 层数/更换更小的模型"));
  }
  if (!plan.kv_known) {
    warnings.push(t("未能从 GGUF 元数据估算 KV 缓存，已采用保守上下文"));
  }
  if (plan.auto && plan.ctx_size < 32_768) {
    if (plan.native_context !== null && plan.native_context < 32_768) {
      warnings.push(t("该模型原生上下文仅 {ctx}，低于主流 Agent 推荐的 32K；建议更换支持更长上下文的模型", { ctx: plan.native_context }));
    } else {
      warnings.push(t("受当前可用资源限制，自动上下文为 {ctx}，低于主流 Agent 推荐的 32K；可关闭占用程序或改用更小模型", { ctx: plan.ctx_size }));
    }
  }
  if (!plan.auto && plan.memory_known && plan.kv_known && !plan.fits_budget) {
    warnings.push(t("手动上下文预计 KV 缓存约 {kv}，超出当前可用预算 {budget}；可能启动失败或显存不足，建议降低上下文或开启自动模式", {
      kv: formatBytes(plan.estimated_kv_bytes),
      budget: formatBytes(plan.kv_budget_bytes),
    }));
  }

  const tone = warnings.length > 0 ? "amber" : plan.auto ? "emerald" : "slate";
  const boxClass = cx(
    "mt-4 rounded-xl border px-4 py-3 text-[12px] leading-5",
    tone === "amber" && "border-amber-200 bg-amber-50/80 text-amber-900",
    tone === "emerald" && "border-emerald-200 bg-emerald-50/70 text-emerald-900",
    tone === "slate" && "border-slate-200 bg-slate-50/70 text-slate-700",
    className,
  );

  return (
    <div className={boxClass}>
      <div className="flex items-start gap-2">
        {warnings.length > 0 ? (
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
        ) : plan.auto ? (
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
        ) : (
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="font-medium">
              {plan.auto ? t("自动上下文：{ctx}", { ctx: plan.ctx_size }) : t("手动上下文：{ctx}", { ctx: plan.ctx_size })}
            </span>
            {plan.auto && (
              <span className="text-[11.5px] opacity-75">
                {t("上限 {cap}", { cap: plan.auto_ceiling })}
              </span>
            )}
          </div>
          {plan.kv_known && plan.memory_known && (
            <div className={cx("mt-1", tone === "amber" ? "text-amber-800/85" : tone === "emerald" ? "text-emerald-800/80" : "text-slate-500")}>
              {t("预计 KV 缓存约 {kv}（每 token {per}字节）· 可用预算 {budget}", {
                kv: formatBytes(plan.estimated_kv_bytes),
                per: plan.kv_bytes_per_token ?? 0,
                budget: formatBytes(plan.kv_budget_bytes),
              })}
            </div>
          )}
          <div className={cx("mt-1 text-[11.5px]", tone === "amber" ? "text-amber-800/80" : tone === "emerald" ? "text-emerald-800/75" : "text-slate-500")}>
            {t("路径：{route} · 可用内存 {ram} · 可用显存 {vram}", {
              route: plan.route in ROUTE_LABEL
                ? t(ROUTE_LABEL[plan.route as keyof typeof ROUTE_LABEL])
                : plan.route,
              ram: formatBytes(plan.ram_available_bytes),
              vram: plan.vram_free_bytes === null ? "—" : formatBytes(plan.vram_free_bytes),
            })}
          </div>
          {plan.kv_offload_cpu && (
            <div className="mt-1 text-[11.5px] text-current/80">
              {t("KV 缓存放在系统内存（--no-kv-offload），以在有限显存下获得更长上下文")}
            </div>
          )}
          {warnings.map((w, i) => (
            <div key={i} className="mt-1 font-medium">
              {w}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

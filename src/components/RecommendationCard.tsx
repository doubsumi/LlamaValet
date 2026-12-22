import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, RefreshCw } from "lucide-react";
import { Badge, cx } from "./ui";
import { DownloadProgressPanel } from "./DownloadProgressPanel";
import { useToast } from "./toast";
import { useI18n } from "../lib/i18n";
import { formatBytes } from "../lib/format";
import { approxSizeBytes, recommendationModels } from "../lib/recommendation";
import { api, errText, type CatalogModel, type OnboardingStatus } from "../lib/api";
import { latestGroup, useDownloadJobs } from "../lib/useDownloadJobs";

function fmtGb(v: number): string {
  const rounded = Math.round(v);
  return Math.abs(v - rounded) < 0.05 ? String(rounded) : v.toFixed(1);
}

/**
 * Lightweight recommendation summary from the model recommendation system: one default model
 * (+ optional model) with reason/warnings and a language-matched direct download link.
 * For `no_model` devices it explains the bottleneck and the uninstall cleanup hint instead.
 */
export function RecommendationCard({
  status,
  onOpenUrl,
  onUpdateConfig,
  updatingConfig = false,
  onDownloaded,
  className,
}: {
  status: OnboardingStatus;
  onOpenUrl: (url: string, toastText: string) => void;
  onUpdateConfig?: () => void;
  updatingConfig?: boolean;
  /** Called after an in-app GGUF download completed and was registered. */
  onDownloaded?: () => void;
  className?: string;
}) {
  const { t, lang } = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const allJobs = useDownloadJobs();
  const modelJobs = downloadingKey
    ? latestGroup(allJobs, (j) => j.kind === "gguf" && j.target === downloadingKey)
    : [];
  const downloadOptional = async (m: CatalogModel) => {
    if (downloadingKey) return;
    setDownloadError(null);
    setDownloadingKey(m.key);
    try {
      const res = await api.downloadGgufModel(m.key, lang);
      void queryClient.invalidateQueries({ queryKey: ["models"] });
      toast("success", t("已下载并登记模型「{name}」（{file}）", {
        name: m.display_name,
        file: res.file_name,
      }));
      onDownloaded?.();
    } catch (err) {
      setDownloadError(t("下载模型失败：{errText}", { errText: errText(err) }));
    } finally {
      setDownloadingKey(null);
    }
  };
  const rec = status.recommendation;
  const { defaultModel, optionalModels } = recommendationModels(status);

  if (rec.status === "no_model" || !defaultModel) {
    const bn = rec.bottleneck;
    const detail = bn
      ? lang === "zh"
        ? bn.detail
        : bn.kind === "ram_vram" &&
            bn.vram_free_gb != null &&
            bn.vram_total_gb != null &&
            bn.vram_required_gb != null
          ? t(
              "可用内存 {available}GB（总内存 {total}GB），运行最小模型 {model} 至少需要 {required}GB；可用显存 {vramFree}GB（总显存 {vramTotal}GB，GPU 路线至少需要 {vramRequired}GB）",
              {
                available: fmtGb(bn.ram_available_gb),
                total: fmtGb(bn.ram_total_gb),
                model: bn.min_model,
                required: fmtGb(bn.ram_required_gb),
                vramFree: fmtGb(bn.vram_free_gb),
                vramTotal: fmtGb(bn.vram_total_gb),
                vramRequired: fmtGb(bn.vram_required_gb),
              },
            )
          : t("可用内存 {available}GB（总内存 {total}GB），运行最小模型 {model} 至少需要 {required}GB", {
              available: fmtGb(bn.ram_available_gb),
              total: fmtGb(bn.ram_total_gb),
              model: bn.min_model,
              required: fmtGb(bn.ram_required_gb),
            })
      : rec.reason;
    const device = bn
      ? bn.kind === "ram_vram"
        ? t("内存（RAM）或显存更大的独立显卡")
        : t("内存（RAM）")
      : null;
    return (
      <div className={cx("rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3.5", className)}>
        <p className="text-[12.5px] font-semibold leading-5 text-amber-900">{t("感谢您的下载和尝试。")}</p>
        <p className="mt-1 text-[12px] leading-5 text-amber-800">
          {t("当前设备暂时无法在本地运行可用模型。")}
        </p>
        <p className="mt-1.5 text-[12px] leading-5 text-amber-900">
          <span className="font-medium">{t("瓶颈原因：")}</span>
          {detail}
        </p>
        {device && (
          <p className="mt-1 text-[12px] leading-5 text-amber-900">
            {t("如果想要升级设备来运行，建议升级{device}。", { device })}
          </p>
        )}
        <p className="mt-1.5 text-[11.5px] leading-5 text-amber-800">
          {t("在卸载时选择删除用户数据，能够清理干净本应用对您的设备所做的所有修改。")}
        </p>
      </div>
    );
  }

  const howto =
    lang === "zh"
      ? rec.user_message
      : t("已根据你的设备自动选择最稳妥的模型：{model}。无需设置，点击开始即可。", {
          model: defaultModel.display_name,
        });

  return (
    <div className={cx("rounded-xl border border-indigo-200/70 bg-indigo-50/40 px-4 py-3.5", className)}>
      <div className="flex items-center justify-between gap-2">
        <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-indigo-700">
          {t("根据你的配置推荐")}
        </div>
        {onUpdateConfig && (
          <button
            type="button"
            disabled={updatingConfig}
            onClick={onUpdateConfig}
            data-tooltip={t("从 GitHub 或 Gitee 获取最新推荐配置")}
            className="inline-flex items-center gap-1 rounded text-[11px] font-medium text-indigo-600 transition-colors hover:text-indigo-800 disabled:opacity-60"
          >
            {updatingConfig ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <RefreshCw className="h-3 w-3" />
            )}
            {updatingConfig ? t("正在更新…") : t("更新推荐配置")}
          </button>
        )}
      </div>

      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-[14.5px] font-semibold text-slate-900">{defaultModel.display_name}</span>
        <Badge tone="violet">{defaultModel.quant}</Badge>
        {defaultModel.architecture === "moe" && <Badge tone="indigo">MoE</Badge>}
        <span className="text-[11.5px] text-slate-500">
          {t("约 {formatBytes}", { formatBytes: formatBytes(approxSizeBytes(defaultModel)) })}
        </span>
      </div>

      <p className="mt-1.5 text-[12px] leading-5 text-slate-700">{howto}</p>
      {lang === "zh" && rec.reason && (
        <p className="mt-0.5 text-[11.5px] leading-5 text-slate-500">{rec.reason}</p>
      )}

      {rec.warnings.length > 0 && (
        <ul className="mt-1.5 space-y-0.5">
          {rec.warnings.map((w, i) => (
            <li key={i} className="text-[11px] leading-4 text-slate-500">
              · {w}
            </li>
          ))}
        </ul>
      )}

      <p className="mt-2 flex flex-wrap items-center gap-x-1 text-[11px] leading-4 text-slate-500">
        <span>{t("文件名类似")}</span>
        <span className="font-mono text-[10.5px] text-slate-600">{defaultModel.file_name_hint}</span>
        <span>·</span>
        <span>{lang === "zh" ? t("下载源：国内镜像") : t("下载源：Hugging Face")}</span>
        {defaultModel.download_page && (
          <>
            <span>·</span>
            <button
              type="button"
              data-tooltip={defaultModel.download_page}
              onClick={() => onOpenUrl(defaultModel.download_page, t("已在浏览器打开模型页面"))}
              className="font-medium text-indigo-600 underline-offset-2 transition-colors hover:text-indigo-800 hover:underline"
            >
              {t("打开模型页面")}
            </button>
          </>
        )}
      </p>

      {optionalModels.length > 0 && (
        <div className="mt-2.5 rounded-lg border border-violet-200/70 bg-white/60 px-3 py-2">
          {optionalModels.map((m) => (
            <div key={m.key} className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="text-[11.5px] font-medium text-slate-700">
                {t("可选：{name}（速度较慢，适合愿意等待）。", { name: m.display_name })}
              </span>
              <Badge tone="violet">{m.quant}</Badge>
              <span className="text-[11px] text-slate-500">
                {t("约 {formatBytes}", { formatBytes: formatBytes(approxSizeBytes(m)) })}
              </span>
              <button
                type="button"
                disabled={downloadingKey !== null}
                data-tooltip={t("在应用内下载可选 GGUF 并自动登记（约 {formatBytes}）", {
                  formatBytes: formatBytes(approxSizeBytes(m)),
                })}
                onClick={() => void downloadOptional(m)}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-600 underline-offset-2 transition-colors hover:text-indigo-800 hover:underline active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {downloadingKey === m.key && <Loader2 className="h-3 w-3 animate-spin" />}
                {downloadingKey === m.key ? t("下载中…") : t("下载可选模型")}
              </button>
            </div>
          ))}
        </div>
      )}

      {downloadingKey && modelJobs.length > 0 && (
        <DownloadProgressPanel jobs={modelJobs} className="mt-2.5" />
      )}
      {downloadError && (
        <p className="mt-2 break-words rounded-lg bg-rose-50 px-2.5 py-1.5 text-[11.5px] leading-5 text-rose-600">
          {downloadError}
        </p>
      )}

      {rec.downgrade_chain.length > 1 && (
        <p className="mt-1.5 text-[10.5px] leading-4 text-slate-400">
          {t("降档链：{chain}", { chain: rec.downgrade_chain.join(" → ") })}
        </p>
      )}
    </div>
  );
}

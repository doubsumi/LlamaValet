import { Loader2 } from "lucide-react";
import { useI18n } from "../lib/i18n";
import type { LlamaDownloadProgressState } from "../lib/useLlamaDownloadProgress";

function formatBytes(n: number | null): string {
  if (n === null || !Number.isFinite(n) || n <= 0) return "0 MB";
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  return `${(n / 1024 ** 2).toFixed(1)} MB`;
}

function formatSpeed(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return "—";
  if (bps >= 1024 ** 2) return `${(bps / 1024 ** 2).toFixed(1)} MB/s`;
  if (bps >= 1024) return `${Math.round(bps / 1024)} KB/s`;
  return `${Math.round(bps)} B/s`;
}

/**
 * Live progress bar for a user-triggered llama-server download: percentage, downloaded/total
 * bytes, real-time network speed and per-archive rows (main package + CUDA DLLs).
 */
export function LlamaDownloadProgressBar({
  progress,
  className = "",
}: {
  progress: LlamaDownloadProgressState;
  className?: string;
}) {
  const { t } = useI18n();
  const { files, downloaded, total, speedBps, ratio } = progress;
  if (files.length === 0) {
    return (
      <div
        className={`rounded-xl border border-indigo-100 bg-indigo-50/60 px-3 py-2.5 ${className}`}
        role="status"
        aria-live="polite"
      >
        <div className="flex items-center gap-2 text-[11.5px] font-medium text-indigo-800">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-500" />
          {t("准备下载…")}
        </div>
      </div>
    );
  }
  const pct = ratio !== null ? Math.min(100, Math.round(ratio * 100)) : null;
  return (
    <div
      className={`rounded-xl border border-indigo-100 bg-indigo-50/60 px-3 py-2.5 ${className}`}
      role="status"
      aria-live="polite"
    >
      <div className="flex items-center justify-between gap-2 text-[11.5px]">
        <span className="flex min-w-0 items-center gap-1.5 font-medium text-indigo-900">
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-indigo-500" />
          <span className="truncate">
            {t("正在下载 llama-server")}
            {pct !== null ? ` ${pct}%` : "…"}
          </span>
        </span>
        <span className="shrink-0 font-mono tabular-nums text-indigo-800">
          {pct !== null
            ? `${formatBytes(downloaded)} / ${formatBytes(total)} · `
            : `${formatBytes(downloaded)} · `}
          <span className="font-semibold">{formatSpeed(speedBps)}</span>
        </span>
      </div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-indigo-100">
        <div
          className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-violet-500 transition-[width] duration-500 ease-linear"
          style={{
            width: `${ratio !== null ? Math.max(2, ratio * 100) : 100}%`,
            opacity: ratio === null ? 0.45 : 1,
          }}
        />
      </div>
      {files.length > 1 && (
        <div className="mt-1.5 space-y-0.5 text-[11px] leading-4 text-indigo-700/80">
          {files.map((f) => (
            <div key={f.role} className="flex items-center justify-between gap-2">
              <span className="truncate">
                {f.role === "dlls" ? t("DLLs 运行库") : t("主程序")} ·{" "}
                <span className="font-mono">{f.fileName}</span>
              </span>
              <span className="shrink-0 font-mono tabular-nums">
                {formatBytes(f.downloaded)}
                {f.total ? ` / ${formatBytes(f.total)}` : ""}
                {f.stage === "done"
                  ? ` · ${t("已完成")}`
                  : f.stage === "probing"
                    ? ` · ${t("测速选源…")}`
                    : f.speedBps > 0
                      ? ` · ${formatSpeed(f.speedBps)}`
                      : ""}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

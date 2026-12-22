import { AlertTriangle, ArrowUpRight, CheckCircle2, Download, Loader2, Pause, Sparkles } from "lucide-react";
import { useI18n } from "../lib/i18n";
import type { DownloadJobSnapshot } from "../lib/api";
import { isActiveDownloadJob, latestGroup } from "../lib/useDownloadJobs";

function formatBytes(n: number | null): string {
  if (n === null || !Number.isFinite(n) || n <= 0) return "0 MB";
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  return `${(n / 1024 ** 2).toFixed(1)} MB`;
}

function formatSpeed(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return "";
  if (bps >= 1024 ** 2) return `${(bps / 1024 ** 2).toFixed(1)} MB/s`;
  if (bps >= 1024) return `${Math.round(bps / 1024)} KB/s`;
  return `${Math.round(bps)} B/s`;
}

/**
 * Bottom-right floating download panel shown after closing the onboarding modal while a
 * download is still running (the modal stays mounted hidden so it can be restored exactly
 * where it was). Clicking anywhere on the panel restores the onboarding modal.
 */
export function DownloadDock({
  jobs,
  onRestore,
  setupIncomplete = false,
}: {
  jobs: DownloadJobSnapshot[];
  onRestore: () => void;
  /** True while onboarding still misses a llama-server environment or GGUF models. */
  setupIncomplete?: boolean;
}) {
  const { t } = useI18n();
  const active = jobs.filter(isActiveDownloadJob);
  const shown = active.length > 0 ? active : latestGroup(jobs, () => true);
  const hasShown = shown.length > 0;
  if (!hasShown && !setupIncomplete) return null;

  const allPaused = active.length > 0 && active.every((j) => j.status === "paused");
  const allDone = hasShown && shown.every((j) => j.status === "done");
  const anyError = hasShown && shown.some((j) => j.status === "error");
  const downloaded = shown.reduce((sum, j) => sum + j.downloaded, 0);
  const hasTotals = shown.every((j) => j.total !== null && j.total > 0);
  const total = hasTotals ? shown.reduce((sum, j) => sum + (j.total ?? 0), 0) : null;
  const speed = shown.reduce((sum, j) => sum + (j.status === "downloading" ? j.speed_bps : 0), 0);
  const ratio = total && total > 0 ? Math.min(1, downloaded / total) : null;
  const pct = ratio !== null ? Math.min(100, Math.round(ratio * 100)) : null;
  const titles = Array.from(new Set(shown.map((j) => j.title)));
  const title = !hasShown
    ? t("新手引导")
    : titles.length > 1
      ? t("{count} 个下载任务", { count: titles.length })
      : titles[0];

  const statusLabel =
    active.length > 0
      ? allPaused
        ? t("下载已暂停 · 点击恢复引导弹窗")
        : t("下载中 · 点击恢复引导弹窗")
      : setupIncomplete
        ? t("新手引导未完成 · 点击打开引导窗口")
        : anyError
          ? t("下载失败 · 点击查看")
          : allDone
            ? t("下载完成 · 点击恢复引导弹窗")
            : t("下载已停止 · 点击恢复引导弹窗");

  const barColor = active.length > 0
    ? allPaused
      ? "bg-amber-400"
      : "bg-gradient-to-r from-indigo-500 to-violet-500"
    : anyError
      ? "bg-rose-400"
      : "bg-emerald-500";

  return (
    <button
      type="button"
      onClick={onRestore}
      data-tooltip={t("点击打开引导窗口")}
      className="fixed bottom-5 right-5 z-[55] w-[min(340px,calc(100vw-2.5rem))] rounded-2xl border border-indigo-200 bg-white/95 p-3.5 text-left shadow-2xl shadow-slate-900/20 ring-1 ring-slate-900/5 backdrop-blur transition hover:-translate-y-0.5 hover:border-indigo-300 hover:shadow-indigo-500/20 active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40"
    >
      <div className="flex items-start gap-2.5">
        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
          {!hasShown ? (
            <Sparkles className="h-4 w-4" />
          ) : active.length > 0 ? (
            allPaused ? (
              <Pause className="h-4 w-4 text-amber-500" />
            ) : (
              <Loader2 className="h-4 w-4 animate-spin" />
            )
          ) : anyError ? (
            <AlertTriangle className="h-4 w-4 text-rose-500" />
          ) : allDone ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-500" />
          ) : (
            <Download className="h-4 w-4" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[12.5px] font-semibold text-slate-800">{title}</span>
            <span className="shrink-0 font-mono text-[11px] tabular-nums text-slate-500">
              {pct !== null && !allDone ? `${pct}%` : ""}
            </span>
          </div>
          <div className="mt-0.5 text-[11.5px] leading-5 text-slate-600">{statusLabel}</div>
          {hasShown && (
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-100">
              <div
                className={`h-full rounded-full transition-[width] duration-500 ease-linear ${barColor}`}
                style={{
                  width: `${ratio !== null ? Math.max(allDone ? 100 : 2, ratio * 100) : 100}%`,
                  opacity: ratio === null ? 0.45 : 1,
                }}
              />
            </div>
          )}
          <div className="mt-1.5 flex items-center justify-between gap-2 font-mono text-[11px] tabular-nums text-slate-500">
            {hasShown ? (
              <span>
                {formatBytes(downloaded)}
                {total !== null ? ` / ${formatBytes(total)}` : ""}
                {speed > 0 ? ` · ${formatSpeed(speed)}` : ""}
              </span>
            ) : (
              <span />
            )}
            <span className="inline-flex shrink-0 items-center gap-0.5 font-sans font-medium text-indigo-600">
              {t("点击打开引导窗口")}
              <ArrowUpRight className="h-3 w-3" />
            </span>
          </div>
        </div>
      </div>
    </button>
  );
}

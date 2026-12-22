import { useState } from "react";
import { CheckCircle2, Copy, Loader2, Pause, Play } from "lucide-react";
import { Button } from "./ui";
import { useToast } from "./toast";
import { useI18n } from "../lib/i18n";
import { copyText } from "../lib/clipboard";
import { api, errText, type DownloadJobSnapshot } from "../lib/api";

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

function isActive(job: DownloadJobSnapshot): boolean {
  return job.status === "probing" || job.status === "downloading" || job.status === "paused";
}

/**
 * Progress panel for a group of download jobs (one file or a llama-server main+DLLs pair):
 * overall percentage, downloaded / total bytes, live network speed, per-file rows, plus
 * "copy download link" and "pause / resume" controls. Used for both llama-server bundles and
 * GGUF model downloads.
 */
export function DownloadProgressPanel({
  jobs,
  className = "",
}: {
  jobs: DownloadJobSnapshot[];
  className?: string;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const [toggling, setToggling] = useState(false);
  if (jobs.length === 0) return null;

  const activeOnes = jobs.filter(isActive);
  const anyActive = activeOnes.length > 0;
  const allPaused = activeOnes.length > 0 && activeOnes.every((j) => j.status === "paused");
  const allDone = jobs.every((j) => j.status === "done");
  const downloading = activeOnes.some((j) => j.status === "downloading");
  const probingOnly = anyActive && !downloading && !allPaused;
  const downloaded = jobs.reduce((sum, j) => sum + j.downloaded, 0);
  const hasTotals = jobs.every((j) => j.total !== null && j.total > 0);
  const total = hasTotals ? jobs.reduce((sum, j) => sum + (j.total ?? 0), 0) : null;
  const speed = jobs.reduce((sum, j) => sum + (j.status === "downloading" ? j.speed_bps : 0), 0);
  const ratio = total && total > 0 ? Math.min(1, downloaded / total) : null;
  const pct = ratio !== null ? Math.min(100, Math.round(ratio * 100)) : null;
  const title = jobs[0].title;
  const errorJob = jobs.find((j) => j.status === "error");

  const statusLabel = allDone
    ? t("已完成")
    : allPaused
      ? t("已暂停")
      : probingOnly
        ? t("测速选源…")
        : t("下载中");

  const rowStatus = (job: DownloadJobSnapshot): string => {
    switch (job.status) {
      case "done":
        return t("已完成");
      case "error":
        return t("下载失败");
      case "paused":
        return t("已暂停");
      case "probing":
        return t("测速选源…");
      default:
        return formatSpeed(job.speed_bps);
    }
  };

  const copyLinks = async () => {
    const links: string[] = [];
    for (const job of jobs) {
      const link = job.source || job.urls[0] || "";
      if (link && !links.includes(link)) links.push(link);
    }
    if (links.length === 0) {
      toast("error", t("没有可复制的下载链接"));
      return;
    }
    const ok = await copyText(links.join("\n"));
    if (ok) toast("success", t("已复制下载链接"));
    else toast("error", t("复制失败，请重试"));
  };

  const togglePause = async () => {
    if (toggling || activeOnes.length === 0) return;
    setToggling(true);
    try {
      await api.setDownloadPaused(
        activeOnes.map((j) => j.id),
        !allPaused,
      );
    } catch (err) {
      toast("error", t("暂停或继续下载失败：{errText}", { errText: errText(err) }));
    } finally {
      setToggling(false);
    }
  };

  const barColor = allPaused
    ? "bg-amber-400"
    : allDone
      ? "bg-emerald-500"
      : "bg-gradient-to-r from-indigo-500 to-violet-500";

  return (
    <div
      className={`rounded-xl border border-indigo-100 bg-indigo-50/60 px-3 py-2.5 ${className}`}
      role="status"
      aria-live="polite"
    >
      <div className="flex items-center justify-between gap-2 text-[11.5px]">
        <span className="flex min-w-0 items-center gap-1.5 font-medium text-indigo-900">
          {allDone ? (
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
          ) : (
            <Loader2
              className={`h-3.5 w-3.5 shrink-0 ${
                allPaused ? "text-amber-500" : "animate-spin text-indigo-500"
              }`}
            />
          )}
          <span className="truncate">
            {title} · {statusLabel}
            {pct !== null && !allDone ? ` ${pct}%` : ""}
          </span>
        </span>
        <span className="shrink-0 font-mono tabular-nums text-indigo-800">
          {formatBytes(downloaded)}
          {total !== null ? ` / ${formatBytes(total)}` : ""}
          {speed > 0 ? ` · ${formatSpeed(speed)}` : ""}
        </span>
      </div>

      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-indigo-100">
        <div
          className={`h-full rounded-full transition-[width] duration-500 ease-linear ${barColor}`}
          style={{
            width: `${ratio !== null ? Math.max(2, ratio * 100) : 100}%`,
            opacity: ratio === null ? 0.45 : 1,
          }}
        />
      </div>

      {jobs.length > 1 && (
        <div className="mt-1.5 space-y-0.5 text-[11px] leading-4 text-indigo-700/80">
          {jobs.map((job) => (
            <div key={job.id} className="flex items-center justify-between gap-2">
              <span className="truncate">
                {job.role === "dlls" ? t("DLLs 运行库") : t("主程序")} ·{" "}
                <span className="font-mono">{job.file_name}</span>
              </span>
              <span className="shrink-0 font-mono tabular-nums">
                {formatBytes(job.downloaded)}
                {job.total ? ` / ${formatBytes(job.total)}` : ""} · {rowStatus(job)}
              </span>
            </div>
          ))}
        </div>
      )}

      {jobs.length === 1 && jobs[0].status !== "done" && (
        <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] leading-4 text-indigo-700/80">
          <span className="min-w-0 truncate font-mono">{jobs[0].file_name}</span>
          <span className="shrink-0 font-mono tabular-nums">
            {rowStatus(jobs[0])}
          </span>
        </div>
      )}

      {errorJob && (
        <p className="mt-1.5 break-words rounded-lg bg-rose-50 px-2 py-1 text-[11.5px] leading-4 text-rose-600">
          {t("下载失败：{message}", { message: errorJob.error ?? t("未知错误") })}
        </p>
      )}

      <div className="mt-2 flex flex-wrap items-center justify-end gap-1.5">
        <Button
          variant="ghost"
          size="sm"
          icon={<Copy className="h-3.5 w-3.5" />}
          data-tooltip={t("复制当前下载链接（多个文件时每行一个）")}
          onClick={() => void copyLinks()}
        >
          {t("复制下载链接")}
        </Button>
        {anyActive && (
          <Button
            variant="secondary"
            size="sm"
            icon={allPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
            loading={toggling}
            data-tooltip={allPaused ? t("继续下载") : t("暂停下载")}
            onClick={() => void togglePause()}
          >
            {allPaused ? t("继续下载") : t("暂停下载")}
          </Button>
        )}
      </div>
    </div>
  );
}

import { AlertTriangle, CheckCircle2, Download, FileWarning, Loader2, X } from "lucide-react";
import { Button } from "./ui";
import { useI18n } from "../lib/i18n";

export type CloseDownloadStage = "ask" | "partials";

/**
 * Two-step confirmation shown when the window is closed while downloads are still running:
 * 1) keep downloading in the background (window minimized) or stop downloads and exit;
 * 2) when stopping: keep the incomplete `.part` files or delete them before exiting.
 */
export function CloseDownloadModal({
  stage,
  activeCount,
  busy,
  onCancel,
  onBackground,
  onStopAndExit,
  onBack,
  onExit,
}: {
  stage: CloseDownloadStage;
  activeCount: number;
  busy: boolean;
  onCancel: () => void;
  onBackground: () => void;
  onStopAndExit: () => void;
  onBack: () => void;
  onExit: (deletePartials: boolean) => void;
}) {
  const { t } = useI18n();

  const ask = stage === "ask";
  const title = ask
    ? t("仍有 {count} 个下载正在进行", { count: activeCount })
    : t("是否保留未下载完成的文件？");
  const description = ask
    ? t("关闭窗口时要保持下载吗？")
    : t("选择「保留并退出」会留下 .part 临时文件，下次下载时可断点续传；选择「删除并退出」会清理这些未完成文件。");
  const hint = ask
    ? t("选择「后台下载」会最小化窗口并保持下载继续；选择「停止并退出」会结束所有由本应用启动的下载与推理进程。")
    : null;

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[2px]">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="animate-modal-in w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl shadow-slate-900/25 ring-1 ring-slate-900/5"
      >
        <div className="flex items-start gap-3">
          <div
            className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
              ask ? "bg-indigo-50 text-indigo-600" : "bg-rose-50 text-rose-600"
            }`}
          >
            {ask ? (
              <Download className="h-4 w-4" />
            ) : (
              <FileWarning className="h-4 w-4" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="text-[14px] font-semibold text-slate-900">{title}</h3>
            <p className="mt-1.5 text-[12.5px] leading-5 text-slate-600">{description}</p>
            {hint && (
              <p className="mt-1 text-[11.5px] leading-5 text-slate-500">{hint}</p>
            )}
            <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
              {busy ? (
                <span className="mr-auto flex items-center gap-1.5 text-[12px] text-slate-500">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-500" />
                  {t("正在停止下载…")}
                </span>
              ) : null}
              {ask ? (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<X className="h-3.5 w-3.5" />}
                    disabled={busy}
                    data-tooltip={t("关闭弹窗并继续留在应用中")}
                    onClick={onCancel}
                  >
                    {t("取消")}
                  </Button>
                  <Button
                    variant="danger-soft"
                    size="sm"
                    icon={<AlertTriangle className="h-3.5 w-3.5" />}
                    disabled={busy}
                    data-tooltip={t("结束所有由本应用启动的下载与推理进程并退出")}
                    onClick={onStopAndExit}
                  >
                    {t("停止下载并退出")}
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    icon={<CheckCircle2 className="h-3.5 w-3.5" />}
                    disabled={busy}
                    data-tooltip={t("最小化窗口并保持下载在后台继续")}
                    onClick={onBackground}
                  >
                    {t("后台下载")}
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    data-tooltip={t("返回上一步")}
                    onClick={onBack}
                  >
                    {t("返回")}
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    disabled={busy}
                    data-tooltip={t("删除未下载完成的 .part 临时文件后退出")}
                    onClick={() => onExit(true)}
                  >
                    {t("删除并退出")}
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={busy}
                    data-tooltip={t("保留 .part 临时文件后退出，下次下载可断点续传")}
                    onClick={() => onExit(false)}
                  >
                    {t("保留并退出")}
                  </Button>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

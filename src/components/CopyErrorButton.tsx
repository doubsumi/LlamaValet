import { useState } from "react";
import { Copy } from "lucide-react";
import { Button } from "./ui";
import { useToast } from "./toast";
import { useI18n } from "../lib/i18n";
import { copyErrorReport, type ErrorReportContext } from "../lib/diagnostics";

/** One-click copy of a troubleshooting report (error + logs + context) for pasting into an LLM
 *  chat or an agent. */
export function CopyErrorButton({
  title,
  message,
  error,
  logPath,
  logTail,
  extra,
  className,
}: ErrorReportContext & { className?: string }) {
  const { t } = useI18n();
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  const copy = async () => {
    setBusy(true);
    try {
      const ok = await copyErrorReport({ title, message, error, logPath, logTail, extra });
      toast(
        ok ? "success" : "error",
        ok ? t("已复制排错信息，可直接粘贴给 LLM 或 Agent") : t("复制失败，请手动选择报错文本复制"),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button
      variant="secondary"
      size="sm"
      className={className}
      icon={<Copy className="h-3.5 w-3.5" />}
      loading={busy}
      disabled={busy}
      data-tooltip={t("复制包含错误信息、日志与上下文的排错报告，可直接粘贴给 LLM 或 Agent")}
      onClick={() => void copy()}
    >
      {t("复制排错信息")}
    </Button>
  );
}

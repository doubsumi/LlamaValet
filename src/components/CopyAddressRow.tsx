import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { copyText } from "../lib/clipboard";
import { useToast } from "./toast";
import { cx } from "./ui";
import { useI18n } from "../lib/i18n";

/**
 * Copyable address row used on Dashboard / Settings for the proxy endpoints.
 * Clicking anywhere on the row copies the value (see docs/GUI设计原则.md).
 */
export function CopyAddressRow({
  label,
  value,
  className,
}: {
  label: string;
  value: string;
  className?: string;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, []);

  const handleCopy = async () => {
    const ok = await copyText(value);
    if (ok) {
      setCopied(true);
      toast("success", t("已复制{label}：{value}", { label: label, value: value }));
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1500);
    } else {
      toast("error", t("复制失败，请手动选择地址复制"));
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      data-tooltip={t("点击复制{label}", { label: label })}
      className={cx(
        "group flex w-full items-center gap-2.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-left transition",
        "hover:border-indigo-300 hover:bg-indigo-50/30 active:scale-[0.997]",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40",
        className,
      )}
    >
      <span className="w-[108px] shrink-0 text-[11.5px] font-medium text-slate-500">{label}</span>
      <span className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-slate-800">{value}</span>
      {copied ? (
        <Check className="h-4 w-4 shrink-0 text-emerald-500" />
      ) : (
        <Copy className="h-4 w-4 shrink-0 text-slate-300 transition group-hover:text-indigo-500" />
      )}
    </button>
  );
}

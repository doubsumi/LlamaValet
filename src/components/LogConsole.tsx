import { useEffect, useRef } from "react";
import { cx } from "./ui";
import { useI18n } from "../lib/i18n";

/**
 * Dark console that mirrors the llama-server log tail. Sticks to the bottom while the user
 * stays near it and stops auto-scrolling once they scroll up to inspect earlier lines.
 */
export function LogConsole({
  lines,
  className,
  emptyText,
}: {
  lines: string[];
  className?: string;
  emptyText?: string;
}) {
  const { t } = useI18n();
  const placeholder = emptyText ?? t("（暂无日志输出）");
  const ref = useRef<HTMLPreElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    const el = ref.current;
    if (!el || !stick.current) return;
    el.scrollTop = el.scrollHeight;
  }, [lines]);

  return (
    <pre
      ref={ref}
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
      className={cx(
        "app-scroll overflow-auto rounded-xl bg-slate-950 px-4 py-3 text-left font-mono text-[11.5px] leading-5 text-slate-200 shadow-inner shadow-black/30",
        className ?? "max-h-72",
      )}
    >
      {lines.length > 0 ? lines.join("\n") : <span className="text-slate-500">{placeholder}</span>}
    </pre>
  );
}

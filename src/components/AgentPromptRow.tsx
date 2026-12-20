import { useEffect, useRef, useState } from "react";
import { Check, Copy, Sparkles } from "lucide-react";
import { copyText } from "../lib/clipboard";
import { DEFAULT_AGENT_PROMPT_BASE_URL, buildAgentPrompt } from "../lib/agentPrompt";
import { useToast } from "./toast";
import { cx } from "./ui";
import { useI18n } from "../lib/i18n";

/**
 * Row button inside the Dashboard "代理服务 · Agent 接入" card (GUI design principles §10):
 * copies the guidance prompt for external agents (with the live local base URL) and tells
 * the user to paste it to their agent to connect.
 */
export function AgentPromptRow({
  localBaseUrl,
  className,
}: {
  localBaseUrl?: string | null;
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
    const prompt = buildAgentPrompt(localBaseUrl?.trim() || DEFAULT_AGENT_PROMPT_BASE_URL);
    const ok = await copyText(prompt);
    if (ok) {
      setCopied(true);
      toast("success", t("已复制 Agent 引导 Prompt，直接发送给你的 Agent 即可接入"));
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1500);
    } else {
      toast("error", t("复制失败，请手动选择文本复制"));
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      data-tooltip={t("点击复制给 Agent 的接入引导 Prompt；把它粘贴发送给 Cline / Continue 等 Agent，它就会读取本机配置并调用模型")}
      className={cx(
        "group flex w-full items-center gap-2.5 rounded-xl border border-indigo-200 bg-indigo-50/40 px-3.5 py-2.5 text-left transition",
        "hover:border-indigo-300 hover:bg-indigo-50/70 active:scale-[0.997]",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40",
        className,
      )}
    >
      <span className="flex w-[128px] shrink-0 items-center gap-1.5 whitespace-nowrap text-[11.5px] font-medium text-indigo-700">
        <Sparkles className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
        {t("Agent 引导 Prompt")}</span>
      <span className="min-w-0 flex-1 truncate text-[12px] text-slate-600">
        {t("复制后发给你的 Agent，它就能自己读取配置并调用本机模型")}</span>
      {copied ? (
        <Check className="h-4 w-4 shrink-0 text-emerald-500" />
      ) : (
        <Copy className="h-4 w-4 shrink-0 text-indigo-400 transition group-hover:text-indigo-600" />
      )}
    </button>
  );
}

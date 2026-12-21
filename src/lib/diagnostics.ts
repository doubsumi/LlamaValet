/** Build a copyable troubleshooting report so a beginner can paste it into an LLM chat or an
 *  agent for diagnosis. */

import { getVersion } from "@tauri-apps/api/app";
import { copyText } from "./clipboard";

export interface ErrorReportContext {
  /** Short title of what failed, e.g. "llama-server failed to start". */
  title: string;
  /** Human-readable error message shown in the UI. */
  message?: string | null;
  /** Optional raw error / exception. */
  error?: unknown;
  logPath?: string | null;
  logTail?: string[] | null;
  extra?: Record<string, string | number | boolean | null | undefined>;
}

function stringifyError(error: unknown): string {
  if (error === null || error === undefined) return "";
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.stack || error.message || String(error);
  try {
    return JSON.stringify(error, null, 2);
  } catch {
    return String(error);
  }
}

export async function buildErrorReport(ctx: ErrorReportContext): Promise<string> {
  let version = "unknown";
  try {
    version = await getVersion();
  } catch {
    // Outside Tauri or permission missing — keep the placeholder.
  }
  const lines: string[] = [
    "===== LlamaValet 排错信息 / Troubleshooting report =====",
    `时间 / Time: ${new Date().toISOString()}`,
    `应用版本 / App version: ${version}`,
    `系统 / OS: ${typeof navigator !== "undefined" ? navigator.userAgent : "unknown"}`,
    `问题 / Issue: ${ctx.title}`,
  ];
  if (ctx.message?.trim()) lines.push(`错误信息 / Message: ${ctx.message.trim()}`);
  const raw = stringifyError(ctx.error);
  if (raw.trim() && raw.trim() !== ctx.message?.trim()) {
    lines.push(`原始错误 / Error detail:\n${raw.trim()}`);
  }
  if (ctx.extra) {
    const entries = Object.entries(ctx.extra).filter(([, v]) => v !== null && v !== undefined && v !== "");
    if (entries.length > 0) {
      lines.push("上下文 / Context:");
      for (const [k, v] of entries) lines.push(`  ${k}: ${v}`);
    }
  }
  if (ctx.logPath) lines.push(`日志文件 / Log file: ${ctx.logPath}`);
  if (ctx.logTail && ctx.logTail.length > 0) {
    lines.push("日志尾部 / Log tail:");
    lines.push("```");
    lines.push(...ctx.logTail);
    lines.push("```");
  }
  lines.push("请帮我分析上面报错的原因并给出可执行的修复步骤。 / Please analyze the error above and give actionable fix steps.");
  return lines.join("\n");
}

/** Copy the troubleshooting report; returns false when clipboard write fails. */
export async function copyErrorReport(ctx: ErrorReportContext): Promise<boolean> {
  const report = await buildErrorReport(ctx);
  return copyText(report);
}

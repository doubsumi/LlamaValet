
import { t } from "./i18n";
/**
 * Guidance prompt copied from Dashboard → 代理服务 · Agent 接入 (button).
 * Mirrors docs/modules/agent/README.md §3, with the live local endpoints filled in so the
 * user can paste it straight into Cline / Continue / Cursor / any OpenAI-compatible agent.
 */
export function buildAgentPrompt(localBaseUrl: string): string {
  const base = localBaseUrl.replace(/\/+$/, "");
  const root = base.replace(/\/v1$/i, "");
  const configUrl = `${root}/api/agent/config`;
  return [
    t("你可以使用本机 LlamaValet 提供的本地模型推理服务。"),
    t("先 GET {configUrl}，读取 proxy.local_base_url 与 models 数组；", { configUrl: configUrl }),
    t("按任务需要从 models[].id 中选择一个模型（优先 recommended=true / is_active=true）。"),
    t("之后以 OpenAI 兼容格式 POST {base}/chat/completions（base_url 已含 /v1），", { base: base }),
    t("把所选 models[].id 填入请求体的 model 字段即可；如果该模型尚未运行，代理会自动停止当前实例并冷启动它"),
    t("（queue 模式会等待进行中的请求结束，最长等待 switch_behavior.max_switch_wait_sec 秒）。"),
    t("需要流式输出时设置 stream=true。切换模型后请先等待首个 token 返回。"),
    t("如果连接测试通过，则把这个本地代理添加到当前 Agent 的模型配置中，以便我直接从模型列表中选择使用。"),
  ].join("\n");
}

/** Fallback prompt used until the proxy status reports its live base URL. */
export const DEFAULT_AGENT_PROMPT_BASE_URL = "http://127.0.0.1:18080/v1";

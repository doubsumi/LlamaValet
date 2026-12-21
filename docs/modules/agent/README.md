# LlamaValet · Agent 接入与智能配置 API（M6）

本模块定义外部 Agent（Cline / Continue / Cursor / OpenWebUI / Cherry Studio 等）
如何发现并接入本机 LlamaValet 的 OpenAI 兼容代理。

## 1. 端点

- 配置发现：`GET http://127.0.0.1:18080/api/agent/config`
- OpenAI 兼容：`http://127.0.0.1:18080/v1`
  - `GET  /v1/models`
  - `POST /v1/chat/completions`（支持 SSE 流式透传）
  - `POST /v1/completions`
  - `POST /v1/embeddings`（需模型开启 `supports_embeddings`）
  - 其他 `GET/POST /v1/*` 透传到当前活跃实例
- 健康检查：`GET /health`

默认只监听 `127.0.0.1`；开启「局域网访问」（并创建防火墙入站规则）后才监听
`0.0.0.0`，此时 `/api/agent/config` 的 `proxy.lan_base_url` 才会给出局域网地址。

## 2. 配置发现文档（`/api/agent/config`）

返回字段（`schema_version = "1.0"`）：

- `proxy`：`local_base_url`、`lan_base_url`（未开局域网为 `null`）、`api_key`（当前为
  `null`，无鉴权；见 [`../security/README.md`](../security/README.md) 的 v2 预留）、
  `openai_compatible`、`streaming`、`endpoints`（相对路径）。
- `active_model`：当前活跃模型 `id`（`Running` / `Starting`），空闲时为 `null`。
- `models[]`：`id`、`display_name`、`context_window`、`max_output_tokens`、
  `supports_chat` / `supports_completion` / `supports_embeddings` / `supports_tools`、
  `quantization`、`parameter_count`、`file_size_bytes`、`recommended`、`is_active`，
  以及补充字段 `is_moe`、`moe_cpu_offload`。
- `switch_behavior`：`mode`（`queue` 等待在途请求结束 / `interrupt` 立即中断）、
  `max_switch_wait_sec`、`note`。

`model` 字段可用：模型名称（`id`）、名称大小写不敏感、`display_name`、主文件名或
文件名去扩展名；命中任一即可。未知模型返回 `400 unknown_model`，`error.available`
列出全部可用模型名称。

## 3. 给 Agent 的示例 prompt

```text
你可以使用本机 LlamaValet 提供的本地模型推理服务。
先 GET http://127.0.0.1:18080/api/agent/config，读取 proxy.local_base_url 与 models 数组；
按任务需要从 models[].id 中选择一个模型（优先 recommended=true / is_active=true）。
之后以 OpenAI 兼容格式 POST {base_url}/chat/completions（base_url 已含 /v1），
把所选 models[].id 填入请求体的 model 字段即可；如果该模型尚未运行，代理会自动停止当前实例并冷启动它
（queue 模式会等待进行中的请求结束，最长等待 switch_behavior.max_switch_wait_sec 秒）。
需要流式输出时设置 stream=true。切换模型后请先等待首个 token 返回。
```

> Dashboard 的「代理服务 · Agent 接入」卡中有「Agent 引导 Prompt」按钮：点击即可复制上面这段示例
> （自动带入当前本地 Base URL 与配置发现地址），直接粘贴发送给你的 Agent 即可引导它接入。
> 提示：给 Agent 的下载/配置指令只会在你点击时打开官方页面，应用本身不会在后台联网。

## 4. 客户端配置

### Cline（VS Code 扩展）

1. API Provider 选择 **OpenAI Compatible**。
2. Base URL：`http://127.0.0.1:18080/v1`
3. API Key：任意非空占位值（例如 `llamavalet`，本地代理不校验）。
4. Model ID：点击模型列表/自动获取来自 `GET /v1/models`，或直接从
   `GET /api/agent/config` 的 `models[].id` 复制（例如
   `Qwen3.5-DeepSeek-V4-9B-Flash-Q3_K_S`）。
5. 需要工具调用时保持支持（模型默认 `supports_tools = true`）。

### Continue（VS Code / JetBrains）

`~/.continue/config.yaml` 示例：

```yaml
models:
  - name: LlamaValet
    provider: openai
    model: Qwen3.5-DeepSeek-V4-9B-Flash-Q3_K_S # 替换为 /api/agent/config 中的 models[].id
    apiBase: http://127.0.0.1:18080/v1
    apiKey: llamavalet
    roles:
      - chat
      - edit
      - apply
```

### Cursor / OpenWebUI / Cherry Studio

- OpenAI Base URL：`http://127.0.0.1:18080/v1`（OpenWebUI 在容器/局域网其他设备上时
  改为局域网 Base URL，并先在 LlamaValet 中开启局域网访问）
- API Key：任意非空值；Model：从 `/v1/models` 选择或手动填入模型 `id`。

## 5. 行为约定

- 单活跃实例：代理按请求体的 `model` 自动切换，SSE 流式响应原样透传（保留
  `text/event-stream`、`Cache-Control`，附加 `X-Accel-Buffering: no`）。
- 排队模式（默认 `queue_on_switch = true`）：切换前等待在途请求结束；等待超过
  `auto_switch_timeout_sec` 返回 `503 switch_timeout`。
- 中断模式（`queue_on_switch = false`）：立即停止当前实例并启动目标模型，前端会话卡
  显示 `interrupted`。
- 冷启动耗时约 10–60 秒（视模型大小），超时返回 `502 model_start_failed`，附带
  `log_path` 与 `log_tail`；启动失败/超时可在 LlamaValet 设置页调整默认启动超时。
- `/v1/models` 始终返回全部已登记模型（不要求实例已启动）。
- llama-server 崩溃后代理返回 `502 upstream_unavailable`；下次请求会自动重启模型。

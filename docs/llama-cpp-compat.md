# llama.cpp 兼容性记录

记录已实测的 `llama-server` 版本与接口差异，重点覆盖代理、健康检查、`/metrics`、`/slots`。

## 已适配版本

| 构建 | 版本 | 实测项 | 结论 |
| --- | --- | --- | --- |
| b13435（commit `0c93da0d7`，CUDA 13.5 x64） | `1.2.0-dev` | `/health`、`/v1/models`、`/v1/chat/completions`（流式/非流式）、`/metrics`、`/slots`、`--metrics`、`--n-cpu-moe` | 已适配 |

## `/metrics` 指标名

b13435 实际导出（`GET http://127.0.0.1:8080/metrics`，Prometheus 文本）：

```
llamacpp:prompt_tokens_total
llamacpp:prompt_tokens_cached_total
llamacpp:prompt_seconds_total
llamacpp:tokens_predicted_total
llamacpp:tokens_predicted_seconds_total
llamacpp:n_decode_total
llamacpp:prompt_tokens_seconds
llamacpp:predicted_tokens_seconds
llamacpp:requests_processing
llamacpp:requests_deferred
llamacpp:n_busy_slots_per_decode
llamacpp:prompt_cache_disk_* (含 {reason="..."} 标签)
```

LlamaValet 的映射（`src-tauri/src/metrics.rs`）：

| 快照字段 | 读取指标 | 说明 |
| --- | --- | --- |
| `prompt_tokens_total` | `llamacpp:prompt_tokens_total` | 累计 prompt tokens |
| `generated_tokens_total` | `llamacpp:tokens_predicted_total` | 兼容别名 `llamacpp:predicted_tokens_total` |
| `prompt_tokens_seconds` | 优先 `llamacpp:prompt_tokens_seconds`，否则 `prompt_tokens_total / llamacpp:prompt_seconds_total` | 见下方"速度指标" |
| `predicted_tokens_seconds` | 优先 `llamacpp:predicted_tokens_seconds`，否则 `tokens_predicted_total / llamacpp:tokens_predicted_seconds_total` | 见下方"速度指标" |
| `kv_cache_usage_ratio` | `llamacpp:kv_cache_usage_ratio`（可选） | **b13435 未导出** → 界面显示 `—`（tooltip 提示原因） |
| `requests_processing` | `llamacpp:requests_processing` | 正在处理的请求数 |
| `requests_deferred` | `llamacpp:requests_deferred` | 排队请求数 |

### 与设计文档 §6.5 的差异（b13435）

1. **没有 `llamacpp:kv_cache_usage_ratio`**：KV Cache 占用在 b13435 不可用，解析层返回 `None`，Dashboard / 会话页显示 `—`；其他版本若导出该指标则自动展示。
2. **没有 `requests_total` 计数器**：代理层（`proxy.rs`）在转发响应成功（2xx）时调用 `metrics::record_request` 累加请求数，按目标模型归入 `stats.json` 的 `per_model[name].requests` 与 `global.total_requests`（WebUI 直连 8080 的请求会贡献 token 差分，但不会计入请求数）。
3. **生成累计指标名为 `tokens_predicted_total`**（设计文档只列了 `prompt_tokens_total`；同时兼容 `predicted_tokens_total`）。
4. **计数器只在请求结束后更新**：流式生成过程中 `prompt_tokens_total` / `tokens_predicted_total` 不变，只有 `requests_processing` 变化，因此 tokens 差分在请求结束时一次计入（`stats.json` 数值正确，不会重复计数）。
5. **速度 gauge 在请求结束后约 1 秒内归零**：`llamacpp:predicted_tokens_seconds` / `prompt_tokens_seconds` 只在非常短的时间窗口非零，采集器每秒采样经常错过。回退公式使用累计均值 `tokens / seconds_total`（实测 Qwen 9B：`300 / 4.15s ≈ 72.6 tok/s`，与生成时实时速度一致）。
6. **实时速度**：生成期间的实时速度来自 `/slots` 的 `next_token[].n_decoded` 每秒差分（见下）；`/metrics` 快照本身无法提供流式过程中的实时 token 数。

## `/slots` 结构

空闲：

```json
[{"id":0,"n_ctx":4096,"speculative":false,"is_processing":false}, ...]
```

处理中（关键字段）：

```json
[{
  "id": 0, "n_ctx": 4096, "is_processing": true, "id_task": 419,
  "n_prompt_tokens": 64, "n_prompt_tokens_processed": 25, "n_prompt_tokens_cache": 0,
  "next_token": [{"has_next_token": true, "has_new_line": true, "n_remain": 361, "n_decoded": 39}],
  "params": { ... }
}]
```

- 并发槽位：数组长度 = 总槽位数（默认 4），`is_processing == true` 的数量 = 正在处理的槽位。
- 实时解码进度：处理中槽位的 `next_token[].n_decoded` 之和；采集器每秒采样并求差分得到实时生成速度（tok/s），并显示"本请求已解码 N tokens"。
- 若 `/metrics` 请求失败（4xx/5xx），采集器降级为仅抓 `/slots` 更新槽位与实时速度，保留上一次的计数器快照。

## 其他接口

- `GET /health`：就绪返回 `{"status":"ok", ...}`（HTTP 200）；启动阶段返回 503。
- `POST /v1/chat/completions`：支持 `stream: true` SSE；b13435 推理模型的思考内容位于 `reasoning_content` 字段（`content` 可能为空）。
- `--metrics`：b13435 支持，启动命令行已始终附带。
- `--n-cpu-moe` / `--n-gpu-layers`：b13435 支持；`-1` 通过"不传 `--n-gpu-layers`" 表达（由 llama.cpp 自动决定）。
- `/slots` 的 `params` 字段较大，LlamaValet 仅解析 `is_processing` 与 `next_token[].n_decoded`。

## 新增版本时的检查清单

1. 启动任意模型后请求 `/metrics`，确认上表指标的命名是否变化（尤其 `tokens_predicted_total`、`prompt_seconds_total`、`tokens_predicted_seconds_total`、`kv_cache_usage_ratio`）。
2. 流式请求期间访问 `/slots`，确认 `is_processing` 与 `next_token[].n_decoded` 仍存在。
3. 请求结束后观察 `predicted_tokens_seconds` 是否归零，确认均值回退仍生效。
4. 运行 `cargo test`（`metrics.rs` 单测覆盖了解析、差分、重启归零、实时速度判定）。

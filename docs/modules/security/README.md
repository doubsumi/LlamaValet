# 安全模块（预留）— API Key 中间件设计占位

> 状态：**v2 预留，未实现**（MVP / M5 仅提供局域网访问开关、UAC 防火墙规则与显眼警告横幅）。
> 本文件为设计占位，实现时在 `src-tauri/src/security/` 下落地中间件并接入 `proxy.rs` 的
> `dispatch`（与现有环回 / 局域网门控同一位置）。

## 背景与风险

- 设计文档《§9 安全与风险》约定：MVP 无 API Key；局域网开启后，同一网络内任何能访问
  `{lan_ip}:{proxy_port}` 的设备都可以直接调用 `/v1/*` 与 `/api/agent/config`。
- M5 的缓解措施：
  1. 代理默认拒绝非环回来源（`lan_access_enabled = false` 时返回 `403 lan_access_disabled`）；
  2. 开启需二次确认 + UAC 提权创建仅限**专用网络（Private）**的入站防火墙规则；
  3. 开启期间在 Dashboard 与设置页常驻警告横幅，提供一键关闭；
  4. `llama-server` 本身始终只监听 `127.0.0.1:8080`，不暴露到局域网。
- 残余风险：可信局域网内的未授权设备、局域网嗅探（纯 HTTP 无 TLS）。

## v2 方案草案

### 配置字段（`config.json`）

| 字段 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `api_key` | `string \| null` | `null` | 开启后所有 `/v1/*`、`/api/agent/config` 请求需携带 `Authorization: Bearer <key>` 或 `X-API-Key`。`null` 表示不校验（当前行为） |
| `api_key_scope` | `"lan" \| "all"` | `"lan"` | 仅对非环回来源校验（本机回环免鉴权），或对所有来源强制校验 |
| `require_api_key_for_lan` | `bool` | `false` | 开启局域网时强制要求先生成 API Key（阻止无保护开启） |

### 中间件行为

1. 解析来源地址（`ConnectInfo<SocketAddr>`，与现有环回门控共用）。
2. 若 `api_key` 为 `null`：保持现状（无鉴权，UI 持续警告）。
3. 若设置且来源在范围内：读取 `Authorization: Bearer <token>`（或 `X-API-Key`），使用常量时间比较
   （`subtle::ConstantTimeEq` 或手写异或累积），不匹配返回：
   ```json
   { "error": { "code": "invalid_api_key", "type": "authentication_error", "message": "API Key 无效或缺失" } }
   ```
   HTTP 状态 `401`，并带 `WWW-Authenticate: Bearer`。
4. `/v1/models`、`POST /v1/chat/completions` 等全部走同一中间件；`/health` 保持匿名可访问
   （仅返回状态与端口，不泄露模型内容）。
5. `/api/agent/config` 的 `proxy.api_key` 字段：
   - 未设置时返回 `null`；
   - 设置后仅对**已通过鉴权**的请求返回脱敏值（如 `"sk-****"` 或 `"<configured>"`），避免泄露密钥。
6. 生成 Key：`getrandom` 24 字节 → `sk-llamavalet-<hex>`；仅在本地 UI 显示一次，支持「重新生成 / 清除」。

### UI 接入点

- 设置页「局域网访问」区块：API Key 行（显示状态、复制、生成、清除、是否对本机回环也强制）。
- 安全横幅文案随配置变化：设置 Key 后把「无 API Key 保护」替换为「已启用 API Key 保护」。
- Dashboard 代理卡：`Agent 配置发现` 提示使用对应 Key。

### 测试清单（实现时）

- 环回无 Key / 带正确 Key / 带错误 Key 的 200 / 401 分支；
- 非环回 + LAN 开启 + 无 Key → 401；LAN 关闭 → 403；
- 常量时间比较错误信息不泄露长度差异；
- `/health` 匿名 200；`/api/agent/config` 不返回明文 Key。

/**
 * English dictionary. Keys are the Simplified-Chinese source strings used in the code.
 *
 * `t()` is typed against this object, so adding a Chinese string to the UI without adding
 * its English entry here is a TypeScript error — the app can never end up half-translated.
 * Placeholders use `{name}` and must be kept identical to the Chinese source.
 */
export const EN = {
  // ---- Navigation / shell --------------------------------------------------
  Dashboard: "Dashboard",
  "本地模型 · 智能路由": "Local models · Smart routing",
  "模型": "Models",
  "会话": "Sessions",
  "配置": "Configuration",
  "设置": "Settings",
  "切换到日间模式": "Switch to light mode",
  "切换到夜间模式": "Switch to dark mode",
  "打开应用设置：语言、背景与关于": "Open app settings: language, background, about",
  "最小化": "Minimize",
  "关闭": "Close",
  "关闭通知": "Dismiss notification",

  // ---- Page headers --------------------------------------------------------
  "本机模型与推理服务的控制中心。启动模型后，可在这里查看活跃实例、实时速度与硬件占用。":
    "Control center for local models and inference. Start a model to see the active instance, live speed and hardware usage.",
  "扫描本地 GGUF 模型并登记到模型库；分片文件会自动按命名规则合并为一个模型。":
    "Scan local GGUF models and register them in the library; sharded files are automatically merged by name.",
  "当前活跃模型上的推理会话：实时推理指标（/metrics 与 /slots）、原始指标数据与 llama-server 日志尾行。":
    "Inference sessions on the active model: live metrics (/metrics and /slots), raw metric data and the llama-server log tail.",
  "所有更改在点击「保存更改」后写入 %APPDATA%llama-valetconfig.json。":
    "Changes are written to %APPDATA%\\llama-valet\\config.json after you click “Save changes”.",
  "有未保存的更改": "Unsaved changes",
  "撤销": "Undo",
  "保存更改": "Save changes",
  "正在读取配置…": "Loading configuration…",

  // ---- Common actions ------------------------------------------------------
  "取消": "Cancel",
  "确认": "Confirm",
  "保存": "Save",
  "保存并应用": "Save and apply",
  "添加": "Add",
  "移除": "Remove",
  "删除": "Delete",
  "清除": "Clear",
  "使用": "Use",
  "完成": "Done",
  "当前": "Current",
  "浏览…": "Browse…",
  "测试": "Test",
  "关闭局域网": "Disable LAN",
  "开启局域网": "Enable LAN",

  // ---- App settings --------------------------------------------------------
  "应用设置": "App settings",
  "应用偏好与关于信息，仅保存在本机。": "App preferences and about info, stored on this machine only.",
  "外观与语言": "Appearance & language",
  "界面语言": "Interface language",
  "中文": "Chinese",
  "简体中文": "Simplified Chinese",
  "跟随系统不影响本应用，切换后立即生效。": "The system locale does not affect this app; changes apply immediately.",
  "自定义背景": "Custom background",
  "启用自定义背景图": "Use a custom background image",
  "选择图片…": "Choose image…",
  "选择背景图片": "Choose background image",
  "图片": "Image",
  "背景透明度": "Background opacity",
  "背景图片已应用": "Background image applied",
  "背景图片保存失败": "Could not save the background image",
  "背景设置失败": "Background setup failed",
  "已恢复默认背景": "Default background restored",
  "尚未选择背景图片": "No background image selected",
  "点击选择背景图片": "Click to choose a background image",
  "支持的格式：PNG / JPG / WEBP / GIF。请选择尺寸适中的图片。":
    "Supported formats: PNG / JPG / WEBP / GIF. Pick a reasonably sized image.",
  "图片仅在本机显示，不会被上传。": "The image is shown locally only and never uploaded.",
  "图片压缩失败": "Failed to compress the image",
  "图片解码失败": "Failed to decode the image",
  "{t}：图片可能过大，请选择尺寸更小的图片": "{t}: the image may be too large — pick a smaller one",
  "关于": "About",
  "作者": "Author",
  "网址": "Website",
  "版本": "Version",
  "已在浏览器打开作者网站": "Opened the author's website in your browser",
  "LlamaValet — 本地大模型管理台": "LlamaValet — local LLM console",
  "干净、绿色、克制、简洁优雅。": "Clean, green, restrained, simple and elegant.",

  // ---- Dashboard: hero -----------------------------------------------------
  "当前活跃模型": "Active model",
  "切换模型": "Switch model",
  "重新选择模型": "Pick another model",
  "选择模型": "Choose a model",
  "正在启动…": "Starting…",
  "正在停止…": "Stopping…",
  "停止服务": "Stop service",
  "打开 WebUI": "Open WebUI",
  "查看日志": "View log",
  "实时日志": "Live log",
  "实时显示 llama-server 最后 200 行日志": "Stream the last 200 llama-server log lines",
  "清除失败状态": "Clear failed state",
  "查看会话": "View sessions",
  "暂无活跃实例": "No active instance",
  "llama-server 启动失败": "llama-server failed to start",
  "推理服务位于": "Inference service at",
  "选择一个已登记的 GGUF 模型启动推理服务。启动后这里会实时显示模型状态、运行时长、 生成速度与 KV Cache 占用。":
    "Pick a registered GGUF model to start the inference service. Once running, this card shows the model state, uptime, generation speed and KV cache usage in real time.",
  "下拉列出全部模型，选中后使用默认参数立即启动":
    "Lists every model; picking one starts it immediately with its default parameters",
  "下拉列出全部模型，选中后使用默认参数立即启动并替换当前实例":
    "Lists every model; picking one starts it with default parameters and replaces the current instance",
  "上下文": "Context",
  "生成速度": "Generation speed",
  "运行时长": "Uptime",
  "局域网已开启": "LAN enabled",
  "处理中…": "Working…",
  "局域网访问已开启（无 API Key 保护，请注意网络安全）":
    "LAN access enabled (no API key protection — mind your network security)",
  "局域网访问已关闭，防火墙规则已移除": "LAN access disabled and the firewall rule removed",
  "开启局域网访问": "Enable LAN access",
  "允许同一局域网内的其他设备通过代理端口访问全部已登记模型。":
    "Allow other devices on the same LAN to reach every registered model through the proxy port.",

  // ---- Dashboard: stats / hardware / proxy ---------------------------------
  "全局累计": "Lifetime totals",
  "跨模型、跨重启持续累加": "Accumulated across models and restarts",
  "请求数": "Requests",
  "硬件占用": "Hardware usage",
  "每 2 秒采样 · CPU / 内存 / GPU": "Sampled every 2 s · CPU / memory / GPU",
  "正在采样硬件占用…": "Sampling hardware usage…",
  "内存": "Memory",
  "显存": "VRAM",
  "GPU 利用率": "GPU utilization",
  "已用 / 总物理内存（GlobalMemoryStatusEx）": "Used / total physical memory (GlobalMemoryStatusEx)",
  "GetSystemTimes 差分 · 平均所有核心": "GetSystemTimes delta · averaged over all cores",
  "未检测到 NVIDIA GPU": "No NVIDIA GPU detected",
  "未检测到 NVIDIA GPU（nvidia-smi 不可用），已隐藏 GPU 监控。":
    "No NVIDIA GPU detected (nvidia-smi unavailable); GPU monitoring is hidden.",
  "会话 · 实时推理指标": "Session · live inference metrics",
  "来自 llama-server /metrics 与 /slots，每秒采集": "From llama-server /metrics and /slots, sampled every second",
  "暂无活跃会话": "No active session",
  "启动模型并发起对话后，这里实时显示 prompt / generated tokens、prompt 与生成速度、KV Cache 占用和并发槽位。":
    "Start a model and send a request to see prompt / generated tokens, prompt and generation speed, KV cache usage and concurrent slots live.",
  "去启动模型": "Start a model",
  "实例未成功运行，暂无推理指标。可在模型页重新启动或清除失败状态。":
    "The instance did not start, so there are no metrics. Restart it or clear the failed state on the Models page.",
  "实例正在启动，就绪后开始每秒采集 /metrics 指标。":
    "The instance is starting; /metrics sampling begins once it is ready.",
  "等待首次 /metrics 采样…": "Waiting for the first /metrics sample…",
  "Prompt 速度": "Prompt speed",
  "KV Cache 占用": "KV cache usage",
  "并发槽位": "Concurrent slots",
  "并发槽位 used / total": "Concurrent slots used / total",
  "本实例累计处理的 prompt tokens（llamacpp:prompt_tokens_total）":
    "Prompt tokens processed by this instance (llamacpp:prompt_tokens_total)",
  "本实例累计生成的 tokens（llamacpp:tokens_predicted_total）":
    "Tokens generated by this instance (llamacpp:tokens_predicted_total)",
  "来自 /slots：正在处理中的槽位 / 总槽位": "From /slots: busy slots / total slots",
  "正在处理请求": "Requests in flight",
  "排队请求": "Queued requests",
  "· 本请求已解码": "· decoded in this request",
  "代理服务 · Agent 接入": "Proxy service · agent access",
  "查询中…": "Querying…",
  "未监听": "Not listening",
  "运行中 · :{bound_port}": "Running · :{bound_port}",
  "在途请求": "In-flight requests",
  "当前正在转发中的请求数量": "Requests currently being forwarded",
  "OpenAI 兼容入口：Agent 扫描模型时会拿到全部 {length}个已登记模型；在请求的":
    "OpenAI-compatible entry point: agents see all {length} registered models; put the model in the request's",
  "字段指定不同模型时自动切换活跃实例。": "field to switch the active instance automatically.",
  "正在获取代理服务状态…": "Fetching proxy status…",
  "代理": "Proxy",
  "代理服务状态": "Proxy service status",
  "实际监听端口": "Bound port",
  "在途请求数": "In-flight requests",
  "可扫描模型数": "Scannable models",
  "运行中": "Running",

  // ---- Dashboard: model library --------------------------------------------
  "模型库": "Model library",
  "共 {length}个模型 · 占用 {formatBytes}磁盘空间": "{length} models · {formatBytes} on disk",
  "尚未登记任何 GGUF 模型": "No GGUF models registered yet",
  "管理全部模型": "Manage all models",
  "还没有模型": "No models yet",
  "前往「模型」页扫描本地目录，自动发现 GGUF 模型文件（支持分片合并与文件头校验）。":
    "Go to the Models page to scan local folders and discover GGUF files automatically (shard merging and header validation included).",
  "去添加模型": "Add models",
  "未知量化": "Unknown quant",
  "· {length}个 · {formatBytes}": "· {length} · {formatBytes}",
  "运行中 · :{bound_port} ": "Running · :{bound_port} ",

  // ---- Quick start menu ----------------------------------------------------
  "快捷启动": "Quick start",
  "快捷启动模型": "Quick-start a model",
  "使用各模型登记的默认参数": "Uses each model's registered defaults",
  "搜索模型名称 / 量化…": "Search model name / quantization…",
  "模型库为空。请先到「模型」页扫描本地目录或手动添加 GGUF 模型。":
    "The library is empty. Scan a local folder or add a GGUF file on the Models page first.",
  "没有匹配「{trim}」的模型": "No model matches “{trim}”",
  "当前正在运行此模型": "This model is currently running",
  "选中即用默认参数启动，替换当前实例": "Picking one starts it with default parameters and replaces the current instance",
  "管理模型": "Manage models",
  "启动中": "Starting",

  // ---- Models page ---------------------------------------------------------
  "按根目录扫描": "Scan roots",
  "添加模型": "Add model",
  "全盘扫描": "Full-disk scan",
  "正在全盘扫描…": "Scanning all drives…",
  "正在扫描模型目录…": "Scanning model folders…",
  "已检查": "Checked",
  "发现": "Found",
  "个文件": "files",
  "个 GGUF": "GGUF files",
  "还没有登记任何模型": "No models registered yet",
  "在设置页添加模型扫描根目录后点击「按根目录扫描」，或直接全盘扫描发现本机的 GGUF 文件； 也可以手动指定单个 .gguf 文件。":
    "Add a scan root on the Settings page and click “Scan roots”, or run a full-disk scan to find GGUF files; you can also add a single .gguf file manually.",
  "手动添加": "Add manually",
  "已登记模型": "Registered models",
  "扫描根目录：{p}个": "Scan roots: {p}",
  "正在读取模型列表…": "Loading model list…",
  "量化": "Quantization",
  "文件": "Files",
  "大小": "Size",
  "操作": "Actions",
  "从模型库移除": "Remove from library",
  "从列表中移除模型": "Remove the model",
  "仅删除登记记录与对应参数，": "Only the registration and its parameters are removed —",
  "不会删除磁盘上的 GGUF 文件": "the GGUF files on disk are kept",
  "。之后可随时重新扫描加入。": ". You can re-scan to add it back anytime.",
  "全盘扫描所有磁盘": "Scan all drives",
  "将遍历本机所有磁盘分区，快速筛选扩展名为 .gguf 的文件并校验文件头。":
    "Walks every drive on this machine, filters files by the .gguf extension and validates the file header.",
  "开始扫描": "Start scan",
  "系统目录与开发缓存（Windows、Program Files、node_modules、.git、.cargo 等）会自动跳过。":
    "System folders and dev caches (Windows, Program Files, node_modules, .git, .cargo …) are skipped automatically.",
  "只读取候选文件的前 8 个字节校验 GGUF 文件头，不会加载模型权重。":
    "Only the first 8 bytes of each candidate are read to validate the GGUF header; weights are never loaded.",
  "已登记的模型会保留你的自定义名称与参数，仅刷新文件大小、分片等信息。":
    "Registered models keep your custom names and parameters; only size, shards and similar fields are refreshed.",
  "尚未配置扫描根目录": "No scan roots configured",
  "按根目录扫描需要先在设置页添加至少一个模型目录。":
    "Scanning by root requires at least one model folder added on the Settings page.",
  "去设置": "Open settings",
  "例如可以把": "For example, add",
  "添加为扫描根目录，之后就能快速增量扫描该目录下的模型。":
    "as a scan root, then incremental scans of that folder will be fast.",
  "手动添加模型": "Add a model manually",
  "指定一个 .gguf 文件；如果是分片模型，同目录下的其余分片会被自动识别合并。":
    "Pick a .gguf file; for sharded models the sibling shards in the same folder are merged automatically.",
  "GGUF 文件路径": "GGUF file path",
  "添加时会校验文件大小（≥ 1 MiB）与 GGUF 文件头（magic + version 1-3）。若该文件已在模型库中，会提示并高亮已有模型。":
    "Adding validates the file size (≥ 1 MiB) and the GGUF header (magic + version 1-3). If the file is already registered, the existing model is highlighted.",
  "请输入或选择 .gguf 文件路径": "Enter or choose a .gguf file path",
  "扫描完成：新增 {models_added} 个、更新 {models_updated} 个模型（共 {total_models} 个）。":
    "Scan finished: {models_added} added, {models_updated} updated ({total_models} total).",
  "检查 {formatNumber} 个文件，发现 {found_ggufs} 个 GGUF，用时 {formatDuration}。":
    "Checked {formatNumber} files, found {found_ggufs} GGUF files in {formatDuration}.",
  "该模型已在列表中：「{name}」": "This model is already listed: “{name}”",
  "该模型已在列表中：「{name}」，已为你高亮显示": "This model is already listed: “{name}” — highlighted for you",
  "已登记模型「{name}」": "Registered model “{name}”",
  "已移除「{name}」（磁盘文件未删除）": "Removed “{name}” (files on disk are kept)",
  "已保存「{name}」的参数": "Saved parameters for “{name}”",
  "已在浏览器中搜索模型「{name}」": "Searched for model “{name}” in your browser",
  "已复制模型名称：{name}": "Copied model name: {name}",
  "已复制目录：{dir}": "Copied folder: {dir}",
  "复制失败，请手动选择文本复制": "Copy failed — select the text and copy it manually",
  "点击复制模型名称": "Click to copy the model name",
  "点击复制该目录": "Click to copy this folder",
  "点击复制所在目录": "Click to copy the containing folder",
  "上下文长度 --ctx-size": "Context length --ctx-size",
  "最大生成 --n-predict": "Max generation --n-predict",
  "最大生成长度 --n-predict（-1 表示不限制）": "Max generation length --n-predict (-1 = unlimited)",
  "GPU 层数 --n-gpu-layers": "GPU layers --n-gpu-layers",
  "GPU 卸载层数 --n-gpu-layers": "GPU offload layers --n-gpu-layers",
  "GPU 卸载层数 --n-gpu-layers（auto：不传该参数，由 llama.cpp 自动决定）":
    "GPU offload layers --n-gpu-layers (auto: the flag is omitted and llama.cpp decides)",
  "MoE 专家权重保留在 CPU（--n-cpu-moe）。模型体积大于显存时的默认启动方式，避免 --n-gpu-layers 999 导致显存不足":
    "MoE expert weights stay on the CPU (--n-cpu-moe). This is the default when the model is larger than VRAM, avoiding out-of-memory with --n-gpu-layers 999",
  "推荐": "Recommended",
  "推荐模型": "Recommended model",
  "推荐模型 · 点击打开编辑模型参数": "Recommended model · click to edit its parameters",
  "停止中": "Stopping",
  "启动失败": "Start failed",
  "文件名中未识别到量化标记": "No quantization tag found in the file name",
  "主文件": "Main file",
  "…其余 {extraFiles}个分片": "…{extraFiles} more shards",
  "{shard_count}片合计": "{shard_count} shards total",
  "{shard_count}分片": "{shard_count} shards",
  " · {expert_count} 专家": " · {expert_count} experts",
  "点击在资源管理器中显示该文件": "Click to show this file in Explorer",
  "在资源管理器中显示": "Show in Explorer",
  "编辑参数": "Edit parameters",
  "重新启动（打开启动配置）": "Restart (opens the launch config)",
  "启动此模型": "Start this model",

  // ---- Model edit modal ----------------------------------------------------
  "编辑模型参数": "Edit model parameters",
  "这些参数会在启动该模型时作为默认值使用（由代理自动切换时同样生效）。":
    "These parameters are used as defaults when the model starts (also for automatic proxy switching).",
  "模型名称": "Model name",
  "模型名称不能为空": "Model name cannot be empty",
  "唯一标识，也是 Agent 请求中 model 字段使用的名称":
    "Unique identifier, also the name used in the model field of agent requests",
  "显示名称（可选）": "Display name (optional)",
  "仅用于界面与 /api/agent/config 的 display_name；留空自动生成":
    "Used only for the UI and the display_name in /api/agent/config; generated when empty",
  "自定义参数（extra_args）": "Custom arguments (extra_args)",
  "追加到 llama-server 命令行末尾，空白分隔；含空格的参数用英文双引号包裹。基础参数已包含 --model / --host 127.0.0.1 / --port 8080 / --ctx-size / --n-predict / --metrics；--n-gpu-layers 仅在层数 ≥ 0 时传入。":
    "Appended to the end of the llama-server command line, space separated; wrap arguments containing spaces in double quotes. Base arguments already include --model / --host 127.0.0.1 / --port 8080 / --ctx-size / --n-predict / --metrics; --n-gpu-layers is only passed when the layer count is ≥ 0.",
  "Agent 能力标签": "Agent capability flags",
  "（/api/agent/config 中展示给 Agent 客户端）": "(shown to agent clients in /api/agent/config)",
  "recommended：告诉 Agent 这是推荐使用的模型": "recommended: tells agents this is the preferred model",
  "支持工具调用": "Supports tool calling",
  "supports_tools：模型可通过 chat/completions 使用 function calling":
    "supports_tools: the model can use function calling via chat/completions",
  "支持 Chat": "Supports chat",
  "supports_chat：可作为 /v1/chat/completions 的目标": "supports_chat: can serve /v1/chat/completions",
  "支持 Completion": "Supports completion",
  "supports_completion：可作为 /v1/completions 的目标": "supports_completion: can serve /v1/completions",
  "支持 Embeddings": "Supports embeddings",
  "supports_embeddings：允许 /v1/embeddings 请求（如 bge / nomic 等嵌入模型）":
    "supports_embeddings: allows /v1/embeddings requests (embedding models such as bge / nomic)",
  "文件目录：": "File folder:",
  "添加于 {slice}": "Added {slice}",
  "上下文长度需为 128-4194304 之间的整数": "Context length must be an integer between 128 and 4194304",
  "n_predict 需为 -1（不限制）或非负整数": "n_predict must be -1 (unlimited) or a non-negative integer",
  "GPU 层数需为 -1-99999 之间的整数": "GPU layers must be an integer between -1 and 99999",

  // ---- Start model modal ---------------------------------------------------
  "启动模型": "Start model",
  "确认本次启动参数后，LlamaValet 将停止当前实例（若有）并启动 llama-server 提供推理服务。":
    "Confirm the launch parameters; LlamaValet stops the current instance (if any) and starts llama-server.",
  "启动推理服务": "Start inference service",
  "重试启动": "Retry",
  "共 {shard_count}个分片，llama-server 将加载主文件并自动读取其余分片":
    "{shard_count} shards in total; llama-server loads the main file and reads the rest automatically",
  "尚未配置": "Not configured:",
  "路径，无法启动模型。": "path is missing, so the model cannot start.",
  "尚未配置 llama-server.exe，请先在设置页配置":
    "llama-server.exe is not configured yet — set it up on the Settings page first",
  "MoE 架构 · 模型体积 {formatBytes}大于显存 {formatBytes1}":
    "MoE architecture · model size {formatBytes} exceeds VRAM {formatBytes1}",
  "默认启动参数已改用": "The default launch arguments now use",
  "：专家权重保留在 CPU，其余层由 llama.cpp 自动卸载到 GPU； 不再传":
    ": expert weights stay on the CPU and llama.cpp offloads the remaining layers to the GPU;",
  "，避免显存不足导致启动失败。": "is no longer passed, avoiding out-of-memory start failures.",
  "别名 --alias": "Alias --alias",
  "别名不能超过 120 个字符": "The alias cannot exceed 120 characters",
  "别名不能包含控制字符": "The alias cannot contain control characters",
  "API 请求中 model 字段使用的名称；留空则默认与模型名称相同":
    "The name used in the model field of API requests; defaults to the model name when empty",
  "启动超时（秒）": "Start timeout (s)",
  "等待 /health 就绪的最长时间": "How long to wait for /health to become ready",
  "启动超时需在 1-3600 秒之间": "The start timeout must be between 1 and 3600 seconds",
  "128-4194304，越大占用显存/内存越多": "128-4194304; larger values use more VRAM/memory",
  "需在 128-4194304 之间": "Must be between 128 and 4194304",
  "-1 表示不限制": "-1 means unlimited",
  "-1 表示不限制，或填写非负整数": "-1 means unlimited, or enter a non-negative integer",
  "需为 -1（不限制）或非负整数": "Must be -1 (unlimited) or a non-negative integer",
  "999 表示全部卸载到 GPU；-1 表示不传 --n-gpu-layers，由 llama.cpp 自动决定":
    "999 offloads everything to the GPU; -1 omits --n-gpu-layers and lets llama.cpp decide",
  "需在 -1-99999 之间": "Must be between -1 and 99999",
  "需为 -1-99999 之间的整数": "Must be an integer between -1 and 99999",
  "追加到命令行末尾，空白分隔；含空格的参数用英文双引号包裹。基础参数已包含 --model / --host 127.0.0.1 / --port 8080 / --ctx-size / --n-predict / --metrics；--n-gpu-layers 仅在层数 ≥ 0 时传入。":
    "Appended to the end of the command line, space separated; wrap arguments containing spaces in double quotes. Base arguments already include --model / --host 127.0.0.1 / --port 8080 / --ctx-size / --n-predict / --metrics; --n-gpu-layers is only passed when the layer count is ≥ 0.",
  "以上参数仅对本次启动生效，不会修改模型登记的默认值；要保存默认值请使用行内的「编辑参数」。":
    "These parameters apply to this launch only and do not change the registered defaults; use “Edit parameters” in the row to save defaults.",
  "正在启动 llama-server 并等待 /health 就绪…": "Starting llama-server and waiting for /health…",
  "加载大模型可能需要数十秒，请保持窗口开启。": "Loading a large model can take tens of seconds — keep this window open.",
  "等待 llama-server 日志输出…": "Waiting for llama-server log output…",
  "启动失败：{message}": "Start failed: {message}",
  "启动失败：{errText}": "Start failed: {errText}",
  "日志文件": "Log file",
  "复制路径": "Copy path",
  "打开所在目录": "Open folder",
  "已复制日志文件路径": "Copied the log file path",
  "复制失败，请手动选择路径": "Copy failed — select the path and copy it manually",
  "日志尾部{p}": "Log tail{p}",
  "（最后 {length} 行）": "(last {length} lines)",
  "（暂无日志输出）": "(no log output yet)",
  "启动成功后 llama-server 监听": "Once started, llama-server listens on",
  "（不对局域网暴露）": "(not exposed to the LAN)",
  "已启动「{name}」，llama-server 监听 127.0.0.1:{port}":
    "Started “{name}”; llama-server listens on 127.0.0.1:{port}",

  // ---- Sessions page -------------------------------------------------------
  "暂无进行中的会话": "No session in progress",
  "启动模型后，这里会实时展示活跃实例的信息与 llama-server 日志尾行（内存缓冲保留最后 200 行）。":
    "Once a model is running, this page shows the active instance and the llama-server log tail (the in-memory buffer keeps the last 200 lines).",
  "启动于": "Started at",
  "别名 --alias ": "Alias --alias ",
  "上下文 --ctx-size": "Context --ctx-size",
  "GPU 层数 --n-gpu-layers ": "GPU layers --n-gpu-layers ",
  "auto（不传该参数）": "auto (flag omitted)",
  "-1（不限制）": "-1 (unlimited)",
  "实时推理指标": "Live inference metrics",
  "每秒抓取 /metrics 与 /slots；可展开查看原始 Prometheus 文本":
    "Scrapes /metrics and /slots every second; expand to see the raw Prometheus text",
  "展开 /metrics 原始数据": "Show raw /metrics",
  "收起 /metrics 原始数据": "Hide raw /metrics",
  "采样 {slice}": "Sampled {slice}",
  "实例未运行，暂无实时推理指标。": "The instance is not running, so there are no live metrics.",
  "日志尾行": "Log tail",
  "· 最后 {length}行（环形缓冲最多 200 行，每 0.8s 刷新）":
    "· last {length} lines (ring buffer keeps 200 lines, refreshed every 0.8 s)",
  "已停止 llama-server": "Stopped llama-server",

  // ---- Settings page -------------------------------------------------------
  "llama.cpp 的可执行文件路径。启动模型、自动切换与版本校验都依赖它。":
    "Path to the llama.cpp executable. Starting models, automatic switching and version checks all depend on it.",
  "llama-server.exe 路径": "llama-server.exe path",
  "例如 D:\\llama.cpp\\llama-server.exe": "e.g. D:\\llama.cpp\\llama-server.exe",
  "例如 D:\\llama.cpp\\llama-server.exe（留空 = 未配置）": "e.g. D:\\llama.cpp\\llama-server.exe (empty = not configured)",
  "自动查找": "Auto-find",
  "自动查找并填入": "Find and fill in",
  "自动查找 llama-server.exe": "Auto-find llama-server.exe",
  "在常见安装位置自动查找 llama-server.exe": "Search common install locations for llama-server.exe",
  "在 PATH、Program Files、用户目录及各磁盘的 llama* 目录中自动查找":
    "Searches PATH, Program Files, the user folder and llama* folders on every drive",
  "浏览并选择 llama-server.exe": "Browse for llama-server.exe",
  "测试 llama-server.exe": "Test llama-server.exe",
  "运行 llama-server.exe --version 验证路径有效": "Runs llama-server.exe --version to validate the path",
  "可点击「自动查找」在常见安装位置（PATH、Program Files、LOCALAPPDATA、用户目录及各磁盘顶层的 llama* 目录）搜索并校验。":
    "Click “Auto-find” to search and validate common locations (PATH, Program Files, LOCALAPPDATA, the user folder and llama* folders at the root of each drive).",
  "请先填写或选择 llama-server.exe 的路径": "Enter or choose the llama-server.exe path first",
  "校验通过：llama-server --version 正常返回": "Validation passed: llama-server --version returned normally",
  "校验失败": "Validation failed",
  "已自动定位并填入：{p}": "Found and filled in: {p}",
  "未找到 llama-server.exe。请点击「浏览…」手动选择 llama.cpp 发行包中的可执行文件。":
    "llama-server.exe not found. Click “Browse…” and pick the executable from your llama.cpp release.",
  "未找到 llama-server.exe：请点击「浏览…」手动选择，或到设置页查看下载引导":
    "llama-server.exe not found: click “Browse…” to pick it manually, or open the Settings page for download guidance",
  "找到多个 llama-server": "Multiple llama-server found",
  "找到多个 llama-server，点击选择：": "Multiple llama-server found — click one:",
  "找到多个 llama-server，点击选择要使用的一个：": "Multiple llama-server found — click the one to use:",
  "请选择要使用的那个（均可通过 --version 校验）。": "Pick the one to use (all passed the --version check).",
  "已选择：{p}": "Selected: {p}",
  "已清空 llama-server 路径": "llama-server path cleared",
  "llama-server 路径已更新": "llama-server path updated",
  "还没有 llama-server？按 3 步完成配置": "No llama-server yet? Finish setup in 3 steps",
  "① 点击下方「下载 llama-server」打开 llama.cpp 官方发布页，下载 Windows x64 压缩包（NVIDIA 显卡选 cuda 版本，其他选 cpu 版本）":
    "① Click “Download llama-server” below to open the official llama.cpp releases and download the Windows x64 archive (pick the cuda build for NVIDIA GPUs, otherwise the cpu build)",
  "② 解压到任意目录（如": "② Extract it anywhere (for example",
  "），确认里面有": "), and make sure it contains",
  "③ 回到这里点击「自动查找」或「浏览…」选择该文件，点「测试」确认版本正常后保存设置":
    "③ Come back here, click “Auto-find” or “Browse…” to pick the file, click “Test” and save once the version looks right",
  "下载 llama-server": "Download llama-server",
  "在默认浏览器中打开 llama.cpp 官方发布页（GitHub Releases）":
    "Opens the official llama.cpp releases page (GitHub) in your default browser",
  "模型扫描根目录": "Model scan roots",
  "扫描时只遍历这些目录；会自动跳过 node_modules、.git、Windows、Program Files 等无关目录。":
    "Scanning only walks these folders and skips irrelevant ones such as node_modules, .git, Windows and Program Files.",
  "还没有模型文件？按 3 步添加第一个 GGUF": "No model files yet? Add your first GGUF in 3 steps",
  "① 下载一个 GGUF 模型文件{p}": "① Download a GGUF model file{p}",
  "（下方已根据你的电脑配置给出推荐）": "(a recommendation based on your hardware is shown below)",
  "（首次检测完成后会给出推荐）": "(a recommendation appears once the first detection finishes)",
  "② 把下载好的": "② Put the downloaded",
  "文件放到任意目录（如": "file in any folder (for example",
  "③ 回到这里点「浏览目录…」或输入目录路径并「添加」，保存后到「模型」页扫描即可开始使用":
    "③ Come back, click “Browse folder…” or type a path and click “Add”, then save and scan from the Models page",
  "推荐示例": "Recommended example",
  "下载页文件名参考：": "File name on the download page:",
  "下载推荐 GGUF": "Download the recommended GGUF",
  "在默认浏览器中打开 Hugging Face 模型下载页": "Opens the Hugging Face model page in your default browser",
  "在默认浏览器中打开 Hugging Face 模型页（Qwen 官方 GGUF 仓库）":
    "Opens the Hugging Face model page (official Qwen GGUF repo) in your default browser",
  "添加 GGUF 文件…": "Add GGUF file…",
  "已下载 .gguf 文件？直接选择它登记到模型库（无需先加扫描目录）":
    "Already downloaded a .gguf file? Pick it to register it (no scan root needed)",
  "也可以到「模型」页手动添加或扫描；扫描根目录用于以后自动发现新模型。":
    "You can also add or scan from the Models page; scan roots are used to discover new models later.",
  "移除该目录": "Remove this folder",
  "输入目录路径，例如 D:\\Models 或 E:\\LLM": "Enter a folder path, e.g. D:\\Models or E:\\LLM",
  "浏览目录…": "Browse folder…",
  "请输入有效的目录路径（如 D:\\Models 或 \\\\server\\share）；网址、文件或相对路径不受支持":
    "Enter a valid folder path (e.g. D:\\Models or \\\\server\\share); URLs, files and relative paths are not supported",
  "该目录已在扫描根目录列表中": "This folder is already in the scan roots list",
  "代理端口": "Proxy port",
  "代理端口 (proxy_port)": "Proxy port (proxy_port)",
  "Agent 客户端连接 LlamaValet 的入口端口（OpenAI 兼容）。llama-server 本身固定监听 127.0.0.1:8080，不对外暴露。":
    "The port agent clients use to reach LlamaValet (OpenAI compatible). llama-server itself always listens on 127.0.0.1:8080 and is never exposed.",
  "代理端口需为 1024-65535 之间的整数": "The proxy port must be an integer between 1024 and 65535",
  "8080 是 llama-server 专用端口，请改用其他端口": "8080 is reserved for llama-server — pick another port",
  "范围 1024-65535（排除 8080）。保存后代理监听立即切换到新端口；若已开启局域网访问，会同步更新防火墙规则。":
    "Range 1024-65535 (excluding 8080). The proxy rebinds immediately after saving; when LAN access is on, the firewall rule is updated too.",
  "Agent 接入地址": "Agent endpoints",
  "在支持 OpenAI 兼容接口的 Agent 中填写下方 Base URL（API Key 可留空或任意填写）。模型列表会返回全部已登记模型； 在请求的":
    "Paste the Base URL below into any OpenAI-compatible agent (the API key can be empty or arbitrary). The model list returns every registered model; pick one in the request's",
  "字段选择任一模型即可自动切换，无需重启应用。": "field to switch automatically — no restart needed.",
  "Agent 配置发现": "Agent config discovery",
  "代理端口 {configured_port}尚未绑定，保存设置后会自动尝试重新监听。":
    "Proxy port {configured_port} is not bound yet; it will retry after you save.",
  "局域网访问": "LAN access",
  "允许同一局域网内的其他设备通过代理端口调用模型。开启 / 关闭或修改端口会创建、更新或移除 Windows 防火墙入站规则：本次运行首次操作会请求一次管理员授权（UAC），之后自动复用该授权，退出应用后失效。":
    "Lets other devices on the same LAN call models through the proxy port. Enabling, disabling or changing the port creates, updates or removes a Windows Firewall inbound rule: the first operation in this run asks for administrator rights (UAC) once and reuses that grant until the app exits.",
  "允许局域网设备访问代理端口": "Allow LAN devices to reach the proxy port",
  "· 入站 TCP · 端口": "· inbound TCP · port",
  "· 仅专用网络（Private）· 无 API Key 保护": "· private networks only · no API key protection",
  "管理员授权：本次运行有效，后续开关 / 改端口 / 修复规则无需再次确认 UAC":
    "Administrator grant: valid for this run — toggling, changing the port and repairing the rule need no further UAC",
  "管理员授权：本次运行首次防火墙操作时请求一次 UAC，之后自动复用":
    "Administrator grant: the first firewall operation in this run asks for UAC once, then reuses it",
  "局域网访问已开启（无 API Key 保护），仅建议在可信网络使用。":
    "LAN access is on (no API key protection) — use it on trusted networks only.",
  "局域网访问已开启（无 API Key 保护），仅建议在可信网络使用。局域网内任何能访问本机端口的设备都可以直接调用全部模型。":
    "LAN access is on (no API key protection) — use it on trusted networks only. Any device on the LAN that can reach this port can call every model.",
  "已存在但端口 / 协议 / 网络配置文件不匹配": "exists but the port / protocol / profile does not match",
  "不存在": "does not exist",
  "防火墙规则{p}，局域网设备可能无法连接到代理端口 {p1}。":
    "The firewall rule {p}, so LAN devices may not reach proxy port {p1}.",
  "修复防火墙规则": "Repair firewall rule",
  "访问状态": "Access state",
  "已开启": "Enabled",
  "未开启": "Disabled",
  "config.json 的 lan_access_enabled；开启后代理接受非 127.0.0.1 来源的请求":
    "lan_access_enabled in config.json; when on, the proxy accepts requests from non-127.0.0.1 sources",
  "局域网地址": "LAN address",
  "未检测到": "Not detected",
  "本机在当前网络中的 IPv4 地址（用于局域网 Agent 连接）":
    "This machine's IPv4 address on the current network (used by LAN agents)",
  "防火墙规则": "Firewall rule",
  "正常 · TCP {p}": "OK · TCP {p}",
  "存在但未通过校验": "Exists but failed validation",
  "Get-NetFirewallRule 查询结果（后端缓存 20 秒）": "Result of Get-NetFirewallRule (cached by the backend for 20 s)",
  "安全提示": "Security note",
  "无 API Key": "No API key",
  "v2 预留 API Key 中间件，详见 docs/modules/security/README.md":
    "An API key middleware is planned for v2 — see docs/modules/security/README.md",
  "局域网 Agent 接入地址": "LAN agent endpoints",
  "局域网设备上支持 OpenAI 兼容接口的 Agent 可填写下方地址（API Key 留空或任意填写）。{p}":
    "Agents on LAN devices that speak the OpenAI API can use the addresses below (the API key can be empty or arbitrary).{p}",
  " 开启局域网访问后才会显示可用地址。": " Addresses appear once LAN access is enabled.",
  "局域网 Base URL": "LAN Base URL",
  "局域网配置发现": "LAN config discovery",
  "尚未检测到局域网 IP（请确认已连接网络）": "No LAN IP detected yet (check your network connection)",
  "局域网访问未开启": "LAN access is off",
  "默认启动参数": "Default launch parameters",
  "新登记模型时的默认参数，以及手动启动与代理自动切换时的超时设置。单个模型可在「编辑参数」中覆盖。":
    "Defaults for newly registered models, plus timeouts for manual starts and automatic proxy switching. Individual models can override them in “Edit parameters”.",
  "默认上下文长度 ctx_size": "Default context length ctx_size",
  "默认 n_predict": "Default n_predict",
  "-1 表示不限制生成长度": "-1 means unlimited generation length",
  "默认 GPU 层数 n_gpu_layers": "Default GPU layers n_gpu_layers",
  "999 = 尽可能全部卸载到 GPU": "999 = offload as much as possible to the GPU",
  "llama-server 启动后等待 /health 就绪的最长时间": "How long to wait for /health after llama-server starts",
  "需为 1-3600 之间的整数（秒）": "Must be an integer between 1 and 3600 (seconds)",
  "自动切换超时（秒）": "Auto-switch timeout (s)",
  "代理切换模型时等待旧实例停止、新实例就绪的最长时间":
    "How long the proxy waits for the old instance to stop and the new one to become ready",
  "切换时排队等待": "Queue while switching",
  "queue_on_switch：等待在途请求结束后再切换；关闭则立即中断":
    "queue_on_switch: wait for in-flight requests before switching; when off, they are cut immediately",
  "数据与统计": "Data & statistics",
  "配置、模型登记、统计数据与日志均保存在本机数据目录中，不依赖数据库。":
    "Configuration, model registry, statistics and logs are all stored in the local data folder — no database involved.",
  "数据目录": "Data folder",
  "打开日志目录": "Open log folder",
  "日志目录：{dir}": "Log folder: {dir}",
  "重置统计": "Reset statistics",
  "config.json — 用户设置": "config.json — user settings",
  "models.json — 模型登记与默认参数": "models.json — model registry and default parameters",
  "stats.json — 跨重启累加的 token 统计": "stats.json — token statistics accumulated across restarts",
  "logs\\ — 每次启动一个 llama-server 日志": "logs\\ — one llama-server log per start",
  "重置全部统计": "Reset all statistics",
  "将全局与所有模型的 prompt / generated token 数、请求数清零，且不可恢复。":
    "Zeroes the global and per-model prompt / generated token counts and request counts. This cannot be undone.",
  "确认重置": "Confirm reset",
  "重置后": "After resetting,",
  "会回到全 0 状态，模型登记与设置不受影响。": "returns to all zeros; the model registry and settings are untouched.",
  "统计数据已重置": "Statistics reset",
  "设置已保存": "Settings saved",
  "添加模型失败：{errText}": "Failed to add the model: {errText}",
  "已登记模型「{name}」，可到「模型」页查看": "Registered model “{name}” — see it on the Models page",
  "更多设置与下载引导": "More settings and download guidance",

  // ---- Runtime environment menu -------------------------------------------
  "运行环境": "Runtime",
  "运行环境 · 快速配置": "Runtime · quick setup",
  "运行环境 · 点击快速修改代理端口与 llama-server 配置":
    "Runtime · click to quickly change the proxy port and llama-server configuration",
  "运行环境快捷设置": "Runtime quick settings",
  "修改代理端口或 llama-server 路径，保存后立即生效":
    "Change the proxy port or llama-server path; takes effect right after saving",
  "已配置": "Configured",
  "未配置": "Not configured",
  "还没有 llama-server？到「设置」页可一键打开官方下载页，并查看解压与自动查找步骤。":
    "No llama-server yet? The Settings page opens the official download page and explains extracting and auto-finding it.",
  "代理端口已切换为 :{proxy_port}": "Proxy port switched to :{proxy_port}",
  "运行环境已保存": "Runtime saved",
  "运行环境已保存：{join}": "Runtime saved: {join}",
  "{join}，可以直接开始使用": "{join} — you are ready to go",

  // ---- LAN confirmation modal ---------------------------------------------
  "安全风险：无 API Key 保护": "Security risk: no API key protection",
  "开启后，同一局域网内任何能访问本机端口的设备都可以直接调用模型，无需任何密钥。 请仅在家庭、实验室等可信网络使用；在公共 Wi-Fi 下请保持关闭。":
    "Once enabled, any device on the same LAN that can reach this port can call the models without any key. Use it only on trusted networks such as home or a lab; keep it off on public Wi-Fi.",
  "• 将创建 Windows 防火墙入站规则": "• A Windows Firewall inbound rule will be created:",
  "：允许专用网络（Private）访问 TCP": "allowing private networks to reach TCP",
  "• 系统会弹出管理员授权（UAC）窗口，需要确认或输入管理员凭据；取消则不会开启。":
    "• Windows will show an administrator (UAC) prompt — confirm it or enter credentials; cancelling keeps LAN access off.",
  "• 授权成功后本次运行内会复用一个隐藏的提权助手：之后的关闭、改端口、修复规则都不会再弹 UAC，退出应用后自动失效。":
    "• After the grant, a hidden elevated helper is reused for this run: disabling, changing the port and repairing the rule will not prompt again, and it expires when the app exits.",
  "• 代理只开放这一个端口，llama-server 本身（127.0.0.1:8080）不会暴露到局域网。":
    "• Only this proxy port is opened; llama-server itself (127.0.0.1:8080) stays off the LAN.",
  "• 可随时在 Dashboard 或设置页关闭，关闭时会移除该防火墙规则。":
    "• You can turn it off anytime from the Dashboard or the Settings page; the firewall rule is removed then.",
  "确认开启": "Enable",
  "正在等待管理员授权，请在系统 UAC 弹窗中完成确认…":
    "Waiting for administrator rights — confirm the Windows UAC prompt…",
  "关闭局域网访问并移除防火墙规则（本次运行未获得管理员授权时会触发 UAC）":
    "Turn off LAN access and remove the firewall rule (triggers UAC when this run has no administrator grant yet)",
  "局域网 Agent 可访问": "LAN agents can reach",

  // ---- Onboarding ----------------------------------------------------------
  "欢迎使用 LlamaValet": "Welcome to LlamaValet",
  "首次使用引导：两步准备好本地模型环境，全部在本机完成。":
    "First-run guide: get your local model environment ready in two steps, entirely on this machine.",
  "稍后再说": "Later",
  "重新检测": "Re-detect",
  "开始使用": "Get started",
  "运行环境已就绪": "The runtime environment is ready",
  "运行环境已就绪，可以开始使用了": "The runtime environment is ready — you can start using it",
  "运行环境已就绪：llama-server 与 GGUF 模型都检测到了，点击「开始使用」选择模型即可。":
    "The runtime environment is ready: llama-server and GGUF models were both detected. Click “Get started” and pick a model.",
  "仍未检测完整，请按引导继续操作": "Detection is still incomplete — follow the guide to continue",
  "llama-server 推理引擎": "llama-server inference engine",
  "已自动找到": "Found automatically",
  "LlamaValet 通过 llama.cpp 的": "LlamaValet runs models through llama.cpp's",
  "运行模型，目前还没有检测到它。": "to run models, but it has not been detected yet.",
  "选择 llama-server.exe…": "Choose llama-server.exe…",
  "手动选择已经解压好的 llama-server.exe": "Pick the llama-server.exe you already extracted",
  "步骤：下载 Windows x64 压缩包（NVIDIA 显卡选 cuda 版）→ 解压到任意目录（如":
    "Steps: download the Windows x64 archive (cuda build for NVIDIA GPUs) → extract it anywhere (for example",
  "）→ 点「自动查找」，或直接选择解压出的 llama-server.exe。":
    ") → click “Auto-find”, or pick the extracted llama-server.exe directly.",
  "没有在常见位置找到 llama-server.exe。请先点击「下载 llama-server」下载并解压，再点「自动查找」或「选择 llama-server.exe…」。":
    "llama-server.exe was not found in the usual places. Click “Download llama-server”, extract it, then click “Auto-find” or “Choose llama-server.exe…”.",
  "GGUF 模型文件": "GGUF model files",
  "已登记 {p}个": "{p} registered",
  "已自动检测并登记 {auto_registered} 个 GGUF 模型，现在可以在 Dashboard 选择模型启动了。":
    "Detected and registered {auto_registered} GGUF models automatically — pick one on the Dashboard to start.",
  "模型库中已有 {registered} 个 GGUF 模型，可以随时启动。":
    "The library already has {registered} GGUF models and they can be started anytime.",
  "还没有可用的 GGUF 模型。下面是按你的电脑配置挑选的入门示例，下载一个就能开始对话。":
    "No usable GGUF model yet. Below is a starter example picked for your hardware — download one and you can start chatting.",
  "根据你的配置推荐": "Recommended for your hardware",
  "内存 {formatBytes}": "Memory {formatBytes}",
  "显存 {formatBytes}": "VRAM {formatBytes}",
  "{memoryLine}· 下载页里找文件名类似": "{memoryLine}· look for a file named like",
  "的文件": "on the download page",
  "选择 GGUF 文件…": "Choose GGUF file…",
  "已经下载了 .gguf 文件？点击选择它（同目录的分片会自动合并）":
    "Already downloaded a .gguf file? Pick it here (shards in the same folder are merged automatically)",
  "选择模型目录…": "Choose model folder…",
  "选择存放 GGUF 文件的目录，加入扫描根目录并立即扫描登记":
    "Pick the folder holding your GGUF files; it is added to the scan roots and scanned right away",
  "选择存放 GGUF 模型的目录": "Choose the folder holding your GGUF models",
  "下载完成后点「选择 GGUF 文件…」，或放进任意目录后点「选择模型目录…」。":
    "After downloading, click “Choose GGUF file…”, or put it in any folder and click “Choose model folder…”.",
  "检测时间 {slice}· 设置与模型仅保存在本机，应用后台不联网；下载按钮仅在点击时打开默认浏览器。":
    "Detected at {slice} · settings and models stay on this machine and the app never goes online on its own; download buttons only open your browser when clicked.",
  "已配置 llama-server：{path}": "Configured llama-server: {path}",
  "所选文件无法通过校验：{errText}。请确认选择的是 llama.cpp 发行包里的 llama-server.exe。":
    "The selected file failed validation: {errText}. Make sure it is llama-server.exe from a llama.cpp release.",
  "已登记模型「{name}」，现在可以在 Dashboard 启动它了":
    "Registered model “{name}” — you can start it from the Dashboard now",
  "扫描完成：新登记 {models_added} 个模型": "Scan finished: {models_added} models registered",
  "该目录中的模型已经登记过了": "Models in this folder are already registered",
  "该目录下没有找到有效的 GGUF 模型文件（需大于 1 MB）。请确认下载已完成，或直接点击「选择 GGUF 文件…」。":
    "No valid GGUF model file (larger than 1 MB) was found in this folder. Check that the download finished, or click “Choose GGUF file…”.",
  "扫描目录失败：{errText}": "Failed to scan the folder: {errText}",
  "重新检测失败：{errText}": "Re-detection failed: {errText}",
  "已自动检测并填入配置": "Detected and filled in automatically",
  "已自动配置 llama-server": "llama-server configured automatically",
  "已自动登记 {auto_registered} 个模型": "{auto_registered} models registered automatically",
  "选择 llama-server.exe": "Choose llama-server.exe",
  "选择已下载的 GGUF 模型文件": "Choose the downloaded GGUF model file",
  "选择 GGUF 模型文件": "Choose a GGUF model file",
  "选择模型扫描根目录": "Choose a model scan root",
  "可执行文件": "Executable",
  "GGUF 模型": "GGUF model",

  // ---- Agent prompt --------------------------------------------------------
  "Agent 引导 Prompt": "Agent onboarding prompt",
  "复制后发给你的 Agent，它就能自己读取配置并调用本机模型":
    "Copy it and send it to your agent — it can then read the config and call your local models",
  "点击复制给 Agent 的接入引导 Prompt；把它粘贴发送给 Cline / Continue 等 Agent，它就会读取本机配置并调用模型":
    "Click to copy the onboarding prompt for agents; paste it into Cline / Continue or any agent and it will read the local config and call your models",
  "已复制 Agent 引导 Prompt，直接发送给你的 Agent 即可接入":
    "Copied the agent onboarding prompt — send it to your agent to connect",
  "你可以使用本机 LlamaValet 提供的本地模型推理服务。":
    "You can use the local model inference service provided by LlamaValet on this machine.",
  "先 GET {configUrl}，读取 proxy.local_base_url 与 models 数组；":
    "First GET {configUrl} and read proxy.local_base_url and the models array;",
  "按任务需要从 models[].id 中选择一个模型（优先 recommended=true / is_active=true）。":
    "Pick one model from models[].id for the task (prefer recommended=true / is_active=true).",
  "之后以 OpenAI 兼容格式 POST {base}/chat/completions（base_url 已含 /v1），":
    "Then POST to {base}/chat/completions in OpenAI-compatible format (base_url already includes /v1),",
  "把所选 models[].id 填入请求体的 model 字段即可；如果该模型尚未运行，代理会自动停止当前实例并冷启动它":
    "put the chosen models[].id in the request body's model field; if that model is not running, the proxy stops the current instance and cold-starts it",
  "（queue 模式会等待进行中的请求结束，最长等待 switch_behavior.max_switch_wait_sec 秒）。":
    "(queue mode waits for in-flight requests to finish, up to switch_behavior.max_switch_wait_sec seconds).",
  "需要流式输出时设置 stream=true。切换模型后请先等待首个 token 返回。":
    "Set stream=true for streaming. After switching models, wait for the first token before continuing.",

  // ---- Misc shared ---------------------------------------------------------
  "已复制{label}：{value}": "Copied {label}: {value}",
  "点击复制{label}": "Click to copy {label}",
  "复制失败，请手动选择地址复制": "Copy failed — select the address and copy it manually",
  "局域网 Base URL ": "LAN Base URL ",
  "OpenAI Base URL": "OpenAI Base URL",
  "Prompt Tokens": "Prompt tokens",
  "Generated Tokens": "Generated tokens",
  "Starting": "Starting",
  "Running": "Running",
  "Stopping": "Stopping",
  "Failed": "Failed",
  "Idle": "Idle",
  "CPU": "CPU",
  "MoE": "MoE",
  "Agent": "Agent",
  "在浏览器中打开": "Open in browser",
  "，": ", ",

  // ---- Placeholders / examples --------------------------------------------
  "例如 Qwen2.5-7B-Instruct-Q4_K_M": "e.g. Qwen2.5-7B-Instruct-Q4_K_M",
  "例如 Qwen2.5-7B-Instruct (Q4_K_M)": "e.g. Qwen2.5-7B-Instruct (Q4_K_M)",
  "例如 --threads 8 --flash-attn on --cache-type-k q8_0": "e.g. --threads 8 --flash-attn on --cache-type-k q8_0",
  "约 {formatBytes}": "about {formatBytes}",

  // ---- Second pass --------------------------------------------------------
  " · {expert_count} 个专家": " · {expert_count} experts",
  "MoE 架构": "MoE architecture",
  "MoE 架构{p}": "MoE architecture{p}",
  "MoE 架构：{architecture}": "MoE architecture: {architecture}",
  "auto：不传 --n-gpu-layers，由 llama.cpp 自动决定卸载层数（大 MoE 模型默认）":
    "auto: --n-gpu-layers is omitted and llama.cpp decides how many layers to offload (default for large MoE models)",
  "auto：不传 --n-gpu-layers，由 llama.cpp 自动决定（大 MoE 模型默认）":
    "auto: --n-gpu-layers is omitted and llama.cpp decides (default for large MoE models)",
  "{model_name} · 显示内存环形缓冲中最后 {length} 行（最多保留 200 行）":
    "{model_name} · showing the last {length} lines of the in-memory ring buffer (keeps up to 200 lines)",
  "{p}查看「{name}」的启动与参数": "{p}view launch settings and parameters for “{name}”",
  "{requests_processing}（已解码 {formatNumber}）": "{requests_processing} ({formatNumber} decoded)",
  "—（当前构建未导出）": "— (not exported by this build)",
  "使用默认参数启动「{name}」": "Start “{name}” with its default parameters",
  "允许局域网设备访问代理端口：创建防火墙规则（会触发 UAC）":
    "Allow LAN devices to reach the proxy port: creates a firewall rule (triggers UAC)",
  "局域网访问已开启 · 点击关闭并移除防火墙规则（会触发 UAC）":
    "LAN access is on · click to disable it and remove the firewall rule (triggers UAC)",
  "已在浏览器打开 llama.cpp 发布页：下载 Windows x64 压缩包并解压即可":
    "Opened the llama.cpp releases page in your browser: download the Windows x64 archive and extract it",
  "已在浏览器打开 {name} 下载页：下载 Q4_K_M 模型文件（约 {formatBytes}）":
    "Opened the {name} download page in your browser: download the Q4_K_M model file (about {formatBytes})",
  "已登记 {registered} 个": "{registered} registered",
  "当前 llama.cpp 构建未导出 kv_cache_usage_ratio（见 docs/llama-cpp-compat.md）":
    "This llama.cpp build does not export kv_cache_usage_ratio (see docs/llama-cpp-compat.md)",
  "当前运行中 · ": "Currently running · ",
  "最大化": "Maximize",
  "还原": "Restore",
  "最近一次 /metrics 采样：{sampled_at}": "Last /metrics sample: {sampled_at}",
  "最近完成的请求速度：llamacpp:predicted_tokens_seconds（tokens/s）":
    "Speed of the last finished request: llamacpp:predicted_tokens_seconds (tokens/s)",
  "正在启动「{name}」…": "Starting “{name}”…",
  "添加于 {added_at}": "Added {added_at}",
  "点击在浏览器中搜索模型「{name}」": "Click to search for model “{name}” in your browser",
  "点击复制所在目录{p}": "Click to copy the containing folder{p}",
  "生成中实时速度：/slots next_token.n_decoded 差分（tokens/s）":
    "Live speed while generating: delta of /slots next_token.n_decoded (tokens/s)",

  // ---- Model recommendation system ----------------------------------------
  "当前设备内存不足，暂无法在本地运行可用模型。感谢下载！建议升级到 8GB 以上内存，或使用云端版本。":
    "This device does not have enough memory to run an available local model. Thanks for downloading! Consider upgrading to 8GB+ RAM or using a cloud version.",
  "已根据你的设备自动选择最稳妥的模型：{model}。无需设置，点击开始即可。":
    "Selected the safest model for your hardware: {model}. No setup needed — just click Start.",
  "从 GitHub 或 Gitee 获取最新推荐配置":
    "Fetch the latest recommendation config from GitHub or Gitee",
  "更新推荐配置": "Update recommendation config",
  "正在更新…": "Updating…",
  "文件名类似": "file name like",
  "下载源：国内镜像": "Download source: domestic mirror",
  "下载源：Hugging Face": "Download source: Hugging Face",
  "可选：{name}（速度较慢，适合愿意等待）。":
    "Optional: {name} (slower, for users willing to wait).",
  "点击后由默认浏览器直接下载 GGUF 文件":
    "Opens your default browser and downloads the GGUF file directly",
  "点击后由默认浏览器直接下载 GGUF 文件（约 {formatBytes}）":
    "Opens your default browser and downloads the GGUF file directly (about {formatBytes})",
  "已在浏览器开始下载 {name}（约 {formatBytes}）":
    "Started downloading {name} in your browser (about {formatBytes})",
  "下载可选模型": "Download optional model",
  "降档链：{chain}": "Downgrade chain: {chain}",
  "推荐配置已更新：版本 {version}（来源：{source}）":
    "Recommendation config updated: version {version} (source: {source})",
  "新手引导：环境检测或操作失败": "Onboarding: environment detection or action failed",
  "更新推荐配置失败：{errText}": "Failed to update recommendation config: {errText}",
  "内置默认": "Bundled default",
  "本地缓存": "Local cache",
  "模型推荐配置": "Model recommendation config",
  "决定新手引导与推荐弹窗中的模型清单、显存/内存分档与降档规则。更新只会在你点击按钮时联网，从 GitHub 或 Gitee 获取最新配置文件。":
    "Controls the model list, VRAM/RAM tiers and downgrade rules shown in the onboarding and recommendation dialog. It only goes online when you click an update button to fetch the latest config from GitHub or Gitee.",
  "版本 {version} · 更新于 {updated_at} · 共 {model_count} 个模型 · 来源：{source}":
    "Version {version} · updated {updated_at} · {model_count} models · source: {source}",
  "正在读取推荐配置信息…": "Loading recommendation config info…",
  "配置文件保存在 %APPDATA%\\llama-valet\\model-recommendation.json；更新失败时保留当前配置。":
    "The config is saved at %APPDATA%\\llama-valet\\model-recommendation.json; the current config is kept if an update fails.",
  "从 GitHub 更新": "Update from GitHub",
  "从 Gitee 更新": "Update from Gitee",
  "从 GitHub 获取最新推荐配置": "Fetch the latest recommendation config from GitHub",
  "从 Gitee 获取最新推荐配置": "Fetch the latest recommendation config from Gitee",
  "llama-server 校验失败": "llama-server validation failed",
  "已复制排错信息，可直接粘贴给 LLM 或 Agent":
    "Copied the troubleshooting report — paste it into an LLM chat or an agent",
  "复制失败，请手动选择报错文本复制":
    "Copy failed — select the error text and copy it manually",
  "复制包含错误信息、日志与上下文的排错报告，可直接粘贴给 LLM 或 Agent":
    "Copy a troubleshooting report (error, logs and context) to paste into an LLM chat or an agent",
  "复制排错信息": "Copy troubleshooting info",
  "打开模型页面": "Open model page",
  "已在浏览器打开模型页面": "Opened the model page in your browser",
  "首次启动会跟随系统默认语言，切换后立即生效并记住选择。":
    "On first launch the app follows your system language; switching takes effect immediately and is remembered.",
  "打开引导窗口": "Open onboarding window",
  "重新检测环境并打开新手引导窗口":
    "Re-run environment detection and open the onboarding guide window",
  "点击后由默认浏览器直接下载适用于当前系统的 llama-server 压缩包": "Opens your default browser and downloads the llama-server archive for your system directly",
  "已在浏览器开始下载 llama-server：{file}": "Started downloading llama-server in your browser: {file}",
  "① 点击「下载 llama-server」自动下载适配当前系统的压缩包（已按操作系统与界面语言选择直链）": "① Click “Download llama-server” to automatically download the archive for your system (the direct link is chosen by OS and UI language)",
  "步骤：点击「下载 llama-server」自动下载适配当前系统的压缩包 → 解压到任意目录（如": "Steps: click “Download llama-server” to automatically download the archive for your system → extract it anywhere (for example",
  "已删除 {count} 个日志文件": "Deleted {count} log files",
  "已删除 {count} 个日志文件，{failed} 个正在使用未能删除": "Deleted {count} log files; {failed} are in use and were skipped",
  "日志文件正在使用，未能删除": "The log file is in use and could not be deleted",
  "没有可删除的日志文件": "No log files to delete",
  "删除日志失败：{errText}": "Failed to delete logs: {errText}",
  "token 统计数据": "Token statistics",
  "删除日志": "Delete logs",
  "删除全部日志": "Delete all logs",
  "将删除 logs 目录下所有过往的 llama-server 日志文件，且不可恢复。": "Deletes every past llama-server log file in the logs folder; this cannot be undone.",
  "确认删除": "Confirm delete",
  "模型、设置与统计数据不受影响；正在运行中的日志文件可能因被占用而跳过。": "Models, settings and statistics are not affected; a log file in use by a running server may be skipped.",
  "存储位置": "Storage locations",
  "已复制路径": "Path copied",
  "用户数据目录": "User data folder",
  "配置、模型登记、统计与 log/recommendation 数据": "Settings, registered models, stats, logs and recommendation data",
  "日志目录": "Logs folder",
  "每次启动 llama-server 的日志文件": "Per-launch llama-server log files",
  "WebView2 用户数据": "WebView2 user data",
  "界面缓存、语言偏好与自定义背景图（localStorage）": "UI cache, language preference and custom background (localStorage)",
  "程序安装目录": "Install folder",
  "应用可执行文件与卸载程序（由安装程序管理）": "Application executable and uninstaller (managed by the installer)",
  "存储位置与卸载清理": "Storage locations & uninstall cleanup",
  "下面列出应用在安装与使用过程中会创建、修改或占用的目录；点击路径可复制。": "Below are the folders the app creates, modifies or occupies during installation and use; click a path to copy it.",
  "正在读取存储位置…": "Loading storage locations…",
  "点击复制路径": "Click to copy the path",
  "卸载时的清理行为": "Uninstall cleanup behavior",
  "卸载时会询问是否保留用户数据：选择“保留”只删除程序本体；选择“不保留”会一并删除用户数据目录、日志、WebView2 用户数据，并尝试移除局域网防火墙规则（组 LlamaValet）。程序安装目录由卸载程序自动删除。": "During uninstall you are asked whether to keep user data: choosing “Keep” only removes the program; choosing “Don't keep” also deletes the user data folder, logs, WebView2 user data, and tries to remove the LAN firewall rule (group LlamaValet). The install folder is removed by the uninstaller automatically.",
  "如果连接测试通过，则把这个本地代理添加到当前 Agent 的模型配置中，以便我直接从模型列表中选择使用。": "If the connection test passes, add this local proxy to the current Agent's model configuration so I can select and use it directly from the model list.",
  "感谢您的下载和尝试。": "Thank you for downloading and trying LlamaValet.",
  "当前设备暂时无法在本地运行可用模型。": "This device cannot currently run an available local model.",
  "瓶颈原因：": "Bottleneck: ",
  "内存（RAM）": "memory (RAM)",
  "内存（RAM）或显存更大的独立显卡": "memory (RAM) or a dedicated GPU with more VRAM",
  "如果想要升级设备来运行，建议升级{device}。": "If you would like to upgrade your device to run models, consider upgrading {device}.",
  "在卸载时选择删除用户数据，能够清理干净本应用对您的设备所做的所有修改。": "When uninstalling, choose to delete user data to clean up all changes this app made to your device.",
  "可用内存 {available}GB（总内存 {total}GB），运行最小模型 {model} 至少需要 {required}GB": "Available memory {available} GB (total {total} GB); the smallest model {model} needs at least {required} GB.",
  "可用内存 {available}GB（总内存 {total}GB），运行最小模型 {model} 至少需要 {required}GB；可用显存 {vramFree}GB（总显存 {vramTotal}GB，GPU 路线至少需要 {vramRequired}GB）": "Available memory {available} GB (total {total} GB); the smallest model {model} needs at least {required} GB. Free VRAM {vramFree} GB (total {vramTotal} GB; the GPU route needs at least {vramRequired} GB).",
  "决定新手引导与推荐弹窗中的模型清单、显存/内存分档与降档规则。更新只会在你点击按钮时联网，从 GitHub 或已配置的 Gitee 镜像获取最新配置文件。": "Defines the model catalog, VRAM/RAM tier tables and downgrade rules used by onboarding and the recommendation dialog. Network access happens only when you click the button, fetching the latest mapping table from GitHub or a configured Gitee mirror.",
  "解压后请在「运行环境」中把路径指向新的 llama-server.exe。": "After extracting, point the llama-server path to the new llama-server.exe in Runtime environment.",
  "已下载 llama-server（{label}）的两个压缩包到下载目录：{files}。请把两个包解压到同一目录（DLLs 运行库与 llama-server.exe 放在一起）。": "Downloaded both llama-server ({label}) archives to your Downloads folder: {files}. Extract both archives into the same folder (keep the DLLs next to llama-server.exe).",
  "已下载 llama-server（{label}）到下载目录：{file}": "Downloaded llama-server ({label}) to your Downloads folder: {file}",
  "下载 llama-server 失败：{errText}": "Failed to download llama-server: {errText}",
  "选择存放解压后 llama-server 的目录": "Choose a folder for the extracted llama-server",
  "已解压并归档到 {dir}，已自动配置 llama-server": "Extracted and archived to {dir}; llama-server configured automatically",
  "解压失败：{errText}": "Extraction failed: {errText}",
  "后端：{backend}": "Backend: {backend}",
  "缺少 DLLs": "Missing DLLs",
  "当前 llama-server 是 CPU 版，无法使用独立显卡加速。建议下载 GPU 版（{label}）并替换路径。": "The current llama-server is the CPU build and cannot use the dedicated GPU. Download the GPU build ({label}) and replace the path.",
  "会同时下载主包与 DLLs 运行库包，请把两个包解压到同一目录，并让 DLLs 与 llama-server.exe 放在一起。": "Both the main archive and the runtime DLLs archive will be downloaded. Extract both into the same folder and keep the DLLs next to llama-server.exe.",
  "下载 GPU 版（{label}）": "Download GPU build ({label})",
  "检测到 CUDA 版 llama-server，但缺少 CUDA 运行库 DLLs（cudart / cublas）。请把 DLLs 压缩包解压到 llama-server.exe 所在目录。": "A CUDA build of llama-server was detected, but the CUDA runtime DLLs (cudart / cublas) are missing. Extract the DLLs archive into the folder containing llama-server.exe.",
  "下载 DLLs 包（{label}）": "Download DLLs package ({label})",
  "点击后直接下载适配当前系统与显卡的 llama-server 压缩包到系统下载目录": "Downloads the llama-server archive matching your OS and GPU directly into your Downloads folder",
  "下载 llama-server（{label}）": "Download llama-server ({label})",
  "将同时下载两个压缩包：{main} 与 {dlls}。请把两个包都解压到同一目录（如 D:\\llama.cpp），确保 DLLs 运行库与 llama-server.exe 放在一起，然后点「自动查找」。下载完成后如尚未解压，会提示协助解压归档。": "Two archives will be downloaded: {main} and {dlls}. Extract both into the same folder (e.g. D:\\llama.cpp), make sure the DLLs sit next to llama-server.exe, then click \"Auto-find\". If the archives are still not extracted after downloading, you will be offered assisted extraction.",
  "步骤：点击「下载 llama-server」直接下载适配当前系统与显卡的压缩包到系统下载目录 → 解压到任意目录（如": "Steps: click \"Download llama-server\" to download the archive matching your OS and GPU into your Downloads folder → extract it into any folder (e.g.",
  "检测时间 {slice}· 设置与模型仅保存在本机，应用后台不联网；下载仅在你点击按钮后发起。": "Checked at {slice} · Settings and models stay on this machine; the app makes no background network requests. Downloads start only after you click a button.",
  "协助解压 llama-server": "Help extract llama-server",
  "检测到您已经下载了 llama-server 压缩包（{files}），但还没有解压归档，因此尚未检测到运行环境。是否由我帮您把压缩包解压并放到同一目录？": "It looks like you already downloaded the llama-server archive(s) ({files}) but have not extracted them yet, so the runtime is not detected. Would you like me to extract them together into one folder?",
  "两个压缩包会解压到同一目录，DLLs 运行库与 llama-server.exe 放在一起。": "Both archives will be extracted into the same folder so the DLLs sit next to llama-server.exe.",
  "暂不": "Not now",
  "帮我解压并归档": "Extract for me",
  "CUDA 版 llama-server 缺少运行库 DLLs（cudart / cublas）": "The CUDA build of llama-server is missing runtime DLLs (cudart / cublas)",
  "llama-server 后端：{backend}": "llama-server backend: {backend}",
  "当前后端": "Current backend",
  "当前 llama-server 是 CPU 版，无法使用独立显卡加速；到设置页可下载 GPU 版（CUDA）。": "The current llama-server is the CPU build and cannot use the dedicated GPU; download a GPU build (CUDA) from Settings.",
  "解压后请点击「自动查找」或「浏览…」选择新的 llama-server.exe 并保存设置。": "After extracting, click \"Auto-find\" or \"Browse…\" to select the new llama-server.exe and save the settings.",
  "① 点击「下载 llama-server」直接下载适配当前系统、界面语言与显卡的压缩包到系统下载目录（{variant}）": "① Click \"Download llama-server\" to download the archive matching your OS, UI language and GPU directly into your Downloads folder ({variant})",
  "② 把主包与 DLLs 运行库包都解压到同一目录（如 D:\\llama.cpp），确认里面有 llama-server.exe 且 DLLs 与它在同一级": "② Extract both the main archive and the DLLs archive into the same folder (e.g. D:\\llama.cpp); make sure llama-server.exe and the DLLs are side by side",
  "正在下载 llama-server": "Downloading llama-server",
  "准备下载…": "Preparing download…",
  "测速选源…": "Testing mirrors…",
  "已完成": "Done",
  "DLLs 运行库": "Runtime DLLs",
  "主程序": "Main package",
  "已最小化窗口，下载在后台继续；点击任务栏图标可随时查看进度。": "Window minimized; downloads continue in the background. Click the taskbar icon to check progress at any time.",
  "最小化窗口失败：{errText}": "Failed to minimize the window: {errText}",
  "停止下载失败：{errText}": "Failed to stop downloads: {errText}",
  "仍有 {count} 个下载正在进行": "{count} downloads are still running",
  "是否保留未下载完成的文件？": "Keep the incomplete download files?",
  "关闭窗口时要保持下载吗？": "Keep downloading when closing the window?",
  "选择「保留并退出」会留下 .part 临时文件，下次下载时可断点续传；选择「删除并退出」会清理这些未完成文件。": "Choose \"Keep and exit\" to leave the .part temp files for resuming later; choose \"Delete and exit\" to remove these incomplete files.",
  "选择「后台下载」会最小化窗口并保持下载继续；选择「停止并退出」会结束所有由本应用启动的下载与推理进程。": "Choose \"Download in background\" to minimize the window and keep downloading; choose \"Stop and exit\" to end every download and inference process this app started.",
  "正在停止下载…": "Stopping downloads…",
  "关闭弹窗并继续留在应用中": "Close this dialog and stay in the app",
  "结束所有由本应用启动的下载与推理进程并退出": "End all downloads and inference processes started by this app, then exit",
  "停止下载并退出": "Stop downloads & exit",
  "最小化窗口并保持下载在后台继续": "Minimize the window and keep downloading in the background",
  "后台下载": "Download in background",
  "返回上一步": "Go back",
  "返回": "Back",
  "删除未下载完成的 .part 临时文件后退出": "Delete the incomplete .part files and exit",
  "删除并退出": "Delete and exit",
  "保留 .part 临时文件后退出，下次下载可断点续传": "Keep the .part files and exit; the next download can resume",
  "保留并退出": "Keep and exit",
  "已暂停": "Paused",
  "下载中": "Downloading",
  "下载失败": "Download failed",
  "没有可复制的下载链接": "No download link to copy",
  "已复制下载链接": "Download link copied",
  "复制失败，请重试": "Copy failed, please try again",
  "暂停或继续下载失败：{errText}": "Failed to pause or resume the download: {errText}",
  "下载失败：{message}": "Download failed: {message}",
  "未知错误": "Unknown error",
  "复制当前下载链接（多个文件时每行一个）": "Copy the current download link (one per line for multiple files)",
  "复制下载链接": "Copy download link",
  "继续下载": "Resume download",
  "暂停下载": "Pause download",
  "已下载并登记模型「{name}」（{file}）": "Downloaded and registered model \"{name}\" ({file})",
  "下载模型失败：{errText}": "Failed to download the model: {errText}",
  "点击后由应用直接下载推荐 GGUF 到系统下载目录并自动登记（约 {formatBytes}）": "Downloads the recommended GGUF into your Downloads folder and registers it automatically (about {formatBytes})",
  "正在下载 GGUF…": "Downloading GGUF…",
  "下载完成后会自动登记到模型库；也可以点「选择 GGUF 文件…」或「选择模型目录…」手动添加。": "Once downloaded it is registered in the model library automatically; you can also add one manually via \"Choose GGUF file…\" or \"Choose model folder…\".",
  "在应用内下载可选 GGUF 并自动登记（约 {formatBytes}）": "Download the optional GGUF in-app and register it automatically (about {formatBytes})",
  "下载中…": "Downloading…",
  "「{name}」已经是当前活跃模型": "\"{name}\" is already the active model",
  "点击切换到「{name}」": "Click to switch to \"{name}\"",
  "当前正在运行「{current}」。是否直接切换到「{name}」？切换会停止当前实例并启动新模型。": "\"{current}\" is currently running. Switch directly to \"{name}\"? This stops the current instance and starts the new model.",
  "是否直接启动并切换到「{name}」？": "Start and switch to \"{name}\" directly?",
  "切换到「{name}」": "Switch to \"{name}\"",
  "切换后将使用该模型的默认参数（上下文 {ctx}）启动 llama-server。": "Switching starts llama-server with this model's default settings (context {ctx}).",
  "关闭弹窗，不切换当前模型": "Close this dialog without switching",
  "停止当前实例并启动「{name}」作为新的活跃模型": "Stop the current instance and start \"{name}\" as the new active model",
  "正在切换…": "Switching…",
} as const;
# LlamaHerd

Windows 桌面应用（Tauri 2 + Rust + React）：扫描并管理本地 GGUF 模型，通过 llama.cpp 的 `llama-server` 启动模型，并用代理端口对外暴露 OpenAI 兼容 API，Agent 用 `model` 字段即可自动切换模型。

设计契约见 [`docs/设计文档.md`](docs/设计文档.md)。

## 开发环境

- Node.js ≥ 22 + pnpm
- Rust stable（`x86_64-pc-windows-gnu` 目标）+ winlibs mingw64
- WebView2 Runtime（Windows 11 自带）

本机的便携工具链位于 `E:\Projects\NotosDesktopMicroNotes\.toolchain`（rustup / cargo / mingw64），
`scripts/tauri.ps1` 会自动把它注入环境变量；如果你的机器已有 Rust 工具链，直接 `pnpm tauri ...` 即可。

## 常用命令

```powershell
pnpm install                                   # 安装前端依赖
pnpm dev                                       # 仅启动 Vite 前端（浏览器调试，无 Tauri IPC）
pnpm build                                     # 前端类型检查 + 构建到 dist/
cd src-tauri; cargo test                       # Rust 单元测试

# 桌面应用（自动注入便携工具链）
scripts\tauri.ps1 dev                          # 开发模式运行
scripts\tauri.ps1 build --debug --no-bundle    # 生成可独立运行的调试 exe（内嵌前端资源）
scripts\tauri.ps1 build --no-bundle            # Release exe（LTO，耗时较长）
```

GNU 目标下构建产物位于 `src-tauri/target/debug/llamaherd.exe` 或 `src-tauri/target/release/llamaherd.exe`。

> 注意：`cargo build` 的 debug 产物默认使用 `devUrl`（需要 `pnpm dev` 同时运行）；
> 直接 `cargo build --release` 也必须带 `--features custom-protocol` 才会内嵌 `dist/`（等价于 `tauri build --no-bundle`），否则窗口会尝试加载 `http://localhost:1420` 而显示空白。

## 数据目录

`%APPDATA%\llama-hub\`

| 文件 | 内容 |
| --- | --- |
| `config.json` | 用户设置（llama-server 路径、扫描根目录、代理端口、默认参数…） |
| `models.json` | 模型登记（名称、分片文件、量化、默认参数、Agent 能力标签） |
| `stats.json` | 全局 + 按模型的 token / 请求累计统计 |
| `model-recommendation.json` | 用户主动更新后缓存的推荐映射表（缺省时使用内置 `config/model-recommendation.json`） |
| `logs\` | 每次启动 llama-server 的日志文件 |

## 目录结构

```
src/                    React 前端（Vite + TypeScript + Tailwind CSS v4 + TanStack Query）
  components/           Sidebar、通用 UI、模态框、Toast、模型编辑弹窗
  pages/                Dashboard / 模型 / 会话 / 设置
  lib/                  invoke 封装与格式化工具
src-tauri/              Rust 后端（Tauri 2）
  src/config.rs         config.json 读写与校验
  src/models.rs         模型条目、分片/量化/参数规模解析
  src/scanner.rs        模型扫描（目录剪枝、并行遍历、GGUF 文件头校验、分片合并）
  src/finder.rs         llama-server.exe 自动查找与 --version 校验
  src/gguf.rs           GGUF 文件头元数据解析（架构 / MoE 专家数）
  src/gpu.rs            显存探测（nvidia-smi）
  src/process.rs        llama-server 进程管理（状态机 / 日志 / 失败反馈）
  src/proxy.rs          OpenAI 兼容路由代理（/v1/*、/health、/api/agent/config）
  src/metrics.rs        MetricsCollector：每秒抓取 /metrics + /slots、实时速度、增量统计与落盘
  src/hardware.rs       HardwareMonitor：CPU / 内存 / NVIDIA GPU（每 2 秒采样）
  src/firewall.rs       FirewallManager：Windows 防火墙入站规则（会话级提权助手：每次应用运行仅一次 UAC / 命名管道复用 / 状态查询缓存 / 局域网开关）
  src/onboarding.rs     Onboarding（M7）：首次启动后台静默检测 llama-server / GGUF、自动配置/登记、按硬件推荐示例 GGUF
  src/recommend.rs      模型推荐系统：表驱动推荐 / 加载前校验与降档（复用 Dashboard 硬件采样）、配置校验与 GitHub/Gitee 更新
config/model-recommendation.json  模型目录（7 个模型 + 中英双语下载直链）与 GPU/CPU 推荐档位表（内置默认）
  src/stats.rs          stats.json 统计
  src/state.rs          共享状态与持久化
  src/commands.rs       Tauri IPC commands
docs/modules/agent/     Agent 接入与智能配置 API（M6）
docs/modules/security/  API Key 中间件预留设计
scripts/                tauri.ps1（工具链包装）、gen-icon.py（图标源生成）
```

## 里程碑进度

- [x] **M1 骨架 + 模型管理**：Tauri 骨架、Config、Scanner、模型列表 UI、自动查找 llama-server；另按用户确认提前交付操作栏「启动」按钮 + 启动配置弹窗（ProcessManager 最小实现：启动 / 健康检查 / 日志落盘 / 停止 / 崩溃检测），以及 [`docs/GUI设计原则.md`](docs/GUI设计原则.md) 定义的交互（点击复制、量化搜索、重复添加高亮、统一 Tooltip）
- [x] **M2 智能启动**：ProcessManager 状态机（Starting / Running / Stopping / Failed）、启动配置弹窗新增 `--alias` 别名、日志文件落盘 + 200 行内存环形缓冲实时 tee（启动中弹窗实时尾行、Dashboard「实时日志」弹窗、会话页活跃实例信息与实时日志）、超时/崩溃失败反馈（原因 + 日志路径 + 最后 30 行）
- [x] **M3 代理与路由**：axum 代理监听 `proxy_port`（默认 18080），`/v1/models` 返回全部已登记模型，`/v1/chat/completions` 等按 `model` 自动切换活跃实例并 SSE 流式透传；`queue_on_switch` 排队 / 中断两种模式与切换超时；`/health`、`/api/agent/config`；Dashboard 与设置页展示代理状态、可复制的 OpenAI Base URL 与 Agent 配置发现地址
- [x] **M4 Dashboard + 监控**：MetricsCollector 每秒抓取 `/metrics` 与 `/slots`（Prometheus 解析、差分累计到 `stats.json`、5 秒 / 实例退出时原子落盘、停止/切换前补采最后快照）；基于 `/slots` `next_token.n_decoded` 的流式**实时生成速度**与已解码 token 数；HardwareMonitor 每 2 秒采样 CPU / 内存 / GPU（无 NVIDIA 隐藏 GPU 行）；Dashboard 新增「会话 · 实时推理指标」卡（prompt/generated tokens、prompt/生成速度、KV Cache、并发槽位、处理/排队请求）、「硬件占用」卡与 Hero 实时生成速度；会话页新增指标面板与可展开的原始 `/metrics` 文本。llama.cpp 差异见 [`docs/llama-cpp-compat.md`](docs/llama-cpp-compat.md)
- [x] **M5 局域网 + 打磨**：`firewall.rs`（`Get-NetFirewallRule` 状态查询与 20 秒缓存、`New-NetFirewallRule` / `Remove-NetFirewallRule` 改由会话级提权助手执行：本次应用运行首次防火墙操作弹一次 UAC 启动隐藏提权 PowerShell，通过私有命名管道（`\\.\pipe\llamaherd-elev-<pid>-<uuid>`，固定 APPLY / REMOVE / PING / QUIT 协议）复用；后续开关、改端口、改规则名、修复规则均静默执行，助手随应用退出（管道 EOF / QUIT）自动结束，新会话再弹一次；`LanAccessStatus.elevated_session_active` 供 UI 显示「本次运行有效」授权状态、`LanAccessStatus`）；`set_lan_access` / `get_lan_access_status` 命令（开关与防火墙规则同步、端口变更时自动同步规则，`set_config` 不可绕过开关）；代理默认仅监听 `127.0.0.1`，仅在局域网访问开启时切换到 `0.0.0.0`（同时以 `lan_access_enabled` 拒绝非环回来源作为纵深防御）；Dashboard 顶部与设置页新增安全警告横幅、首次开启二次确认弹窗（无 API Key 保护说明）、Hero「开启局域网 / 局域网已开启」按钮、设置页局域网区块（状态 / IP / 规则校验 / 修复 / 局域网 Base URL 与 Agent 配置发现）；开启后 Dashboard 代理卡同时展示局域网 Base URL；WebUI 跳转（`open_llama_webui` → `http://127.0.0.1:8080`）与日志目录打开可用；预留 [`docs/modules/security/README.md`](docs/modules/security/README.md) API Key 中间件设计
- [x] **M6 智能配置 API 收尾**：`/api/agent/config` 完整字段（`schema_version` / `proxy` / `active_model` / `models` / `switch_behavior`）并通过纯函数单测锁定契约；配置发现与 Cline / Continue / Cursor / OpenWebUI / Cherry Studio 接入说明及示例 prompt 见 [`docs/modules/agent/README.md`](docs/modules/agent/README.md)；Dashboard 代理卡新增「Agent 引导 Prompt」一键复制按钮
- [x] **M7 新手友好适配**：首次打开后台静默检测 `llama-server.exe` 与 GGUF（缺失时自动查找并回填 llama-server、有界快速搜索并自动登记 GGUF）；仍缺失则检测结束弹出新手引导弹窗——引导下载 llama-server（官方发布页 / 自动查找 / 手选 exe 校验）并按本机显存与内存推荐示例 GGUF（Qwen2.5 Q4_K_M，HF 下载页 / 选择 GGUF 文件 / 选择模型目录扫描）；设置页 llama-server 与扫描根目录区块提供同样的引导兜底；Dashboard 标题栏新增「运行环境」速配面板（快速改代理端口与 llama-server 路径）；Sidebar 底部改为设置按钮 + 日/夜主题切换（`localStorage` 持久化，`html.dark` 深色覆盖）；全部下载链接仅在用户点击时于默认浏览器打开，应用后台不联网
- [x] **健康与清理**：启动不发起任何外网请求、默认不监听局域网（WebView2 关闭后台联网 / 组件更新；本机网卡枚举不引用外部地址）；退出时主动停止 llama-server（Job Object `KILL_ON_JOB_CLOSE` 保证异常退出也清理进程树）、释放提权助手并落盘统计

## 验收截图

各里程碑的实际运行截图保存在 `docs/screenshots/<里程碑>/`（当前：`docs/screenshots/m1/`、`docs/screenshots/m1-ui/`、`docs/screenshots/m2/`、`docs/screenshots/m3/`、`docs/screenshots/m4/`、`docs/screenshots/m5/`、`docs/screenshots/m7/`）。
交互与视觉细则见 [`docs/GUI设计原则.md`](docs/GUI设计原则.md)。

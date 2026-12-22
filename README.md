<p align="center">
  <img src="docs/assets/logo.png" alt="LlamaValet logo" width="112" height="112" style="border-radius: 24px" />
</p>

<h1 align="center">LlamaValet</h1>

<p align="center"><strong>本地大模型，一键开跑。</strong></p>

<p align="center">
  <a href="README.en.md">English</a> · <strong>简体中文</strong>
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/License-Apache%202.0-111111?style=flat-square&labelColor=000000" /></a>
  <img alt="Platform: Windows 10 / 11 x64" src="https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011%20x64-111111?style=flat-square&labelColor=000000" />
  <img alt="Built with Tauri 2" src="https://img.shields.io/badge/Tauri-2-111111?style=flat-square&labelColor=000000" />
  <a href="https://github.com/doubsumi/LlamaValet/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/doubsumi/LlamaValet?style=flat-square&label=release&labelColor=000000&color=111111" /></a>
</p>

<p align="center">
  <img src="docs/assets/Guide_screenshot_zh.png" alt="LlamaValet 新手引导窗口（中文界面）" width="880" />
</p>

---

LlamaValet 是一款面向 Windows 的本地大模型管理与推理路由工具：自动检测你的硬件，推荐合适的 GGUF 模型，用 [llama.cpp](https://github.com/ggml-org/llama.cpp) 的 `llama-server` 在本机运行，并通过兼容 OpenAI 的本地代理把模型接入任意 AI 客户端与 Agent。

> 干净、绿色、克制、简洁优雅：所有数据留在本机，应用启动不联网，只有你主动点击下载或更新时才会访问网络。

## 特性

- **新手引导**：首次启动自动检测 `llama-server.exe` 与本地 GGUF 模型；根据显存与内存推荐合适模型与下载直链（中文界面走国内镜像，英文界面走 Hugging Face），配置不足时说明瓶颈并给出升级建议；`llama-server` 下载按显卡自动匹配 **CUDA 13 / CUDA 12 / Vulkan / CPU** 版（CUDA 版同时下载主程序与 DLLs 运行库包），候选镜像自动测速选最快并断点续传，下载时显示实时网速进度条；下载后尚未解压时可一键协助解压归档。
- **模型管理**：按目录扫描 `.gguf` 文件，自动合并分片，识别量化方式、架构与 MoE；支持批量扫描与模型参数编辑。
- **自适应上下文**：新模型默认开启自动上下文，启动时依据模型原生上下文、GGUF 元数据估算的 KV 缓存大小与当前可用显存/内存自动选择（优先满足主流 Agent 所需的 32K 以上上下文）；显存不足但内存充足时可自动将 KV 缓存放到系统内存（`--no-kv-offload`），也可在模型编辑或启动弹窗中手动覆盖并预览内存预算。
- **本地推理**：一键启动 / 停止 `llama-server`，实时查看日志与加载进度，失败时给出原因与可一键复制的排错报告。
- **智能路由代理**：一个本地端口暴露 OpenAI 兼容 API；请求中的 `model` 字段可指定任意已登记模型，未运行时自动切换活跃实例；支持流式输出（SSE）与切换排队策略。
- **Agent 接入**：提供 `/api/agent/config` 配置发现接口与可一键复制的 Agent 引导 Prompt，兼容 Cline、Continue、Cursor、OpenWebUI、Cherry Studio 等客户端。
- **实时监控**：Dashboard 展示活跃实例、生成速度、上下文进度、token 统计与 CPU / 内存 / GPU 占用；会话页提供逐请求指标与原始指标数据。
- **局域网访问（可选）**：开启后将代理监听到局域网地址，自动管理 Windows 防火墙规则（需一次 UAC 授权），默认仅监听 `127.0.0.1`。
- **下载管理**：`llama-server` 与推荐 GGUF 都在应用内直接下载（GGUF 完成后自动登记到模型库）；进度面板显示百分比、已下载 / 总大小与实时网速，支持一键复制下载链接、手动暂停 / 继续下载（保留 `.part` 断点续传）。关闭窗口时若仍有下载，会询问是否最小化后台继续，或停止下载并退出（再选择保留或删除未完成文件）。
- **模型切换**：Dashboard 底部模型库卡片点击任意模型会弹窗确认，确认后直接停止当前实例并切换到该模型。
- **个性化**：中英文界面（首次启动跟随系统语言）、明暗主题、自定义背景图与透明度调节。
- **日志与存储管理**：可删除历史日志、在设置中查看应用占用的全部目录与体积。
- **卸载可还原**：卸载时会询问是否一并清理用户数据；选择「是」会一并清理 `%APPDATA%\llama-valet`、WebView2 用户数据与防火墙规则，选择「否」则保留用户数据。

## 系统要求

- Windows 10 / 11 x64
- [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)（Windows 11 通常已自带）
- 内存建议 **8GB 及以上**；如需 GPU 加速，建议 NVIDIA 显卡（4GB 显存起步，更多显存可运行更大模型）
- 运行模型需要相应的磁盘空间（模型约 1–20GB 不等）

> 内存不足的设备在引导窗口中会明确提示瓶颈原因和升级建议；可在卸载时选择一并清理用户数据，恢复本应用对设备所做的全部修改。

## 下载与安装

前往 [Releases](https://github.com/doubsumi/LlamaValet/releases) 下载最新版本（当前 v0.1.2）：

| 版本 | 文件 | 说明 |
| --- | --- | --- |
| 安装版 | `LlamaValet_0.1.2_x64-setup.exe` | 按向导安装，生成开始菜单 / 桌面快捷方式，可在系统设置中卸载 |
| 绿色解压版 | `LlamaValet_0.1.2_x64-portable.zip` | 解压到任意目录，双击 `LlamaValet.exe` 即可运行（请保持 `WebView2Loader.dll` 与 exe 同目录） |

应用数据保存在 `%APPDATA%\llama-valet\`，与安装方式无关。

## 快速开始

1. **准备推理引擎**：首次启动会打开新手引导。点击「下载 llama-server」会按当前系统、界面语言与显卡自动匹配版本并直接下载到系统下载目录（CUDA 版同时下载主程序与 DLLs 两个压缩包）；解压到同一目录后点击「自动查找」，若下载完成但尚未解压，引导会弹出小窗询问是否协助解压归档。
2. **准备模型**：按你的硬件推荐一个 GGUF 模型，点击「下载推荐 GGUF」会在应用内直接下载并自动登记；也可以在进度面板暂停 / 继续、复制下载链接。已下载的文件可点「选择 GGUF 文件…」，或放进任意目录后点「选择模型目录…」手动扫描登记。
3. **开始使用**：回到 Dashboard 启动模型。代理就绪后，可一键复制「Agent 引导 Prompt」发给 Cline / Cursor / Continue 等客户端，接线细节都写在 Prompt 里。

本地代理默认地址：`http://127.0.0.1:18080/v1`（可在设置中修改）。

## 数据与隐私

应用运行所需的数据全部保存在本机 `%APPDATA%\llama-valet\`：

| 文件 / 目录 | 内容 |
| --- | --- |
| `config.json` | 用户设置（llama-server 路径、扫描根目录、代理端口等） |
| `models.json` | 已登记模型（分片文件、量化、默认参数等） |
| `stats.json` | 全局与按模型累计的 token / 请求统计 |
| `model-recommendation.json` | 用户主动更新后缓存的模型推荐配置（缺省使用内置配置） |
| `logs\` | 每次启动 `llama-server` 的日志文件 |

- 应用**启动与检测过程不发起任何网络请求**，也不会在后台静默联网。
- 模型推荐配置、模型下载页与 llama-server 下载链接均已集中整理在 [`config/model-recommendation.json`](config/model-recommendation.json)，应用代码内不散落外链。
- 下载模型 / llama-server、打开模型页面、更新推荐配置，都只会在你**明确点击**对应按钮时通过系统默认浏览器或显式命令访问网络。
- 在「应用设置 → 语言」切换界面语言，在「应用设置 → 存储位置与卸载清理」查看应用会创建或占用的所有目录。

## 参与贡献：更新模型推荐配置

模型目录、显存 / 内存分档表、降档链以及各平台的下载直链，统一维护在 [`config/model-recommendation.json`](config/model-recommendation.json) 中。**应用不必发版**：用户点击「设置 → 模型推荐配置 → 从 GitHub 更新」即可获取 `main` 分支上的最新映射表，校验通过后写入本地缓存并立即生效。

如果你想参与更新适配模型表：

1. **编辑配置**：Fork 本仓库，修改 `config/model-recommendation.json`：
   - `catalog`：新增或调整模型（`key` 唯一、`display_name`、`architecture`、参数量、`quant`、`approx_size_gb`、`default_context`、`download_page`、中文直链 `download_url_zh`、英文直链 `download_url_en`、`file_name_hint`）。
   - `gpu_route` / `cpu_route`：按显存 / 内存总量划分档位（`min_gb`、`max_gb`、`default_model`、`optional_models`、可选模型的 `optional_requires_ram_gb`、`low_cpu_default_model` 等）；档位需升序且首尾相接，`min_total_gb` 与首档下界一致。
   - `downgrade_chain`：主降档链（高 → 低），只能引用 `catalog` 中存在的 `key`。
   - `llama_server`：`llama-server` 的发布号、发布页与 Windows / macOS / Linux 的中英文直链及文件名提示。
2. **本地校验**：配置会在加载和更新时自动校验（必填字段、引用关系、档位连续性、双语直链等）。提交前请运行：
   ```bash
   cd src-tauri
   cargo test
   ```
   推荐矩阵与配置校验单测都会执行。
3. **提交 PR**：说明改动原因（新增模型、更新下载直链、调整档位或门槛等），附上实测设备与运行效果（如速度）。

合并到 `main` 后，所有已安装用户即可通过应用内「从 GitHub 更新」立即获得新模型表。

### 开发环境

- Node.js ≥ 22 + pnpm
- Rust stable（Windows 可使用 `x86_64-pc-windows-gnu` 工具链）与 WebView2 Runtime

```powershell
pnpm install          # 安装前端依赖
pnpm tauri dev        # 开发模式运行桌面应用
pnpm build            # 前端类型检查与构建
cd src-tauri; cargo test   # Rust 单元测试
pnpm tauri build      # 构建安装包
pnpm icons            # 由 docs/assets/icon.png 重新生成应用图标
```

## 许可证

本项目基于 [Apache License 2.0](LICENSE) 开源。你可以自由使用、修改与分发，需保留版权与许可声明。

---

作者：[南黎之风](https://notos.space) · 欢迎通过 Issue 反馈问题与建议

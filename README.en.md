<p align="center">
  <img src="docs/assets/logo.png" alt="LlamaValet logo" width="112" height="112" style="border-radius: 24px" />
</p>

<h1 align="center">LlamaValet</h1>

<p align="center"><strong>Local LLMs, up and running in one click.</strong></p>

<p align="center">
  <strong>English</strong> · <a href="README.md">简体中文</a>
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/License-Apache%202.0-111111?style=flat-square&labelColor=000000" /></a>
  <img alt="Platform: Windows 10 / 11 x64" src="https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011%20x64-111111?style=flat-square&labelColor=000000" />
  <img alt="Built with Tauri 2" src="https://img.shields.io/badge/Tauri-2-111111?style=flat-square&labelColor=000000" />
  <a href="https://github.com/doubsumi/LlamaValet/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/doubsumi/LlamaValet?style=flat-square&label=release&labelColor=000000&color=111111" /></a>
</p>

<p align="center">
  <img src="docs/assets/Guide_screenshot_en.png" alt="LlamaValet onboarding window (English UI)" width="880" />
</p>

---

LlamaValet is a Windows desktop tool for managing local LLMs and routing inference: it detects your hardware, recommends a suitable GGUF model, runs it locally with `llama-server` from [llama.cpp](https://github.com/ggml-org/llama.cpp), and exposes it to any AI client or agent through an OpenAI-compatible local proxy.

> Clean, green, restrained and elegant: all data stays on your machine. The app makes no network requests at startup — network access happens only when you explicitly click download or update.

## Features

- **Onboarding**: on first launch it silently detects `llama-server.exe` and local GGUF models, recommends a model and download link for your VRAM / RAM (China mirrors for the Chinese UI, Hugging Face for the English UI), and explains the bottleneck with upgrade advice when hardware falls short. The `llama-server` download is matched to your GPU (**CUDA 13 / CUDA 12 / Vulkan / CPU**; CUDA downloads fetch both the main archive and the runtime DLLs archive); candidate mirrors are speed-probed (fastest working source wins, with resume and failover), a live progress bar shows the network speed, and archives that were downloaded but not extracted can be extracted for you in one click.
- **Model management**: scans `.gguf` files by directory, merges shards automatically, detects quantization, architecture and MoE; supports batch scans and editing model parameters.
- **Adaptive context**: new models enable automatic context by default; at launch the context is chosen from the model's native window, a GGUF-derived KV-cache estimate and current free VRAM / RAM (preferring 32K+ for mainstream agents). When VRAM is tight but system RAM has room, the KV cache can be placed in RAM automatically (`--no-kv-offload`); both model editing and launch dialogs let you override it manually with a memory-budget preview.
- **Local inference**: start / stop `llama-server` in one click, watch live logs and loading progress, and get a copyable troubleshooting report when a start fails.
- **Smart routing proxy**: one local port exposing an OpenAI-compatible API. The `model` field in a request can target any registered model, and the active instance switches automatically; supports streaming (SSE) and switch queueing policies.
- **Agent integration**: `/api/agent/config` discovery endpoint plus a one-click copyable agent setup prompt, compatible with Cline, Continue, Cursor, OpenWebUI, Cherry Studio and more.
- **Live monitoring**: the Dashboard shows the active instance, generation speed, context progress, token counters and CPU / memory / GPU usage; the Sessions page provides per-request metrics and raw metric data.
- **LAN access (optional)**: expose the proxy on your LAN and manage the Windows Firewall rule automatically (one UAC prompt); binds `127.0.0.1` only by default.
- **Download manager**: both `llama-server` and recommended GGUF models download in-app (GGUF is registered in the model library automatically when finished). The progress panel shows percentage, downloaded / total size and live network speed, with one-click copy of the download link and manual pause / resume (resumes from the `.part` file). Closing the window while downloads are running asks whether to minimize and keep downloading in the background, or stop downloads and exit (then keep or delete the incomplete files).
- **Model switching**: clicking a model card in the Dashboard model library opens a confirmation dialog; confirming stops the current instance and switches directly to that model.
- **Personalization**: Chinese / English UI (follows the system language on first launch), light / dark themes, custom background image with opacity control.
- **Log & storage management**: delete old logs, and review every directory and size the app occupies in Settings.
- **Clean uninstall**: choose whether to keep or delete user data on uninstall; deleting also removes `%APPDATA%\llama-valet`, the WebView2 user data and firewall rules.

## System requirements

- Windows 10 / 11 x64
- [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) (usually preinstalled on Windows 11)
- **8GB RAM or more** recommended; for GPU acceleration an NVIDIA GPU is recommended (4GB VRAM to start, more VRAM runs larger models)
- Disk space for models (roughly 1–20GB each)

> On low-memory machines the onboarding window explains the bottleneck and upgrade options; choosing to clean up user data when uninstalling reverts every change this app made to your device.

## Download & install

Get the latest build from [Releases](https://github.com/doubsumi/LlamaValet/releases) (currently v0.1.2):

| Edition | File | Notes |
| --- | --- | --- |
| Installer | `LlamaValet_0.1.2_x64-setup.exe` | Guided install, creates Start Menu / Desktop shortcuts, uninstallable from Windows Settings |
| Portable | `LlamaValet_0.1.2_x64-portable.zip` | Extract anywhere and double-click `LlamaValet.exe` (keep `WebView2Loader.dll` next to the exe) |

Application data lives in `%APPDATA%\llama-valet\`, regardless of how you installed the app.

## Quick start

1. **Get the inference engine**: the onboarding window opens on first launch. Click "Download llama-server" to download the build matching your OS, UI language and GPU directly into your Downloads folder (CUDA builds fetch two archives: the main archive and the DLLs archive); extract them into the same folder and click "Auto-find". If the archives are downloaded but not yet extracted, onboarding offers assisted extraction.
2. **Get a model**: pick the GGUF model recommended for your hardware and click "Download recommended GGUF" — it downloads in-app and registers automatically; the progress panel lets you pause / resume and copy the download link. You can also click "Choose GGUF file…", or drop a file into any folder and click "Choose model folder…" to scan and register it manually.
3. **Start using it**: go back to the Dashboard and start the model. Once the proxy is ready, copy the "Agent setup prompt" and send it to Cline / Cursor / Continue — the wiring details are all inside the prompt.

The local proxy defaults to `http://127.0.0.1:18080/v1` (editable in Settings).

## Data & privacy

Everything the app needs at runtime stays in `%APPDATA%\llama-valet\` on your machine:

| File / folder | Contents |
| --- | --- |
| `config.json` | User settings (llama-server path, scan roots, proxy port, …) |
| `models.json` | Registered models (shard files, quantization, default parameters, …) |
| `stats.json` | Global and per-model cumulative token / request statistics |
| `model-recommendation.json` | Cached model recommendation table after a user-triggered update (bundled table by default) |
| `logs\` | Log files of each `llama-server` launch |

- **Startup and detection make no network requests**, and nothing runs in the background to reach the internet.
- The model recommendation table, model pages and llama-server download links are all centralized in [`config/model-recommendation.json`](config/model-recommendation.json); no external links are scattered in application code.
- Downloading a model / llama-server, opening a model page or updating the recommendation table only touches the network through your default browser or an explicit command **after you click** the corresponding button.
- Switch the UI language under "App Settings → Language", and review every directory the app creates or uses under "App Settings → Storage & uninstall cleanup".

## Contributing: updating the model recommendation table

The model catalog, VRAM / RAM tiers, downgrade chain and per-platform download links are maintained in [`config/model-recommendation.json`](config/model-recommendation.json). **No app release is needed**: users can click "Settings → Model recommendation config → Update from GitHub" to fetch the latest table from the `main` branch; once validated it is cached locally and takes effect immediately.

To help keep the table up to date:

1. **Edit the config**: fork this repository and modify `config/model-recommendation.json`:
   - `catalog`: add or adjust models (unique `key`, `display_name`, `architecture`, parameter size, `quant`, `approx_size_gb`, `default_context`, `download_page`, Chinese link `download_url_zh`, English link `download_url_en`, `file_name_hint`).
   - `gpu_route` / `cpu_route`: tiers by total VRAM / RAM (`min_gb`, `max_gb`, `default_model`, `optional_models`, each optional model's `optional_requires_ram_gb`, `low_cpu_default_model`, …). Tiers must ascend and stay contiguous, with `min_total_gb` matching the first tier's lower bound.
   - `downgrade_chain`: the main downgrade chain (high → low); may only reference keys that exist in `catalog`.
   - `llama_server`: the `llama-server` release tag, release page and Chinese / English download links plus filename hints for Windows / macOS / Linux.
2. **Validate locally**: the config is validated on load and on update (required fields, references, tier continuity, bilingual links, …). Before submitting, run:
   ```bash
   cd src-tauri
   cargo test
   ```
   This runs both the recommendation matrix and the config validation unit tests.
3. **Open a PR**: explain why (new model, updated download link, adjusted tier or threshold, …) and include your test device and observed results (e.g. speed).

Once merged into `main`, every installed user gets the new table immediately through the in-app "Update from GitHub" button.

### Development

- Node.js ≥ 22 + pnpm
- Rust stable (the `x86_64-pc-windows-gnu` toolchain works on Windows) and WebView2 Runtime

```powershell
pnpm install          # install frontend dependencies
pnpm tauri dev        # run the desktop app in development
pnpm build            # frontend type check and build
cd src-tauri; cargo test   # Rust unit tests
pnpm tauri build      # build the installer
pnpm icons            # regenerate app icons from docs/assets/icon.png
```

## License

This project is open source under the [Apache License 2.0](LICENSE). You may use, modify and distribute it, keeping the copyright and license notices.

---

Author: [南黎之风](https://notos.space) · Issues are welcome for bugs and suggestions

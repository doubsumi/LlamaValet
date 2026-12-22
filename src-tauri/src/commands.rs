use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::Ordering;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

use crate::config::Config;
use crate::finder;
use crate::models::{validate_extra_args, ModelEntry};
use crate::process::{self, InstanceInfo, StartFailure, StartParams};
use crate::scanner::{self, ScanProgress, ScanSummary};
use crate::state::AppState;
use crate::stats::{GlobalStats, ModelStats, StatsFile};
use crate::util::{clean_path_string, path_key};

pub type SharedState = Arc<AppState>;

#[cfg(windows)]
fn hide_console(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn hide_console(_cmd: &mut Command) {}

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn get_config(state: State<'_, SharedState>) -> Config {
    state.config().clone()
}

#[tauri::command]
pub async fn set_config(state: State<'_, SharedState>, mut config: Config) -> Result<Config, String> {
    let state = state.inner().clone();
    let current = state.config().clone();
    // LAN access is toggled exclusively through `set_lan_access`, which manages the
    // Windows Firewall rule (UAC) in the same operation.
    config.lan_access_enabled = current.lan_access_enabled;
    let normalized = config.normalized()?;
    let port_changed = current.proxy_port != normalized.proxy_port;
    let rule_changed = current.firewall_rule_name != normalized.firewall_rule_name;
    if normalized.lan_access_enabled && (port_changed || rule_changed) {
        // Keep the inbound firewall rule in sync with the proxy port / rule name
        // (reuses the elevated session helper; at most one UAC per app run).
        let old_rule = if rule_changed {
            Some(current.firewall_rule_name.as_str())
        } else {
            None
        };
        crate::firewall::apply_rule(
            &state,
            &normalized.firewall_rule_name,
            normalized.proxy_port,
            old_rule,
        )
        .await?;
        *state.lan_cache() = None;
    }

    state.persist_config(&normalized)?;
    *state.write_config() = normalized.clone();
    if port_changed {
        crate::proxy::rebind(&state);
    }
    Ok(normalized)
}

/// Enable / disable LAN access (design doc §6.7): creates / removes the Windows Firewall
/// inbound rule (UAC) and persists `lan_access_enabled` in `config.json`.
#[tauri::command]
pub async fn set_lan_access(state: State<'_, SharedState>, enabled: bool) -> Result<Config, String> {
    let state = state.inner().clone();
    crate::firewall::set_lan_access(&state, enabled).await
}

/// LAN access snapshot: config flag, local LAN IP, LAN base URLs and the firewall rule state.
#[tauri::command]
pub async fn get_lan_access_status(
    state: State<'_, SharedState>,
) -> Result<crate::firewall::LanAccessStatus, String> {
    let state = state.inner().clone();
    Ok(crate::firewall::status(&state).await)
}

#[tauri::command]
pub fn get_data_dir(state: State<'_, SharedState>) -> String {
    state.paths.data_dir.to_string_lossy().to_string()
}

/// Total VRAM of NVIDIA GPUs in bytes (`None` when unavailable). Used to explain the MoE default rule in the UI.
#[tauri::command]
pub fn get_vram_total_bytes() -> Option<u64> {
    crate::gpu::vram_total_bytes()
}

/// Routing proxy listener / runtime status for the UI.
#[tauri::command]
pub fn get_proxy_status(state: State<'_, SharedState>) -> crate::proxy::ProxyStatus {
    crate::proxy::status(&state)
}

/// Latest cached CPU / memory / GPU sample (HardwareMonitor refreshes it every 2s).
#[tauri::command]
pub fn get_hardware_stats(state: State<'_, SharedState>) -> crate::hardware::HardwareStats {
    crate::hardware::current(&state)
}

// ---------------------------------------------------------------------------
// Onboarding (M7)
// ---------------------------------------------------------------------------

/// Cached result of the silent startup detection (`None` while it is still running).
#[tauri::command]
pub fn get_onboarding_status(state: State<'_, SharedState>) -> Option<crate::onboarding::OnboardingStatus> {
    state.onboarding_status()
}

/// Run (or re-run) the onboarding detection now and refresh the cached result.
#[tauri::command]
pub async fn detect_onboarding(
    state: State<'_, SharedState>,
) -> Result<crate::onboarding::OnboardingStatus, String> {
    let state = state.inner().clone();
    Ok(crate::onboarding::detect(&state).await)
}

/// Metadata about the current model recommendation mapping table (source / version / URLs).
#[tauri::command]
pub fn get_recommendation_config_info(
    state: State<'_, SharedState>,
) -> crate::recommend::RecommendationConfigInfo {
    state.recommendation_config().info()
}

/// Explicit user action: fetch the latest recommendation mapping table from GitHub / Gitee,
/// validate it, persist it locally and replace the in-memory table. No network happens unless
/// this command is invoked.
#[tauri::command]
pub async fn update_model_recommendation(
    state: State<'_, SharedState>,
    source: Option<String>,
) -> Result<crate::recommend::RecommendationConfigInfo, String> {
    let state = state.inner().clone();
    let library = crate::recommend::update_from_remote(
        source.as_deref(),
        &state.paths.recommendation_config_file(),
    )
    .await?;
    let info = library.info();
    *state.write_recommendation() = library;
    Ok(info)
}

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn list_models(state: State<'_, SharedState>) -> Vec<ModelEntry> {
    let models = state.models().clone();
    let mem = crate::context::MemorySnapshot::current(&state);
    let active = state
        .active()
        .filter(|i| matches!(i.state, crate::process::InstanceState::Running | crate::process::InstanceState::Starting))
        .map(|i| (i.model_id, i.ctx_size));
    crate::context::enrich_for_display(&models, mem, active.as_ref().map(|(id, ctx)| (id.as_str(), *ctx)))
}

/// Parameters for previewing a context plan without changing the model.
#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default)]
pub struct ContextPlanParams {
    pub ctx_size_auto: Option<bool>,
    pub ctx_size: Option<u32>,
    pub n_gpu_layers: Option<i64>,
    pub extra_args: Option<Vec<String>>,
}

#[tauri::command]
pub fn get_context_plan(
    state: State<'_, SharedState>,
    model_id: String,
    params: Option<ContextPlanParams>,
) -> Result<crate::context::ContextPlan, String> {
    let params = params.unwrap_or_default();
    let mut model = state
        .models()
        .iter()
        .find(|m| m.id == model_id || m.name == model_id)
        .cloned()
        .ok_or_else(|| format!("模型不存在：{model_id}"))?;
    let mem = crate::context::MemorySnapshot::current(&state);
    if model.is_moe {
        crate::models::apply_moe_defaults(&mut model, mem.vram_total_bytes);
    }
    if let Some(auto) = params.ctx_size_auto {
        model.ctx_size_auto = Some(auto);
    }
    if let Some(ctx) = params.ctx_size {
        if !(128..=4_194_304).contains(&ctx) {
            return Err("上下文长度需在 128-4194304 之间".into());
        }
        model.ctx_size = ctx;
        if params.ctx_size_auto.is_none() {
            model.ctx_size_auto = Some(false);
        }
    }
    let n_gpu_layers = params.n_gpu_layers.unwrap_or(model.n_gpu_layers);
    if !(-1..=99_999).contains(&n_gpu_layers) {
        return Err("GPU 层数需在 -1-99999 之间".into());
    }
    let extra_args = match &params.extra_args {
        Some(args) => validate_extra_args(args)?,
        None => model.extra_args.clone(),
    };
    Ok(crate::context::plan_for_launch(
        &model,
        n_gpu_layers,
        &extra_args,
        mem,
        None,
    ))
}

/// Scan model directories (`full_disk = true` scans every drive) and merge results into models.json.
/// Progress is streamed through the `scan-progress` event.
#[tauri::command]
pub async fn scan_models(
    app: AppHandle,
    state: State<'_, SharedState>,
    roots: Option<Vec<String>>,
    full_disk: Option<bool>,
) -> Result<ScanSummary, String> {
    let state = state.inner().clone();
    if state.scanning.swap(true, Ordering::SeqCst) {
        return Err("已有扫描任务在进行中，请等待其完成".into());
    }

    let requested: Vec<PathBuf> = if full_disk.unwrap_or(false) {
        scanner::list_drive_roots()
    } else {
        match roots {
            Some(list) if !list.is_empty() => list
                .into_iter()
                .map(|r| r.trim().to_string())
                .filter(|r| !r.is_empty())
                .map(PathBuf::from)
                .collect(),
            _ => state
                .config()
                .model_scan_roots
                .iter()
                .map(PathBuf::from)
                .collect(),
        }
    };

    let mut valid_roots: Vec<PathBuf> = Vec::new();
    let mut missing: Vec<String> = Vec::new();
    for root in requested {
        if root.is_dir() {
            if !valid_roots.iter().any(|r| path_key(r) == path_key(&root)) {
                valid_roots.push(root);
            }
        } else {
            missing.push(root.to_string_lossy().to_string());
        }
    }
    if valid_roots.is_empty() {
        state.scanning.store(false, Ordering::SeqCst);
        return Err(if missing.is_empty() {
            "没有可扫描的目录：请先在设置页添加模型扫描根目录，或使用全盘扫描".into()
        } else {
            format!("扫描目录不存在: {}", missing.join(", "))
        });
    }
    let root_strings: Vec<String> = valid_roots
        .iter()
        .map(|p| p.to_string_lossy().to_string())
        .collect();

    let app_for_task = app.clone();
    let state_for_task = state.clone();
    let roots_for_task = valid_roots.clone();
    let joined = tauri::async_runtime::spawn_blocking(move || {
        let emit = move |progress: ScanProgress| {
            let _ = app_for_task.emit("scan-progress", &progress);
        };
        let outcome = scanner::scan_roots(&roots_for_task, &emit);
        let config = state_for_task.config().clone();
        let mut models = state_for_task.write_models();
        let merge = scanner::merge_scanned(&mut models, outcome.models, &config);
        let total_models = models.len();
        let persist = state_for_task.persist_models(&models);
        (
            outcome.scanned_files,
            outcome.found_ggufs,
            merge.added,
            merge.updated,
            total_models,
            outcome.duration_ms,
            persist,
        )
    })
    .await;

    state.scanning.store(false, Ordering::SeqCst);
    let (scanned_files, found_ggufs, models_added, models_updated, total_models, duration_ms, persist) =
        joined.map_err(|err| format!("扫描任务异常终止: {err}"))?;
    persist?;

    Ok(ScanSummary {
        scanned_files,
        found_ggufs,
        models_added,
        models_updated,
        total_models,
        duration_ms,
        roots: root_strings,
    })
}

/// Result of manually adding a GGUF file: `already_exists` is true when the same primary
/// file is already registered (the UI then highlights the existing row instead of adding).
#[derive(Debug, Clone, Serialize)]
pub struct AddModelResult {
    pub already_exists: bool,
    pub entry: ModelEntry,
}

/// Manually add a single GGUF file (shard siblings are collected automatically).
#[tauri::command]
pub fn add_model_file(state: State<'_, SharedState>, path: String) -> Result<AddModelResult, String> {
    let path = PathBuf::from(path.trim());
    register_model_path(state.inner(), &path)
}

/// Fields editable from the UI (disk-derived fields like `files`/`size_bytes` are never edited here).
#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default)]
pub struct ModelPatch {
    pub name: Option<String>,
    pub display_name: Option<String>,
    pub ctx_size: Option<u32>,
    pub ctx_size_auto: Option<bool>,
    pub n_predict: Option<i64>,
    pub n_gpu_layers: Option<i64>,
    pub extra_args: Option<Vec<String>>,
    pub supports_embeddings: Option<bool>,
    pub supports_tools: Option<bool>,
    pub supports_chat: Option<bool>,
    pub supports_completion: Option<bool>,
    pub recommended: Option<bool>,
}

#[tauri::command]
pub fn update_model(state: State<'_, SharedState>, id: String, patch: ModelPatch) -> Result<ModelEntry, String> {
    let mut models = state.write_models();
    let idx = models
        .iter()
        .position(|m| m.id == id)
        .ok_or_else(|| "模型不存在（可能已被删除）".to_string())?;

    // Validate against a copy first so a failed save never mutates in-memory state.
    let mut candidate = models[idx].clone();

    if let Some(name) = &patch.name {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err("模型名称不能为空".into());
        }
        if trimmed.chars().count() > 120 {
            return Err("模型名称不能超过 120 个字符".into());
        }
        if trimmed.chars().any(|c| c.is_control()) {
            return Err("模型名称不能包含控制字符".into());
        }
        if models
            .iter()
            .enumerate()
            .any(|(i, m)| i != idx && m.name.eq_ignore_ascii_case(trimmed))
        {
            return Err(format!("模型名称「{trimmed}」已存在，请换一个名称"));
        }
        candidate.name = trimmed.to_string();
    }
    if let Some(display) = &patch.display_name {
        let trimmed = display.trim();
        candidate.display_name = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
    }
    if let Some(auto) = patch.ctx_size_auto {
        candidate.ctx_size_auto = Some(auto);
    }
    if let Some(ctx) = patch.ctx_size {
        if !(128..=4_194_304).contains(&ctx) {
            return Err("上下文长度需在 128-4194304 之间".into());
        }
        candidate.ctx_size = ctx;
        if patch.ctx_size_auto.is_none() {
            candidate.ctx_size_auto = Some(false);
        }
    }
    if let Some(n_predict) = patch.n_predict {
        if n_predict < -1 {
            return Err("n_predict 必须为 -1（不限制）或非负数".into());
        }
        candidate.n_predict = n_predict;
    }
    if let Some(layers) = patch.n_gpu_layers {
        if !(-1..=99_999).contains(&layers) {
            return Err("GPU 层数需在 -1-99999 之间（-1 表示不传 --n-gpu-layers，由 llama.cpp 自动决定）".into());
        }
        candidate.n_gpu_layers = layers;
    }
    if let Some(args) = &patch.extra_args {
        candidate.extra_args = validate_extra_args(args)?;
    }
    if let Some(v) = patch.supports_embeddings {
        candidate.supports_embeddings = v;
    }
    if let Some(v) = patch.supports_tools {
        candidate.supports_tools = v;
    }
    if let Some(v) = patch.supports_chat {
        candidate.supports_chat = v;
    }
    if let Some(v) = patch.supports_completion {
        candidate.supports_completion = v;
    }
    if let Some(v) = patch.recommended {
        candidate.recommended = v;
    }
    // Quantization / parameter count are derived from the model file on disk and must not
    // go stale when the user edits the display/API name.
    candidate.refresh_derived_metadata();
    if candidate.ctx_size_auto_enabled() {
        let mem = crate::context::MemorySnapshot::current(&state);
        candidate.ctx_size = crate::context::plan_for_model(&candidate, mem).ctx_size;
    }

    models[idx] = candidate.clone();
    state.persist_models(&models)?;
    Ok(candidate)
}

#[tauri::command]
pub fn delete_model(state: State<'_, SharedState>, id: String) -> Result<(), String> {
    let mut models = state.write_models();
    let before = models.len();
    models.retain(|m| m.id != id);
    if models.len() == before {
        return Err("模型不存在（可能已被删除）".into());
    }
    state.persist_models(&models)
}

// ---------------------------------------------------------------------------
// llama-server discovery
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn find_llama_server(state: State<'_, SharedState>) -> Result<Vec<String>, String> {
    let roots: Vec<PathBuf> = state.config().model_scan_roots.iter().map(PathBuf::from).collect();
    let found = finder::find_servers(&roots).await;
    Ok(found
        .into_iter()
        .map(|p| p.to_string_lossy().to_string())
        .collect())
}

#[tauri::command]
pub async fn test_llama_server(path: String) -> Result<String, String> {
    finder::run_version(Path::new(path.trim())).await
}

// ---------------------------------------------------------------------------
// llama-server download variants / installed backend / archive helpers
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct LlamaBundleFile {
    pub file_name: String,
    pub path: String,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct LlamaBundleDownload {
    pub variant: String,
    pub dir: String,
    pub files: Vec<LlamaBundleFile>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LlamaExtractResult {
    pub dest_dir: String,
    pub llama_server_path: String,
    pub version_first_line: String,
    pub backend: Option<crate::llama_env::LlamaBackendInfo>,
}

/// Recommended llama.cpp download variant for this machine (cached GPU probes).
#[tauri::command]
pub fn get_llama_variant_plan() -> crate::llama_env::LlamaVariantPlan {
    crate::llama_env::variant_plan()
}

/// Backend (`cuda` | `vulkan` | `cpu`) of a configured llama-server, from sibling DLLs.
#[tauri::command]
pub fn get_llama_server_backend(
    state: State<'_, SharedState>,
    path: Option<String>,
) -> Option<crate::llama_env::LlamaBackendInfo> {
    let configured = state.config().llama_server_path.clone();
    let candidate = path.filter(|p| !p.trim().is_empty()).unwrap_or(configured);
    let trimmed = candidate.trim();
    if trimmed.is_empty() {
        return None;
    }
    crate::llama_env::detect_backend(Path::new(trimmed))
}

/// Result of an in-app GGUF model download (also auto-registered into the model library).
#[derive(Debug, Clone, Serialize)]
pub struct GgufDownloadResult {
    pub file_name: String,
    pub path: String,
    pub bytes: u64,
    pub already_exists: bool,
    pub entry: ModelEntry,
}

fn short_id() -> String {
    uuid::Uuid::new_v4().simple().to_string().chars().take(8).collect()
}

/// Register one downloaded/local GGUF file into the model library (used by add_model_file and
/// after an in-app model download finishes).
fn register_model_path(state: &SharedState, path: &Path) -> Result<AddModelResult, String> {
    let scanned = scanner::import_single_file(path)?;
    let config = state.config().clone();
    let key = path_key(Path::new(&scanned.primary_file));
    let mut models = state.write_models();
    if let Some(existing) = models
        .iter()
        .find(|m| path_key(Path::new(&m.primary_file)) == key)
        .cloned()
    {
        return Ok(AddModelResult { already_exists: true, entry: existing });
    }
    scanner::merge_scanned(&mut models, vec![scanned], &config);
    let entry = models
        .iter()
        .find(|m| path_key(Path::new(&m.primary_file)) == key)
        .cloned()
        .ok_or_else(|| "保存模型失败".to_string())?;
    state.persist_models(&models)?;
    Ok(AddModelResult { already_exists: false, entry })
}

/// Explicit user action: download the llama-server bundle for the chosen variant directly into
/// the user's Downloads folder (tracked as download jobs; progress via `download-job-updated`).
#[tauri::command]
pub async fn download_llama_bundle(
    app: AppHandle,
    state: State<'_, SharedState>,
    variant: String,
    lang: String,
) -> Result<LlamaBundleDownload, String> {
    struct BundleJob {
        role: &'static str,
        file_name: String,
        urls: Vec<String>,
    }
    let (variant_label, jobs): (String, Vec<BundleJob>) = {
        let library = state.recommendation_config();
        let windows = &library.config.llama_server.downloads.windows;
        let variants = windows.variants.as_ref().ok_or_else(|| {
            "当前推荐配置缺少 llama-server 分后端下载信息，请先更新推荐配置".to_string()
        })?;
        let variant_cfg = variants
            .get(&variant)
            .ok_or_else(|| format!("未知的 llama-server 下载变体：{variant}"))?;
        let main_urls = crate::recommend::download_candidates(&variant_cfg.main, &lang);
        if main_urls.is_empty() {
            return Err("llama-server 主程序缺少下载直链".to_string());
        }
        let mut jobs = vec![BundleJob {
            role: "main",
            file_name: variant_cfg.main.file_name_hint.clone(),
            urls: main_urls,
        }];
        if let Some(dlls) = &variant_cfg.dlls {
            let dlls_urls = crate::recommend::download_candidates(dlls, &lang);
            if dlls_urls.is_empty() {
                return Err("llama-server DLLs 运行库缺少下载直链".to_string());
            }
            jobs.push(BundleJob {
                role: "dlls",
                file_name: dlls.file_name_hint.clone(),
                urls: dlls_urls,
            });
        }
        (variant_cfg.label.clone(), jobs)
    };
    let dir = crate::llama_env::downloads_dir()?;
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|err| format!("无法创建下载目录 {}：{err}", dir.display()))?;
    let group_id = format!("llama-{}-{}", variant, short_id());
    let title = format!("llama-server · {variant_label}");
    let mut spawned = Vec::new();
    for (index, job) in jobs.iter().enumerate() {
        let safe = crate::llama_env::safe_archive_name(&job.file_name)?;
        let path = dir.join(&safe);
        let spec = crate::download_jobs::JobSpec {
            group_id: group_id.clone(),
            kind: "llama",
            target: variant.clone(),
            title: title.clone(),
            role: job.role,
            index,
            file_name: safe.clone(),
            dest_path: path.clone(),
            urls: job.urls.clone(),
        };
        let spawned_job = crate::download_jobs::spawn_job(
            app.clone(),
            spec,
            crate::llama_env::DownloadKind::Zip,
            safe,
        );
        spawned.push((spawned_job, path));
    }
    let mut downloaded = Vec::new();
    let mut errors = Vec::new();
    for (spawned_job, path) in spawned {
        match spawned_job.join.await {
            Ok(Ok((bytes, _source))) => {
                let file_name = path
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_default();
                downloaded.push(LlamaBundleFile {
                    file_name,
                    path: path.to_string_lossy().to_string(),
                    bytes,
                });
            }
            Ok(Err(err)) => errors.push(err),
            Err(err) => errors.push(format!("下载任务失败：{err}")),
        }
    }
    if !errors.is_empty() {
        return Err(errors.join("；"));
    }
    Ok(LlamaBundleDownload {
        variant,
        dir: dir.to_string_lossy().to_string(),
        files: downloaded,
    })
}

/// Explicit user action: download the catalog model's GGUF from the recommended direct link
/// (language-matched primary + the other language as fallback) into Downloads, then register it
/// in the model library automatically. Tracked as a `gguf` download job.
#[tauri::command]
pub async fn download_gguf_model(
    app: AppHandle,
    state: State<'_, SharedState>,
    model_key: String,
    lang: String,
) -> Result<GgufDownloadResult, String> {
    let state = state.inner().clone();
    let key = model_key.trim().to_string();
    let (display_name, file_name_hint, primary, alternate) = {
        let library = state.recommendation_config();
        let model = library
            .config
            .catalog
            .iter()
            .find(|m| m.key == key || m.display_name == key)
            .ok_or_else(|| format!("推荐模型目录中找不到：{key}"))?;
        let en = lang.eq_ignore_ascii_case("en");
        let primary = if en { &model.download_url_en } else { &model.download_url_zh };
        let alternate = if en { &model.download_url_zh } else { &model.download_url_en };
        (
            model.display_name.clone(),
            model.file_name_hint.clone(),
            primary.trim().to_string(),
            alternate.trim().to_string(),
        )
    };
    if primary.is_empty() {
        return Err(format!("模型 {display_name} 缺少下载直链"));
    }
    let mut urls = vec![primary.clone()];
    if !alternate.is_empty() && alternate != primary {
        urls.push(alternate);
    }
    let base_file_name = crate::llama_env::safe_download_name(&file_name_hint, &[".gguf"])?;
    let dir = crate::llama_env::downloads_dir()?;
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|err| format!("无法创建下载目录 {}：{err}", dir.display()))?;
    // A same-named file may belong to another model or an older version: pick a fresh name
    // instead of letting the downloader accept/overwrite it and registering the wrong model.
    let (file_name, dest) = crate::llama_env::unique_download_path(&dir, &base_file_name);
    let spec = crate::download_jobs::JobSpec {
        group_id: format!("gguf-{}-{}", key, short_id()),
        kind: "gguf",
        target: key.clone(),
        title: display_name.clone(),
        role: "model",
        index: 0,
        file_name: file_name.clone(),
        dest_path: dest.clone(),
        urls,
    };
    let spawned = crate::download_jobs::spawn_job(
        app,
        spec,
        crate::llama_env::DownloadKind::Gguf,
        file_name.clone(),
    );
    let (bytes, _source) = match spawned.join.await {
        Ok(Ok(result)) => result,
        Ok(Err(err)) => return Err(err),
        Err(err) => return Err(format!("下载任务失败：{err}")),
    };
    let add = register_model_path(&state, &dest)?;
    Ok(GgufDownloadResult {
        file_name,
        path: clean_path_string(&dest.to_string_lossy()),
        bytes,
        already_exists: add.already_exists,
        entry: add.entry,
    })
}

/// Download jobs created in this session with their latest progress snapshot.
#[tauri::command]
pub fn list_download_jobs() -> Vec<crate::download_jobs::DownloadJobSnapshot> {
    crate::download_jobs::list_jobs()
}

/// Pause or resume the given active download jobs (keeps `.part`; resume continues with `-C -`).
#[tauri::command]
pub fn set_download_paused(ids: Vec<String>, paused: bool) -> Result<usize, String> {
    crate::download_jobs::set_paused(&ids, paused)
}

/// Stop every active download (kills our download curl processes). With `delete_partials =
/// true` the incomplete `.part` files are removed, otherwise they are kept for resuming later.
#[tauri::command]
pub async fn stop_all_downloads(delete_partials: bool) -> Result<usize, String> {
    Ok(crate::download_jobs::stop_all(delete_partials).await)
}

/// Exit the app after the close-download flow has stopped downloads / decided about partials.
/// The regular exit cleanup (firewall, llama-server processes, stats flush) still runs.
#[tauri::command]
pub fn exit_app(app: AppHandle) {
    app.exit(0);
}

/// Check which of the recorded archive names already exist in the Downloads folder.
#[tauri::command]
pub fn check_llama_downloads(
    file_names: Vec<String>,
) -> Result<crate::llama_env::LlamaArchiveCheck, String> {
    let dir = crate::llama_env::downloads_dir()?;
    Ok(crate::llama_env::check_archives_in(&dir, &file_names))
}

/// Explicit user action: extract the downloaded archive(s) together into `dest_dir`, validate
/// the extracted llama-server, persist its path to the config and return the new backend.
#[tauri::command]
pub async fn extract_llama_archives(
    state: State<'_, SharedState>,
    file_names: Vec<String>,
    dest_dir: String,
) -> Result<LlamaExtractResult, String> {
    let state = state.inner().clone();
    let trimmed = dest_dir.trim();
    if trimmed.is_empty() {
        return Err("请选择解压目标目录".to_string());
    }
    let dest = PathBuf::from(trimmed);
    let archives_dir = crate::llama_env::downloads_dir()?;
    let names = file_names;
    let dest_clone = dest.clone();
    let exe = tokio::task::spawn_blocking(move || {
        crate::llama_env::extract_archives_in(&archives_dir, &names, &dest_clone)?;
        Ok::<Option<PathBuf>, String>(crate::llama_env::find_llama_server_in(&dest_clone))
    })
    .await
    .map_err(|err| format!("解压任务失败：{err}"))??;
    let exe = exe.ok_or_else(|| {
        "压缩包已解压，但目录中没有找到 llama-server.exe（请确认下载的是 llama.cpp 官方发行包）"
            .to_string()
    })?;
    let version = finder::run_version(&exe)
        .await
        .map_err(|err| format!("找到 llama-server.exe 但无法通过校验：{err}"))?;
    let exe_text = exe.to_string_lossy().to_string();
    let cleaned = clean_path_string(&exe_text);
    let mut cfg = state.config().clone();
    cfg.llama_server_path = cleaned.clone();
    state
        .persist_config(&cfg)
        .map_err(|err| format!("保存 llama-server 路径失败：{err}"))?;
    *state.write_config() = cfg;
    let backend = crate::llama_env::detect_backend(&exe);
    Ok(LlamaExtractResult {
        dest_dir: clean_path_string(&dest.to_string_lossy()),
        llama_server_path: cleaned,
        version_first_line: version.lines().next().unwrap_or("").to_string(),
        backend,
    })
}

// ---------------------------------------------------------------------------
// Stats
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct StatsOverview {
    pub global: GlobalStats,
    pub per_model: std::collections::BTreeMap<String, ModelStats>,
}

#[tauri::command]
pub fn get_stats(state: State<'_, SharedState>) -> StatsOverview {
    let stats = state.stats();
    StatsOverview {
        global: stats.global.clone(),
        per_model: stats.per_model.clone(),
    }
}

#[tauri::command]
pub fn get_stats_global(state: State<'_, SharedState>) -> GlobalStats {
    state.stats().global.clone()
}

#[tauri::command]
pub fn get_stats_model(state: State<'_, SharedState>, name: String) -> ModelStats {
    state.stats().model_stats(&name)
}

/// Reset all accumulated statistics (global + per-model) and persist.
#[tauri::command]
pub fn reset_stats(state: State<'_, SharedState>) -> Result<StatsFile, String> {
    let fresh = StatsFile::default();
    state.persist_stats(&fresh)?;
    *state.write_stats() = fresh.clone();
    state.clear_stats_dirty();
    Ok(fresh)
}

/// Start a model as the single active llama-server instance (stops any running instance first).
#[tauri::command]
pub async fn start_model(
    app: AppHandle,
    state: State<'_, SharedState>,
    model_id: String,
    params: Option<StartParams>,
) -> Result<InstanceInfo, StartFailure> {
    let state = state.inner().clone();
    let model = {
        let models = state.models();
        models
            .iter()
            .find(|m| m.id == model_id)
            .or_else(|| models.iter().find(|m| m.name == model_id))
            .cloned()
    };
    let Some(model) = model else {
        return Err(StartFailure {
            code: "not_found".into(),
            message: format!("模型不存在：{model_id}"),
            log_path: None,
            log_tail: Vec::new(),
        });
    };
    process::start_model(app, state, model, params.unwrap_or_default()).await
}

#[tauri::command]
pub async fn stop_active(app: AppHandle, state: State<'_, SharedState>) -> Result<(), String> {
    let state = state.inner().clone();
    process::stop_active(&app, &state).await
}

#[tauri::command]
pub fn get_active_instance(state: State<'_, SharedState>) -> Option<InstanceInfo> {
    state.active()
}

/// Last `limit` log lines of the tracked instance (from the in-memory 200-line ring buffer).
#[tauri::command]
pub fn get_active_logs(state: State<'_, SharedState>, limit: Option<usize>) -> Vec<String> {
    let take = limit.unwrap_or(crate::state::LOG_RING_CAPACITY).clamp(1, crate::state::LOG_RING_CAPACITY);
    state.log_lines(take)
}

// ---------------------------------------------------------------------------
// Shell helpers
// ---------------------------------------------------------------------------

/// Show a file selected in Windows Explorer, or open a directory in Explorer.
/// The path is normalized to `\` separators (mixed `/` and `\` makes Explorer fall back to Desktop)
/// and passed raw so `/select,"path with spaces"` reaches Explorer intact.
fn explorer_reveal(path: &Path) -> Result<(), String> {
    let cleaned = clean_path_string(&path.to_string_lossy());
    let mut cmd = Command::new("explorer.exe");
    let is_dir = Path::new(&cleaned).is_dir();
    if is_dir {
        cmd.arg(&cleaned);
    } else {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.raw_arg(format!("/select,\"{cleaned}\""));
        }
        #[cfg(not(windows))]
        {
            cmd.arg(&cleaned);
        }
    }
    hide_console(&mut cmd);
    cmd.spawn()
        .map(|_| ())
        .map_err(|err| format!("无法打开资源管理器: {err}"))
}

#[tauri::command]
pub fn open_logs_dir(state: State<'_, SharedState>) -> Result<String, String> {
    let dir = &state.paths.logs_dir;
    std::fs::create_dir_all(dir).map_err(|err| format!("无法创建日志目录: {err}"))?;
    explorer_reveal(dir)?;
    Ok(dir.to_string_lossy().to_string())
}

/// Result of deleting past llama-server log files.
#[derive(Debug, Serialize)]
pub struct DeleteLogsResult {
    pub deleted: usize,
    pub failed: usize,
}

/// Delete all log files in the logs directory (active/locked files are skipped and counted).
#[tauri::command]
pub fn delete_logs(state: State<'_, SharedState>) -> Result<DeleteLogsResult, String> {
    let dir = &state.paths.logs_dir;
    if !dir.exists() {
        return Ok(DeleteLogsResult { deleted: 0, failed: 0 });
    }
    let entries = std::fs::read_dir(dir).map_err(|err| format!("无法读取日志目录: {err}"))?;
    let mut deleted = 0usize;
    let mut failed = 0usize;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        match std::fs::remove_file(&path) {
            Ok(()) => deleted += 1,
            Err(err) => {
                failed += 1;
                log::warn!("删除日志失败 {}: {err}", path.display());
            }
        }
    }
    Ok(DeleteLogsResult { deleted, failed })
}

/// Directories/files created or occupied by the app (shown in App Settings → Storage).
#[derive(Debug, Serialize, Deserialize)]
pub struct StorageLocations {
    pub data_dir: String,
    pub logs_dir: String,
    pub webview_dir: String,
    pub install_dir: String,
    pub exe_path: String,
}

/// List every directory/file location the app writes to or occupies.
#[tauri::command]
pub fn get_storage_locations(
    app: AppHandle,
    state: State<'_, SharedState>,
) -> StorageLocations {
    let data_dir = state.paths.data_dir.to_string_lossy().to_string();
    let logs_dir = state.paths.logs_dir.to_string_lossy().to_string();
    let identifier = app.config().identifier.clone();
    let webview_dir = dirs::data_local_dir()
        .map(|dir| dir.join(&identifier))
        .unwrap_or_default()
        .to_string_lossy()
        .to_string();
    let exe_path_buf = std::env::current_exe().unwrap_or_default();
    let exe_path = exe_path_buf.to_string_lossy().to_string();
    let install_dir = exe_path_buf
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    StorageLocations {
        data_dir,
        logs_dir,
        webview_dir,
        install_dir,
        exe_path,
    }
}

#[tauri::command]
pub fn open_log_file(state: State<'_, SharedState>, path: String) -> Result<(), String> {
    let cleaned = clean_path_string(&path);
    let p = PathBuf::from(&cleaned);
    if p.is_file() {
        explorer_reveal(&p)
    } else {
        // Fall back to the logs directory if the file no longer exists.
        let dir = &state.paths.logs_dir;
        std::fs::create_dir_all(dir).map_err(|err| format!("无法创建日志目录: {err}"))?;
        explorer_reveal(dir)
    }
}

/// Show a file in Windows Explorer (selects it when it exists; opens directories directly).
#[tauri::command]
pub fn reveal_path(path: String) -> Result<(), String> {
    let cleaned = clean_path_string(&path);
    let p = PathBuf::from(&cleaned);
    if p.exists() {
        explorer_reveal(&p)
    } else {
        Err(format!("路径不存在: {cleaned}"))
    }
}

/// Open an http(s) URL in the system default browser.
#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    let url = url.trim();
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("仅支持打开 http/https 链接".into());
    }
    if url.chars().any(|c| c.is_control() || c == '"') {
        return Err("链接包含非法字符".into());
    }
    // `explorer.exe <url>` only focuses an Explorer window (typically Documents) instead of
    // handing the URL to the default browser, so use the Shell URL handler directly.
    // Passing the URL as a single argv entry avoids cmd.exe quoting / `&` pitfalls.
    let mut cmd = Command::new("rundll32.exe");
    cmd.arg("url.dll,FileProtocolHandler");
    cmd.arg(url);
    hide_console(&mut cmd);
    cmd.spawn().map(|_| ()).map_err(|err| format!("无法打开浏览器: {err}"))
}

#[tauri::command]
pub fn open_llama_webui() -> Result<(), String> {
    open_external_url(format!("http://127.0.0.1:{}", crate::config::LLAMA_SERVER_PORT))
}

/// Read a local image file (chosen via the native dialog) and return a data URL so the
/// WebView can display it without any asset-protocol permission or network access.
/// Generic base64 encoder keeps this dependency-free.
#[tauri::command]
pub fn read_image_data_url(path: String) -> Result<String, String> {
    const MAX_BYTES: u64 = 8 * 1024 * 1024;
    const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

    let cleaned = clean_path_string(&path);
    let p = PathBuf::from(&cleaned);
    if !p.is_file() {
        return Err(format!("图片文件不存在: {cleaned}"));
    }
    let meta = std::fs::metadata(&p).map_err(|err| format!("无法读取图片信息: {err}"))?;
    if meta.len() > MAX_BYTES {
        return Err("图片超过 8 MB，请选择尺寸更小的图片".into());
    }
    let bytes = std::fs::read(&p).map_err(|err| format!("无法读取图片: {err}"))?;
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mime = match ext.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "png" => "image/png",
        _ => return Err("不支持的图片格式（支持 PNG / JPG / WEBP / GIF / BMP）".into()),
    };

    let mut out = String::with_capacity(4 + (bytes.len() / 3 + 1) * 4);
    out.push_str("data:");
    out.push_str(mime);
    out.push_str(";base64,");
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = chunk.get(1).copied().unwrap_or(0) as u32;
        let b2 = chunk.get(2).copied().unwrap_or(0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(B64[((triple >> 18) & 63) as usize] as char);
        out.push(B64[((triple >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 { B64[((triple >> 6) & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { B64[(triple & 63) as usize] as char } else { '=' });
    }
    Ok(out)
}

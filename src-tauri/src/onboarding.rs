//! M7 onboarding: first-run silent detection of `llama-server.exe` and GGUF models,
//! hardware-aware sample GGUF recommendation, and guidance data for the UI modal.
//!
//! The detection runs once in the background shortly after app startup (and on demand
//! from the onboarding modal / settings fallback). It never touches the network:
//! download pages are only opened in the user's browser on an explicit button click.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::config::Config;
use crate::recommend::{self, CatalogModel, LlamaReleases, Recommendation, RecommendationConfigInfo};
use crate::scanner::{self, MIN_GGUF_SIZE_BYTES};
use crate::state::AppState;
use crate::util::{now_rfc3339_local, path_key};

/// Quick GGUF search bounds: depth (below a root), visited directories and results.
const QUICK_MAX_DEPTH: u8 = 3;
const QUICK_MAX_DIRS: usize = 4000;
const QUICK_MAX_RESULTS: usize = 64;

/// `llama-server.exe` check result.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ServerCheck {
    /// Configured path after detection (may have been auto-filled).
    pub configured_path: String,
    pub ok: bool,
    /// True when detection found a valid llama-server and filled `config.llama_server_path`.
    pub auto_configured: bool,
    /// Verified llama-server candidates found by the auto-finder (empty when already configured).
    pub found_paths: Vec<String>,
    /// Installed backend detected from the sibling DLLs (`cuda` | `vulkan` | `cpu`).
    #[serde(default)]
    pub backend: Option<String>,
    /// A CUDA build was detected but the CUDA runtime DLLs (cudart/cublas) are missing.
    #[serde(default)]
    pub cuda_dlls_missing: bool,
}

/// GGUF model check result.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ModelCheck {
    /// Registered models after detection (including auto-registered ones).
    pub registered: usize,
    /// GGUF files found by the quick fallback search (0 when models were already registered).
    pub found_files: usize,
    /// Up to 3 distinct directories containing detected GGUF files.
    pub found_dirs: Vec<String>,
    /// Models registered automatically from the quick search.
    pub auto_registered: usize,
}

/// Hardware summary used to explain the recommendation (reuses the Dashboard HardwareStats sample).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct HardwareInfo {
    pub ram_total_bytes: u64,
    pub ram_available_bytes: u64,
    pub vram_total_bytes: Option<u64>,
    pub vram_free_bytes: Option<u64>,
    pub gpu_name: Option<String>,
    pub has_dedicated_gpu: bool,
    pub cpu_tier: String,
    /// Driver CUDA version reported by nvidia-smi (e.g. `13.5`); `None` without an NVIDIA GPU.
    #[serde(default)]
    pub cuda_version: Option<String>,
}

/// Full onboarding snapshot persisted in `AppState` and consumed by the frontend.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct OnboardingStatus {
    /// True when llama-server or GGUF models are still missing (the modal should show).
    pub needs_setup: bool,
    pub llama_server: ServerCheck,
    pub models: ModelCheck,
    pub hardware: HardwareInfo,
    /// Load-time validated recommendation (default + optional model + downgrade chain).
    pub recommendation: Recommendation,
    /// Model catalog from the recommendation mapping table (for display / download links).
    pub model_catalog: Vec<CatalogModel>,
    /// Version / source / update URLs of the loaded mapping table.
    pub recommendation_config: RecommendationConfigInfo,
    /// Per-OS / per-language direct download links for llama-server (from the mapping table).
    pub llama_downloads: LlamaReleases,
    /// Release page fallback (from the mapping table).
    pub llama_cpp_releases_url: String,
    /// Recommended llama.cpp Windows download variant for this machine
    /// (`cuda13` | `cuda12` | `vulkan` | `cpu`).
    #[serde(default)]
    pub llama_variant: String,
    pub checked_at: String,
}

fn has_gguf_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("gguf"))
}

fn quick_skip_dir(name: &str, full_path: &Path) -> bool {
    if scanner::should_skip_dir(name, full_path) {
        return true;
    }
    let lower = name.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "appdata" | "application data" | "local settings" | "roaming" | "local" | "temp" | "tmp"
    )
}

/// Common places a beginner is likely to put a downloaded GGUF, plus the OpenAI-style
/// user folders. Missing directories are ignored.
pub fn common_gguf_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(profile) = std::env::var_os("USERPROFILE") {
        let profile = PathBuf::from(profile);
        for sub in ["Downloads", "Documents", "Desktop"] {
            let dir = profile.join(sub);
            if dir.is_dir() {
                roots.push(dir);
            }
        }
    }
    roots
}

/// Bounded quick GGUF search (no full-disk scan): walks `roots` up to 3 directory levels,
/// prunes system/dev directories, and stops after `max_dirs` visited directories or
/// `QUICK_MAX_RESULTS` files. Returns `(path, size_bytes)` pairs.
pub fn quick_find_gguf(roots: &[PathBuf], max_dirs: usize) -> Vec<(PathBuf, u64)> {
    struct State {
        out: Vec<(PathBuf, u64)>,
        seen: HashSet<String>,
        visited_dirs: usize,
        max_dirs: usize,
    }

    fn walk(dir: &Path, level: u8, state: &mut State) {
        if state.visited_dirs >= state.max_dirs || state.out.len() >= QUICK_MAX_RESULTS {
            return;
        }
        state.visited_dirs += 1;
        let entries = match fs::read_dir(dir) {
            Ok(entries) => entries,
            Err(_) => return,
        };
        let mut subdirs: Vec<PathBuf> = Vec::new();
        for entry in entries.flatten() {
            if state.out.len() >= QUICK_MAX_RESULTS {
                break;
            }
            let path = entry.path();
            let file_type = match entry.file_type() {
                Ok(t) => t,
                Err(_) => continue,
            };
            if file_type.is_file() {
                if has_gguf_extension(&path) {
                    let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
                    if size >= MIN_GGUF_SIZE_BYTES && state.seen.insert(path_key(&path)) {
                        state.out.push((path, size));
                    }
                }
            } else if file_type.is_dir() && !file_type.is_symlink() && level < QUICK_MAX_DEPTH {
                let name = entry.file_name();
                let name = name.to_string_lossy();
                if !quick_skip_dir(&name, &path) {
                    subdirs.push(path);
                }
            }
        }
        subdirs.sort();
        for sub in subdirs {
            if state.visited_dirs >= state.max_dirs || state.out.len() >= QUICK_MAX_RESULTS {
                break;
            }
            walk(&sub, level + 1, state);
        }
    }

    let mut state = State {
        out: Vec::new(),
        seen: HashSet::new(),
        visited_dirs: 0,
        max_dirs,
    };
    let mut seen_roots: HashSet<String> = HashSet::new();
    for root in roots {
        if state.visited_dirs >= state.max_dirs || state.out.len() >= QUICK_MAX_RESULTS {
            break;
        }
        if root.is_file() {
            if has_gguf_extension(root) {
                let size = fs::metadata(root).map(|m| m.len()).unwrap_or(0);
                if size >= MIN_GGUF_SIZE_BYTES && state.seen.insert(path_key(root)) {
                    state.out.push((root.clone(), size));
                }
            }
            continue;
        }
        if !root.is_dir() {
            continue;
        }
        if !seen_roots.insert(path_key(root)) {
            continue;
        }
        walk(root, 0, &mut state);
    }
    state.out
}

fn gguf_search_roots(config: &Config) -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = config
        .model_scan_roots
        .iter()
        .map(|r| PathBuf::from(r.trim()))
        .filter(|p| !p.as_os_str().is_empty())
        .collect();
    roots.extend(common_gguf_roots());
    // Prefer non-system drives first so the directory budget isn't spent on C:\ before
    // reaching data drives (D:\, E:\ …), where local models usually live.
    let mut drives = scanner::list_drive_roots();
    drives.sort_by_key(|p| {
        let is_c = p.to_string_lossy().to_ascii_uppercase().starts_with("C:");
        u8::from(is_c)
    });
    roots.extend(drives);
    roots
}

fn server_search_roots(config: &Config) -> Vec<PathBuf> {
    config
        .model_scan_roots
        .iter()
        .map(|r| PathBuf::from(r.trim()))
        .filter(|p| !p.as_os_str().is_empty())
        .collect()
}

/// Pure decision helper (unit-tested): the startup silent detection only runs for a truly
/// fresh environment — no configured llama-server AND an empty model library. Once either
/// exists we skip the bounded disk scan on every launch. Manual re-detection (settings page
/// / onboarding modal) always runs regardless of this gate.
pub fn startup_detection_needed(server_ready: bool, models_ready: bool) -> bool {
    !server_ready && !models_ready
}

/// Whether the automatic startup detection should run, evaluated against live app state.
pub fn should_run_startup_detection(state: &AppState) -> bool {
    let config = state.config();
    let path = config.llama_server_path.trim();
    let server_ready = !path.is_empty() && Path::new(path).is_file();
    let models_ready = !state.models().is_empty();
    startup_detection_needed(server_ready, models_ready)
}

/// Run the full onboarding detection, cache the result in `AppState`, and return it.
/// Serialized through `AppState::onboarding_lock` so concurrent triggers (startup + modal
/// "重新检测") don't duplicate work or race on config/models writes.
pub async fn detect(state: &Arc<AppState>) -> OnboardingStatus {
    let _guard = state.onboarding_lock().lock().await;
    let status = detect_inner(state).await;
    state.set_onboarding_status(Some(status.clone()));
    status
}

async fn detect_inner(state: &Arc<AppState>) -> OnboardingStatus {
    // Recommended llama.cpp download variant for this machine (CUDA 13 / CUDA 12 / Vulkan / CPU).
    let plan = tokio::task::spawn_blocking(crate::llama_env::variant_plan)
        .await
        .unwrap_or_else(|_| crate::llama_env::LlamaVariantPlan {
            variant: "cpu".to_string(),
            has_nvidia: false,
            cuda_version: None,
            other_gpu_name: None,
        });

    // ---- 1. llama-server -------------------------------------------------
    let config_snapshot = state.config().clone();
    let mut configured_path = config_snapshot.llama_server_path.trim().to_string();
    let mut server_ok = !configured_path.is_empty() && Path::new(&configured_path).is_file();
    let mut auto_configured = false;
    let mut found_paths: Vec<String> = Vec::new();

    if !server_ok {
        let search_roots = server_search_roots(&config_snapshot);
        let candidates = tokio::task::spawn_blocking(move || crate::finder::collect_candidates(&search_roots))
            .await
            .unwrap_or_default();
        for exe in candidates.into_iter().take(8) {
            if crate::finder::run_version(&exe).await.is_ok() {
                let text = exe.to_string_lossy().to_string();
                if !found_paths.iter().any(|p| path_key(Path::new(p)) == path_key(&exe)) {
                    found_paths.push(text);
                }
            }
        }
        if let Some(first) = found_paths.first() {
            // Auto-fill an empty / stale llama-server path so the app is ready to use.
            let mut cfg = state.config().clone();
            cfg.llama_server_path = crate::util::clean_path_string(first);
            if state.persist_config(&cfg).is_ok() {
                *state.write_config() = cfg;
                configured_path = crate::util::clean_path_string(first);
                server_ok = true;
                auto_configured = true;
                log::info!("onboarding: 自动配置 llama-server -> {configured_path}");
            }
        }
    }

    // Backend of the configured llama-server (from sibling DLLs; no process is spawned).
    let backend_info = if server_ok {
        crate::llama_env::detect_backend(Path::new(&configured_path))
    } else {
        None
    };

    // ---- 2. GGUF models --------------------------------------------------
    let mut registered = state.models().len();
    let mut found_files = 0usize;
    let mut found_dirs: Vec<String> = Vec::new();
    let mut auto_registered = 0usize;

    if registered == 0 {
        let mut roots = gguf_search_roots(&config_snapshot);
        roots.truncate(12);
        let files = tokio::task::spawn_blocking(move || quick_find_gguf(&roots, QUICK_MAX_DIRS))
            .await
            .unwrap_or_default();
        found_files = files.len();
        let mut dirs: Vec<String> = Vec::new();
        for (path, _) in &files {
            if let Some(parent) = path.parent() {
                let text = parent.to_string_lossy().to_string();
                if !dirs.iter().any(|d| d.eq_ignore_ascii_case(&text)) {
                    dirs.push(text);
                }
            }
        }
        dirs.truncate(3);
        found_dirs = dirs;

        if !files.is_empty() {
            let scanned = scanner::group_files(&files);
            let cfg = state.config().clone();
            let mut models = state.write_models();
            let merge = scanner::merge_scanned(&mut models, scanned, &cfg);
            registered = models.len();
            if merge.added > 0 {
                if let Err(err) = state.persist_models(&models) {
                    log::warn!("onboarding: 自动登记模型保存失败: {err}");
                } else {
                    auto_registered = merge.added;
                    log::info!("onboarding: 自动登记 {auto_registered} 个 GGUF 模型");
                }
            }
        }
    }

    // ---- 3. Hardware + recommendation -----------------------------------
    // Reuse the Dashboard HardwareMonitor sample (populate it once if the first 2-second
    // tick has not landed yet) so RAM / VRAM / GPU name stay consistent with the hardware card.
    let mut hw = crate::hardware::current(state);
    if hw.sampled_at.is_none() {
        hw = crate::hardware::sample_once(state, &mut None).await;
    }
    let hw_info = recommend::hw_info_from_stats(&hw);
    let ram_total = if hw.memory_total_bytes > 0 {
        hw.memory_total_bytes
    } else {
        crate::hardware::total_ram_bytes()
    };
    let ram_available = if hw.memory_total_bytes > 0 {
        hw.memory_total_bytes.saturating_sub(hw.memory_used_bytes)
    } else {
        (ram_total as f64 * 0.7) as u64
    };
    let vram_total = hw.gpu_memory_total_bytes.or_else(crate::gpu::vram_total_bytes);
    let vram_free = vram_total.map(|total| {
        total.saturating_sub(hw.gpu_memory_used_bytes.unwrap_or(0).min(total))
    });
    let hardware = HardwareInfo {
        ram_total_bytes: ram_total,
        ram_available_bytes: ram_available,
        vram_total_bytes: vram_total,
        vram_free_bytes: vram_free,
        gpu_name: hw.gpu_name.clone(),
        has_dedicated_gpu: hw_info.has_dedicated_gpu,
        cpu_tier: hw_info.cpu_tier.clone(),
        cuda_version: plan.cuda_version.clone(),
    };

    let library = state.recommendation_config();
    let initial = recommend::recommend(&hw_info, &library.config);
    let recommendation = recommend::resolve_loadable(&hw_info, &initial, &library.config);
    let model_catalog = library.config.catalog.clone();
    let recommendation_config = library.info();
    let llama_downloads = library.config.llama_server.clone();
    drop(library);

    let needs_setup = !server_ok || registered == 0;
    OnboardingStatus {
        needs_setup,
        llama_server: ServerCheck {
            configured_path,
            ok: server_ok,
            auto_configured,
            found_paths,
            backend: backend_info.as_ref().map(|info| info.backend.clone()),
            cuda_dlls_missing: backend_info.as_ref().is_some_and(|info| info.cuda_dlls_missing),
        },
        models: ModelCheck {
            registered,
            found_files,
            found_dirs,
            auto_registered,
        },
        hardware,
        recommendation,
        model_catalog,
        recommendation_config,
        llama_cpp_releases_url: llama_downloads.releases_page.clone(),
        llama_downloads,
        llama_variant: plan.variant.clone(),
        checked_at: now_rfc3339_local(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_sparse(path: &Path, len: u64) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        let file = fs::File::create(path).unwrap();
        file.set_len(len).unwrap();
    }

    #[test]
    fn startup_detection_only_for_fresh_environment() {
        // Only a fully fresh install (no server and no models) triggers the startup scan.
        assert!(startup_detection_needed(false, false));
        assert!(!startup_detection_needed(true, false));
        assert!(!startup_detection_needed(false, true));
        assert!(!startup_detection_needed(true, true));
    }

    #[test]
    fn quick_find_respects_depth_size_and_pruning() {
        let tmp = std::env::temp_dir().join(format!("llamavalet-onboarding-{}", uuid::Uuid::new_v4()));
        let root = tmp.join("root");
        // Too small → ignored.
        write_sparse(&root.join("tiny.gguf"), 1024);
        // Valid at depth 2.
        write_sparse(&root.join("models").join("Qwen2.5-7B-Q4_K_M.gguf"), 2 * 1024 * 1024);
        // Under a pruned directory → ignored.
        write_sparse(&root.join("node_modules").join("pkg").join("junk.gguf"), 2 * 1024 * 1024);
        // Too deep (beyond QUICK_MAX_DEPTH) → ignored.
        write_sparse(
            &root.join("a").join("b").join("c").join("d").join("deep.gguf"),
            2 * 1024 * 1024,
        );
        // Non-gguf → ignored.
        write_sparse(&root.join("models").join("readme.txt"), 2 * 1024 * 1024);

        let found = quick_find_gguf(&[root.clone()], 1000);
        let names: Vec<String> = found
            .iter()
            .map(|(p, _)| p.file_name().unwrap().to_string_lossy().to_string())
            .collect();
        assert_eq!(names, vec!["Qwen2.5-7B-Q4_K_M.gguf".to_string()]);

        // Directory budget exhausted before walking anything → nothing found.
        let none = quick_find_gguf(&[root.clone()], 0);
        assert!(none.is_empty());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn quick_find_accepts_direct_file_roots_and_ignores_missing() {
        let tmp = std::env::temp_dir().join(format!("llamavalet-onboarding-{}", uuid::Uuid::new_v4()));
        let file = tmp.join("direct.GGUF");
        write_sparse(&file, 2 * 1024 * 1024);
        let missing = tmp.join("does-not-exist");
        let found = quick_find_gguf(&[missing, file.clone()], 100);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].0, file);
        let _ = fs::remove_dir_all(&tmp);
    }
}

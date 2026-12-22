use std::collections::VecDeque;
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, RwLock, RwLockReadGuard, RwLockWriteGuard};

use crate::config::Config;
use crate::hardware::HardwareStats;
use crate::metrics::{LiveGenState, MetricsBaseline};
use crate::models::{ModelEntry, ModelsFile};
use crate::onboarding::OnboardingStatus;
use crate::paths::AppPaths;
use crate::process::{InstanceInfo, ManagedChild};
use crate::stats::StatsFile;
use crate::util::{atomic_write, clean_path_string};

/// Maximum number of llama-server log lines kept in memory for live tailing (design doc §6.3).
pub const LOG_RING_CAPACITY: usize = 200;

/// Shared application state managed by Tauri.
pub struct AppState {
    pub paths: AppPaths,
    pub config: RwLock<Config>,
    pub models: RwLock<Vec<ModelEntry>>,
    pub stats: RwLock<StatsFile>,
    /// True while a model scan is running (only one scan at a time).
    pub scanning: AtomicBool,
    /// Currently tracked llama-server instance (may be starting / running / failed).
    pub active: RwLock<Option<InstanceInfo>>,
    /// Handle of the llama-server child process (if any) + auto-kill job.
    pub child: Mutex<Option<ManagedChild>>,
    /// Ring buffer with the last `LOG_RING_CAPACITY` log lines of the tracked instance.
    pub log_ring: Mutex<VecDeque<String>>,
    /// Serializes start / stop operations.
    pub process_lock: tokio::sync::Mutex<()>,
    /// Routing proxy control (runtime coordination + listener supervisor state).
    pub proxy: Mutex<crate::proxy::ProxyControl>,
    /// Differential baseline for llama-server `/metrics` counters (M4 MetricsCollector).
    pub metrics_baseline: Mutex<MetricsBaseline>,
    /// Baseline for live decode speed derived from `/slots` `n_decoded`.
    pub metrics_live: Mutex<LiveGenState>,
    /// True when `stats.json` has unsaved changes (StatsManager flushes every 5s / on exit).
    pub stats_dirty: AtomicBool,
    /// Latest cached CPU / RAM / GPU sample (M4 HardwareMonitor).
    pub hardware: Mutex<HardwareStats>,
    /// Cached Windows Firewall rule query for LAN access (M5 FirewallManager).
    pub lan_rule_cache: Mutex<Option<CachedLanRule>>,
    /// Session-scoped elevated firewall helper (M5): one UAC prompt per app run.
    pub elevated_session: tokio::sync::Mutex<Option<crate::firewall::ElevatedSession>>,
    /// True while an elevated helper session is established for this app run.
    pub elevated_ready: AtomicBool,
    /// Cached M7 first-run / onboarding detection result (None until the background check finishes).
    pub onboarding: Mutex<Option<OnboardingStatus>>,
    /// Serializes onboarding detection runs (startup background check + "重新检测").
    pub onboarding_lock: tokio::sync::Mutex<()>,
    /// Model recommendation mapping table (bundled default or locally cached GitHub/Gitee update).
    pub recommendation: RwLock<crate::recommend::RecommendationLibrary>,
}

/// Cached result of the Windows Firewall rule query (`firewall.rs`).
#[derive(Debug, Clone)]
pub struct CachedLanRule {
    pub checked_at: std::time::Instant,
    pub info: crate::firewall::FirewallRuleInfo,
}

fn read<T>(lock: &RwLock<T>) -> RwLockReadGuard<'_, T> {
    lock.read().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn write<T>(lock: &RwLock<T>) -> RwLockWriteGuard<'_, T> {
    lock.write().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn lock_mutex<T>(lock: &Mutex<T>) -> MutexGuard<'_, T> {
    lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl AppState {
    /// Load config/models/stats from `%APPDATA%/llama-valet`, creating default files on first run.
    pub fn load(paths: AppPaths) -> Self {
        if let Err(err) = paths.ensure_dirs() {
            log::error!("无法创建数据目录 {}: {err}", paths.data_dir.display());
        }

        let config_path = paths.config_file();
        let config = Config::load(&config_path);
        if !config_path.exists() {
            if let Err(err) = config.save(&config_path) {
                log::error!("写入默认 config.json 失败: {err}");
            }
        }

        let models_path = paths.models_file();
        let models = match fs::read_to_string(&models_path) {
            Ok(text) => match serde_json::from_str::<ModelsFile>(&text) {
                Ok(file) => {
                    let (models, dirty) = hydrate_models(file.models);
                    if dirty {
                        if let Ok(text) =
                            serde_json::to_string_pretty(&ModelsFile { models: models.clone() })
                        {
                            let _ = atomic_write(&models_path, text.as_bytes());
                        }
                    }
                    models
                }
                Err(err) => {
                    log::warn!("models.json 解析失败，按空列表处理: {err}");
                    Vec::new()
                }
            },
            Err(_) => {
                let empty = ModelsFile::default();
                if let Ok(text) = serde_json::to_string_pretty(&empty) {
                    let _ = atomic_write(&models_path, text.as_bytes());
                }
                Vec::new()
            }
        };

        let stats_path = paths.stats_file();
        let stats = StatsFile::load(&stats_path);
        if !stats_path.exists() {
            let _ = stats.save(&stats_path);
        }

        let recommendation = crate::recommend::load_library(&paths.recommendation_config_file());

        Self {
            paths,
            config: RwLock::new(config),
            models: RwLock::new(models),
            stats: RwLock::new(stats),
            scanning: AtomicBool::new(false),
            active: RwLock::new(None),
            child: Mutex::new(None),
            log_ring: Mutex::new(VecDeque::with_capacity(LOG_RING_CAPACITY)),
            process_lock: tokio::sync::Mutex::new(()),
            proxy: Mutex::new(crate::proxy::ProxyControl::new()),
            metrics_baseline: Mutex::new(MetricsBaseline::default()),
            metrics_live: Mutex::new(LiveGenState::default()),
            stats_dirty: AtomicBool::new(false),
            hardware: Mutex::new(HardwareStats::default()),
            lan_rule_cache: Mutex::new(None),
            elevated_session: tokio::sync::Mutex::new(None),
            elevated_ready: AtomicBool::new(false),
            onboarding: Mutex::new(None),
            onboarding_lock: tokio::sync::Mutex::new(()),
            recommendation: RwLock::new(recommendation),
        }
    }

    pub fn config(&self) -> RwLockReadGuard<'_, Config> {
        read(&self.config)
    }

    pub fn models(&self) -> RwLockReadGuard<'_, Vec<ModelEntry>> {
        read(&self.models)
    }

    pub fn stats(&self) -> RwLockReadGuard<'_, StatsFile> {
        read(&self.stats)
    }

    pub fn write_config(&self) -> RwLockWriteGuard<'_, Config> {
        write(&self.config)
    }

    pub fn write_models(&self) -> RwLockWriteGuard<'_, Vec<ModelEntry>> {
        write(&self.models)
    }

    pub fn write_stats(&self) -> RwLockWriteGuard<'_, StatsFile> {
        write(&self.stats)
    }

    pub fn active(&self) -> Option<InstanceInfo> {
        read(&self.active).clone()
    }

    pub fn write_active(&self) -> RwLockWriteGuard<'_, Option<InstanceInfo>> {
        write(&self.active)
    }

    pub fn child(&self) -> MutexGuard<'_, Option<ManagedChild>> {
        lock_mutex(&self.child)
    }

    pub fn proxy(&self) -> MutexGuard<'_, crate::proxy::ProxyControl> {
        lock_mutex(&self.proxy)
    }

    pub fn metrics_baseline(&self) -> MutexGuard<'_, MetricsBaseline> {
        lock_mutex(&self.metrics_baseline)
    }

    pub fn metrics_live(&self) -> MutexGuard<'_, LiveGenState> {
        lock_mutex(&self.metrics_live)
    }

    pub fn hardware(&self) -> MutexGuard<'_, HardwareStats> {
        lock_mutex(&self.hardware)
    }

    pub fn lan_cache(&self) -> MutexGuard<'_, Option<CachedLanRule>> {
        lock_mutex(&self.lan_rule_cache)
    }

    pub fn elevated(&self) -> &tokio::sync::Mutex<Option<crate::firewall::ElevatedSession>> {
        &self.elevated_session
    }

    pub fn set_elevated_ready(&self, ready: bool) {
        self.elevated_ready.store(ready, Ordering::Release);
    }

    pub fn elevated_ready(&self) -> bool {
        self.elevated_ready.load(Ordering::Acquire)
    }

    /// Latest cached onboarding detection result (cloned snapshot).
    pub fn onboarding_status(&self) -> Option<OnboardingStatus> {
        lock_mutex(&self.onboarding).clone()
    }

    pub fn set_onboarding_status(&self, status: Option<OnboardingStatus>) {
        *lock_mutex(&self.onboarding) = status;
    }

    pub fn onboarding_lock(&self) -> &tokio::sync::Mutex<()> {
        &self.onboarding_lock
    }

    pub fn recommendation_config(&self) -> RwLockReadGuard<'_, crate::recommend::RecommendationLibrary> {
        read(&self.recommendation)
    }

    pub fn write_recommendation(&self) -> RwLockWriteGuard<'_, crate::recommend::RecommendationLibrary> {
        write(&self.recommendation)
    }

    pub fn mark_stats_dirty(&self) {
        self.stats_dirty.store(true, Ordering::Release);
    }

    pub fn stats_dirty(&self) -> bool {
        self.stats_dirty.load(Ordering::Acquire)
    }

    pub fn clear_stats_dirty(&self) {
        self.stats_dirty.store(false, Ordering::Release);
    }

    /// Append one log line, dropping the oldest line once the ring is full.
    pub fn push_log_line(&self, line: String) {
        let mut ring = lock_mutex(&self.log_ring);
        if ring.len() >= LOG_RING_CAPACITY {
            ring.pop_front();
        }
        ring.push_back(line);
    }

    pub fn clear_log_lines(&self) {
        lock_mutex(&self.log_ring).clear();
    }

    /// Snapshot of the last `limit` lines currently buffered (at most `LOG_RING_CAPACITY`).
    pub fn log_lines(&self, limit: usize) -> Vec<String> {
        let ring = lock_mutex(&self.log_ring);
        let take = limit.min(LOG_RING_CAPACITY);
        let skip = ring.len().saturating_sub(take);
        ring.iter().skip(skip).cloned().collect()
    }

    pub fn persist_config(&self, config: &Config) -> Result<(), String> {
        config
            .save(&self.paths.config_file())
            .map_err(|err| format!("保存 config.json 失败: {err}"))
    }

    pub fn persist_models(&self, models: &[ModelEntry]) -> Result<(), String> {
        let file = ModelsFile {
            models: models.to_vec(),
        };
        let text = serde_json::to_string_pretty(&file).map_err(|err| format!("序列化 models.json 失败: {err}"))?;
        atomic_write(&self.paths.models_file(), text.as_bytes())
            .map_err(|err| format!("保存 models.json 失败: {err}"))
    }

    pub fn persist_stats(&self, stats: &StatsFile) -> Result<(), String> {
        stats
            .save(&self.paths.stats_file())
            .map_err(|err| format!("保存 stats.json 失败: {err}"))
    }
}

/// Normalize stored model file paths (older builds could persist mixed `/` and `\` separators).
fn normalize_model_paths(mut model: ModelEntry) -> ModelEntry {
    model.primary_file = clean_path_string(&model.primary_file);
    model.files = model.files.iter().map(|f| clean_path_string(f)).collect();
    model
}

/// Refresh GGUF metadata (architecture / MoE flags) for legacy entries and apply the
/// "large MoE model → `--n-cpu-moe`" default rule. Returns the models and whether anything changed.
/// Old factory default context length; entries without `ctx_size_auto` still at this value
/// are migrated to automatic hardware-aware context sizing.
const LEGACY_DEFAULT_CTX_SIZE: u32 = 4096;

fn hydrate_models(input: Vec<ModelEntry>) -> (Vec<ModelEntry>, bool) {
    let mut models: Vec<ModelEntry> = input.into_iter().map(normalize_model_paths).collect();
    let mut dirty = false;

    for model in &mut models {
        // Migration: legacy entries had no `ctx_size_auto`. Factory-default 4096 entries switch
        // to auto sizing; custom values (anything else) stay manual.
        if model.ctx_size_auto.is_none() {
            model.ctx_size_auto = Some(model.ctx_size == LEGACY_DEFAULT_CTX_SIZE);
            dirty = true;
        }
        let needs_meta = model.architecture.is_none()
            || model.native_context.is_none()
            || model.block_count.is_none()
            || model.kv_bytes_per_token.is_none();
        if needs_meta {
            let path = Path::new(&model.primary_file);
            if path.is_file() {
                if let Some(meta) = crate::gguf::read_meta(path) {
                    if model.architecture.is_none() {
                        model.architecture = meta.architecture.clone();
                        model.is_moe = meta.is_moe();
                        model.expert_count = meta.expert_count;
                    }
                    if model.block_count.is_none() {
                        model.block_count = meta.block_count;
                    }
                    if model.native_context.is_none() {
                        model.native_context = meta.context_length;
                    }
                    if model.kv_bytes_per_token.is_none() {
                        model.kv_bytes_per_token = meta.kv_bytes_per_token();
                    }
                    dirty = true;
                }
            }
        }
    }

    let needs_vram = models.iter().any(|m| m.is_moe);
    let vram = if needs_vram {
        crate::gpu::vram_total_bytes()
    } else {
        None
    };
    for model in &mut models {
        if crate::models::apply_moe_defaults(model, vram) {
            dirty = true;
        }
    }
    (models, dirty)
}

/// Whether `path` is an existing regular file.
pub fn is_file(path: &Path) -> bool {
    path.is_file()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Config;

    fn dummy(name: &str, ctx: u32) -> ModelEntry {
        let cfg = Config::default();
        let mut m = ModelEntry::from_files(
            name.into(),
            format!("Z:/missing/{name}.gguf"),
            vec![format!("Z:/missing/{name}.gguf")],
            1024,
            &cfg,
        );
        m.ctx_size = ctx;
        m.ctx_size_auto = None;
        m
    }

    #[test]
    fn hydrate_migrates_legacy_context_mode() {
        let (models, dirty) = hydrate_models(vec![dummy("legacy", 4096), dummy("custom", 8192)]);
        assert!(dirty);
        assert_eq!(models[0].ctx_size_auto, Some(true));
        assert_eq!(models[1].ctx_size_auto, Some(false));
    }
}

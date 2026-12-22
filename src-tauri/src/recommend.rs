//! Model recommendation system (design: `docs/dev/LlamaValet模型推荐系统设计文档.md`).
//!
//! Pure decision module: hardware info in, one default model + at most one optional model out,
//! plus a load-time validation / downgrade pass. It never probes hardware itself, downloads
//! models or starts processes — onboarding feeds it the same `HardwareStats` sample that the
//! Dashboard uses.
//!
//! The model catalog and the GPU/CPU tier tables live in `config/model-recommendation.json`
//! (compiled in as the bundled default). A user-triggered update fetches the same JSON from
//! GitHub / Gitee and caches it under `%APPDATA%/llama-valet/model-recommendation.json`; nothing
//! touches the network unless the update command is explicitly invoked.

use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::Path;
use std::sync::OnceLock;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::hardware::HardwareStats;
use crate::util::atomic_write;

/// Bundled default mapping table (repo path `config/model-recommendation.json`).
pub const BUNDLED_CONFIG_JSON: &str = include_str!("../../config/model-recommendation.json");

/// Default raw GitHub source for the mapping table (override with
/// `LLAMAVALET_RECOMMENDATION_GITHUB_URL`).
const DEFAULT_GITHUB_URL: &str =
    "https://raw.githubusercontent.com/doubsumi/LlamaValet/main/config/model-recommendation.json";
/// Optional Gitee mirror source. Empty by default (no public Gitee mirror is configured);
/// set `LLAMAVALET_RECOMMENDATION_GITEE_URL` to enable the Gitee update button.
const DEFAULT_GITEE_URL: &str = "";

/// Decimal GB (1e9 bytes) — aligns marketing capacities (8/12/16/32GB) and model sizes.
const GB_BYTES: f64 = 1_000_000_000.0;

/// Extra headroom (GB) required by the load-time checks.
const GPU_OVERHEAD_GB: f64 = 1.5;
const CPU_OVERHEAD_GB: f64 = 2.0;

/// `{瓶颈设备}` suggestions shown when the device cannot run any catalog model.
const BOTTLENECK_DEVICE_RAM: &str = "内存（RAM）";
const BOTTLENECK_DEVICE_RAM_VRAM: &str = "内存（RAM）或显存更大的独立显卡";

// ---------------------------------------------------------------------------
// Public data structures (stable JSON contract from the design doc)
// ---------------------------------------------------------------------------

/// Minimal hardware input fields required by the recommendation system.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct HwInfo {
    pub has_dedicated_gpu: bool,
    pub vram_total_gb: f64,
    pub vram_free_gb: f64,
    pub ram_total_gb: f64,
    pub ram_available_gb: f64,
    #[serde(default = "default_cpu_tier")]
    pub cpu_tier: String,
}

fn default_cpu_tier() -> String {
    "normal".to_string()
}

/// Normalized model catalog entry. `download_url` / `file_name_hint` are UI conveniences
/// (resource metadata); the recommendation logic itself only uses `key` and `approx_size_gb`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CatalogModel {
    pub key: String,
    pub display_name: String,
    pub architecture: String,
    pub total_params_b: f64,
    pub active_params_b: f64,
    pub quant: String,
    pub approx_size_gb: f64,
    pub default_context: u32,
    /// Model repository page (fallback when a direct link is unavailable).
    #[serde(default)]
    pub download_page: String,
    /// Direct download URL served from a domestic mirror (used when interface language is Chinese).
    #[serde(default)]
    pub download_url_zh: String,
    /// Direct download URL served from an overseas source (used when interface language is English).
    #[serde(default)]
    pub download_url_en: String,
    #[serde(default)]
    pub file_name_hint: String,
}

/// One hardware tier row (GPU route keyed by VRAM total, CPU route by RAM total).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RouteTier {
    /// Inclusive lower bound in GB.
    pub min_gb: f64,
    /// Exclusive upper bound in GB; `None` = unbounded.
    #[serde(default)]
    pub max_gb: Option<f64>,
    pub default_model: String,
    #[serde(default)]
    pub optional_models: Vec<String>,
    /// Optional models are only offered when total RAM >= this many GB.
    #[serde(default)]
    pub optional_requires_ram_gb: Option<f64>,
    /// CPU route: when `cpu_tier == "low"`, use this default instead.
    #[serde(default)]
    pub low_cpu_default_model: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RouteTable {
    /// Below this total capacity the route is unavailable (GPU -> CPU fallback, CPU -> no_model).
    pub min_total_gb: f64,
    /// Ascending, contiguous tiers.
    pub tiers: Vec<RouteTier>,
}

/// One direct download entry (Chinese/English URLs bound to interface language).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LlamaDownload {
    /// Direct URL used in the Chinese UI (domestic mirror).
    pub download_url_zh: String,
    /// Direct URL used in the English UI (overseas GitHub).
    pub download_url_en: String,
    pub file_name_hint: String,
    /// Optional per-backend variants (Windows only). When present, the UI downloads the variant
    /// matching the user's GPU (CUDA 13 / CUDA 12 / Vulkan / CPU) directly; the flat fields above
    /// stay as the CPU fallback for older clients.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub variants: Option<BTreeMap<String, LlamaVariant>>,
}

/// One archive file (zh/en direct URLs + expected file name).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LlamaVariantFile {
    pub download_url_zh: String,
    pub download_url_en: String,
    pub file_name_hint: String,
    /// Extra Chinese-UI mirror URLs tried when the primary link is slow or unreachable.
    /// The downloader probes every candidate and uses the fastest working one.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub mirrors_zh: Vec<String>,
    /// Extra English-UI fallback URLs (e.g. an accessible mirror when GitHub is blocked).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub mirrors_en: Vec<String>,
}

/// Ordered, de-duplicated download candidates for a language: the primary URL first,
/// followed by its extra mirrors. Mirrors are additionally speed-probed at download time.
pub fn download_candidates(file: &LlamaVariantFile, lang: &str) -> Vec<String> {
    let en = lang.eq_ignore_ascii_case("en");
    let primary = if en { &file.download_url_en } else { &file.download_url_zh };
    let mirrors = if en { &file.mirrors_en } else { &file.mirrors_zh };
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for raw in std::iter::once(primary).chain(mirrors.iter()) {
        let url = raw.trim();
        if !url.is_empty() && seen.insert(url.to_string()) {
            out.push(url.to_string());
        }
    }
    out
}

/// One llama-server backend variant (for example `cuda13`, `cuda12`, `vulkan`, `cpu`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LlamaVariant {
    /// Short display label, e.g. `CUDA 13.5`, `Vulkan`, `CPU`.
    pub label: String,
    /// Main llama.cpp archive containing `llama-server.exe`.
    pub main: LlamaVariantFile,
    /// Optional CUDA runtime DLLs archive (must be extracted next to `llama-server.exe`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dlls: Option<LlamaVariantFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LlamaDownloads {
    pub windows: LlamaDownload,
    pub macos: LlamaDownload,
    pub linux: LlamaDownload,
}

/// `llama-server` download configuration (maintained in the same remote mapping file).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LlamaReleases {
    pub release: String,
    pub releases_page: String,
    pub downloads: LlamaDownloads,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RecommendationConfig {
    pub schema_version: u32,
    pub version: String,
    pub updated_at: String,
    /// Main downgrade chain, high -> low.
    pub downgrade_chain: Vec<String>,
    pub catalog: Vec<CatalogModel>,
    pub gpu_route: RouteTable,
    pub cpu_route: RouteTable,
    /// llama.cpp release + per-OS/per-language direct download URLs.
    pub llama_server: LlamaReleases,
}

/// Why this device cannot run any catalog model (`no_model` only). Structured numbers let the
/// UI localize the explanation; `detail` is the ready-to-show Chinese summary.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Bottleneck {
    /// `ram` (system memory is the binding limit) | `ram_vram` (no usable GPU capacity either).
    pub kind: String,
    pub ram_total_gb: f64,
    pub ram_available_gb: f64,
    /// Available RAM needed by the smallest catalog model on the CPU route (`size + 2`).
    pub ram_required_gb: f64,
    /// Dedicated-GPU capacity when one was detected (`None` without a dedicated GPU).
    #[serde(default)]
    pub vram_total_gb: Option<f64>,
    #[serde(default)]
    pub vram_free_gb: Option<f64>,
    /// Free VRAM needed by the smallest GPU-route model (`size + 1.5`).
    #[serde(default)]
    pub vram_required_gb: Option<f64>,
    /// Smallest catalog model used to derive the RAM requirement (display name).
    pub min_model: String,
    /// Human-readable Chinese summary of the bottleneck (with the measured numbers).
    pub detail: String,
}

/// Output of `recommend` / `resolve_loadable` (exact structure from design doc section 6).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Recommendation {
    /// `ok` | `no_model`
    pub status: String,
    /// `gpu` | `cpu`
    pub route: String,
    pub default_model: Option<String>,
    pub optional_models: Vec<String>,
    pub downgrade_chain: Vec<String>,
    pub warnings: Vec<String>,
    pub reason: String,
    pub user_message: String,
    /// Present only when `status == "no_model"`; explains what to upgrade.
    #[serde(default)]
    pub bottleneck: Option<Bottleneck>,
}

/// Public metadata about the loaded mapping table.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RecommendationConfigInfo {
    pub version: String,
    pub updated_at: String,
    pub model_count: usize,
    /// `bundled` | `local` | `github` | `gitee`
    pub source: String,
    pub github_url: String,
    pub gitee_url: String,
    /// llama.cpp download links from the same mapping table (per OS / language).
    pub llama_downloads: LlamaReleases,
}

/// Loaded mapping table + where it came from.
#[derive(Debug, Clone)]
pub struct RecommendationLibrary {
    pub config: RecommendationConfig,
    pub source: String,
}

impl RecommendationLibrary {
    pub fn info(&self) -> RecommendationConfigInfo {
        RecommendationConfigInfo {
            version: self.config.version.clone(),
            updated_at: self.config.updated_at.clone(),
            model_count: self.config.catalog.len(),
            source: self.source.clone(),
            github_url: github_source_url(),
            gitee_url: gitee_source_url(),
            llama_downloads: self.config.llama_server.clone(),
        }
    }
}

fn source_url_from_env(env_key: &str, fallback: &str) -> String {
    std::env::var(env_key)
        .ok()
        .filter(|v| !v.trim().is_empty())
        .unwrap_or_else(|| fallback.to_string())
        .trim()
        .to_string()
}

fn github_source_url() -> String {
    source_url_from_env("LLAMAVALET_RECOMMENDATION_GITHUB_URL", DEFAULT_GITHUB_URL)
}

fn gitee_source_url() -> String {
    source_url_from_env("LLAMAVALET_RECOMMENDATION_GITEE_URL", DEFAULT_GITEE_URL)
}

/// Ordered update sources for the mapping table: preferred source first, skipping
/// unconfigured (empty) URLs and duplicates. Pure so ordering is unit-tested.
fn ordered_sources(
    preferred: Option<&str>,
    github: &str,
    gitee: &str,
) -> Vec<(&'static str, String)> {
    let candidates: [(&'static str, &str); 2] = match preferred {
        Some("gitee") => [("gitee", gitee), ("github", github)],
        _ => [("github", github), ("gitee", gitee)],
    };
    let mut ordered: Vec<(&'static str, String)> = Vec::new();
    for (name, url) in candidates {
        let url = url.trim();
        if url.is_empty() || ordered.iter().any(|(_, existing)| existing == url) {
            continue;
        }
        ordered.push((name, url.to_string()));
    }
    ordered
}

// ---------------------------------------------------------------------------
// Config load / validate / library
// ---------------------------------------------------------------------------

/// Parsed bundled default mapping table.
pub fn bundled_config() -> &'static RecommendationConfig {
    static BUNDLED: OnceLock<RecommendationConfig> = OnceLock::new();
    BUNDLED.get_or_init(|| {
        parse_and_validate(BUNDLED_CONFIG_JSON).expect("bundled model-recommendation.json is invalid")
    })
}

fn parse_and_validate(text: &str) -> Result<RecommendationConfig, String> {
    let config: RecommendationConfig =
        serde_json::from_str(text).map_err(|err| format!("配置文件解析失败：{err}"))?;
    validate_config(&config)?;
    Ok(config)
}

fn approx_eq(a: f64, b: f64) -> bool {
    (a - b).abs() < 1e-6
}

fn validate_route(name: &str, table: &RouteTable, keys: &HashSet<&str>) -> Result<(), String> {
    if !table.min_total_gb.is_finite() || table.min_total_gb <= 0.0 {
        return Err(format!("{name} 路线 min_total_gb 必须为正数"));
    }
    if table.tiers.is_empty() {
        return Err(format!("{name} 路线没有任何档位"));
    }
    if !approx_eq(table.tiers[0].min_gb, table.min_total_gb) {
        return Err(format!("{name} 路线首个档位下界应等于 min_total_gb"));
    }
    for (i, tier) in table.tiers.iter().enumerate() {
        if !tier.min_gb.is_finite() || tier.min_gb < 0.0 {
            return Err(format!("{name} 路线第 {} 档 min_gb 非法", i + 1));
        }
        if let Some(max) = tier.max_gb {
            if !max.is_finite() || max <= tier.min_gb {
                return Err(format!("{name} 路线第 {} 档 max_gb 必须大于 min_gb", i + 1));
            }
        } else if i + 1 != table.tiers.len() {
            return Err(format!("{name} 路线只有最后一个档位可以不设上界"));
        }
        if i > 0 {
            let prev = &table.tiers[i - 1];
            if tier.min_gb < prev.min_gb {
                return Err(format!("{name} 路线档位必须按下界升序排列"));
            }
            match prev.max_gb {
                Some(max) if approx_eq(max, tier.min_gb) => {}
                _ => return Err(format!("{name} 路线第 {} 档与上一档必须首尾相接", i + 1)),
            }
        }
        if !keys.contains(tier.default_model.as_str()) {
            return Err(format!("{name} 路线第 {} 档默认模型未在目录中：{}", i + 1, tier.default_model));
        }
        for opt in &tier.optional_models {
            if !keys.contains(opt.as_str()) {
                return Err(format!("{name} 路线第 {} 档可选模型未在目录中：{opt}", i + 1));
            }
        }
        if let Some(req) = tier.optional_requires_ram_gb {
            if !req.is_finite() || req <= 0.0 {
                return Err(format!("{name} 路线第 {} 档 optional_requires_ram_gb 非法", i + 1));
            }
        }
        if let Some(low) = &tier.low_cpu_default_model {
            if !keys.contains(low.as_str()) {
                return Err(format!("{name} 路线第 {} 档 low_cpu_default_model 未在目录中：{low}", i + 1));
            }
        }
    }
    Ok(())
}

/// Validate a mapping table (both bundled and remotely fetched).
pub fn validate_config(config: &RecommendationConfig) -> Result<(), String> {
    if config.schema_version == 0 {
        return Err("schema_version 必须 >= 1".to_string());
    }
    if config.version.trim().is_empty() {
        return Err("version 不能为空".to_string());
    }
    if config.catalog.is_empty() {
        return Err("model_catalog 不能为空".to_string());
    }
    let mut keys: HashSet<&str> = HashSet::new();
    for model in &config.catalog {
        if model.key.trim().is_empty() {
            return Err("目录中存在空 key".to_string());
        }
        if !keys.insert(model.key.as_str()) {
            return Err(format!("model_catalog 存在重复 key：{}", model.key));
        }
        if model.display_name.trim().is_empty() {
            return Err(format!("模型 {} 缺少 display_name", model.key));
        }
        if !model.approx_size_gb.is_finite() || model.approx_size_gb <= 0.0 {
            return Err(format!("模型 {} 的 approx_size_gb 非法", model.key));
        }
        if model.download_url_zh.trim().is_empty() || model.download_url_en.trim().is_empty() {
            return Err(format!("模型 {} 缺少中/英文下载直链（download_url_zh / download_url_en）", model.key));
        }
    }
    if config.downgrade_chain.is_empty() {
        return Err("downgrade_chain 不能为空".to_string());
    }
    for key in &config.downgrade_chain {
        if !keys.contains(key.as_str()) {
            return Err(format!("downgrade_chain 引用了目录中不存在的模型：{key}"));
        }
    }
    validate_route("gpu", &config.gpu_route, &keys)?;
    validate_route("cpu", &config.cpu_route, &keys)?;
    if config.llama_server.release.trim().is_empty() {
        return Err("llama_server.release 不能为空".to_string());
    }
    if config.llama_server.releases_page.trim().is_empty() {
        return Err("llama_server.releases_page 不能为空".to_string());
    }
    for (os_name, dl) in [
        ("windows", &config.llama_server.downloads.windows),
        ("macos", &config.llama_server.downloads.macos),
        ("linux", &config.llama_server.downloads.linux),
    ] {
        if dl.download_url_zh.trim().is_empty() || dl.download_url_en.trim().is_empty() {
            return Err(format!("llama_server {os_name} 缺少中/英文下载直链"));
        }
        if dl.file_name_hint.trim().is_empty() {
            return Err(format!("llama_server {os_name} 缺少 file_name_hint"));
        }
    }
    if let Some(variants) = &config.llama_server.downloads.windows.variants {
        for required in ["cpu", "vulkan", "cuda12", "cuda13"] {
            if !variants.contains_key(required) {
                return Err(format!("llama_server windows.variants 缺少必需的变体：{required}"));
            }
        }
        for (key, variant) in variants {
            if variant.label.trim().is_empty() {
                return Err(format!("llama_server windows.variants.{key} 缺少 label"));
            }
            validate_variant_file(key, "main", &variant.main)?;
            if let Some(dlls) = &variant.dlls {
                validate_variant_file(key, "dlls", dlls)?;
            } else if key == "cuda12" || key == "cuda13" {
                return Err(format!("llama_server windows.variants.{key} 缺少 dlls 包（CUDA 运行库）"));
            }
        }
    }
    Ok(())
}

fn validate_variant_file(variant: &str, role: &str, file: &LlamaVariantFile) -> Result<(), String> {
    for (lang, url) in [("zh", &file.download_url_zh), ("en", &file.download_url_en)] {
        let trimmed = url.trim();
        if trimmed.is_empty() {
            return Err(format!("llama_server windows.variants.{variant}.{role} 缺少 {lang} 下载直链"));
        }
        if !trimmed.starts_with("https://") {
            return Err(format!("llama_server windows.variants.{variant}.{role} 的 {lang} 直链必须是 https 地址"));
        }
    }
    for (lang, mirrors) in [("zh", &file.mirrors_zh), ("en", &file.mirrors_en)] {
        for url in mirrors {
            let trimmed = url.trim();
            if trimmed.is_empty() {
                continue;
            }
            if !trimmed.starts_with("https://") {
                return Err(format!(
                    "llama_server windows.variants.{variant}.{role} 的 {lang} 备用镜像必须是 https 地址"
                ));
            }
        }
    }
    if file.file_name_hint.trim().is_empty() {
        return Err(format!("llama_server windows.variants.{variant}.{role} 缺少 file_name_hint"));
    }
    Ok(())
}

/// Load the local cached mapping table (falling back to the bundled default).
pub fn load_library(cache_path: &Path) -> RecommendationLibrary {
    if let Ok(text) = fs::read_to_string(cache_path) {
        match parse_and_validate(&text) {
            Ok(config) => return RecommendationLibrary { config, source: "local".to_string() },
            Err(err) => log::warn!("本地推荐配置无效，改用内置默认配置：{err}"),
        }
    }
    RecommendationLibrary { config: bundled_config().clone(), source: "bundled".to_string() }
}

// ---------------------------------------------------------------------------
// Hardware -> HwInfo (reuses the Dashboard HardwareMonitor sample)
// ---------------------------------------------------------------------------

/// Logical core count -> conservative `cpu_tier` (`low` on <= 4 cores, else `normal`).
pub fn cpu_tier_from_cores(logical_cores: usize) -> String {
    if logical_cores > 0 && logical_cores <= 4 {
        "low".to_string()
    } else {
        "normal".to_string()
    }
}

fn current_cpu_tier() -> String {
    let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(8);
    cpu_tier_from_cores(cores)
}

/// Build `HwInfo` from the shared Dashboard `HardwareStats` sample (bytes -> decimal GB).
/// Missing fields fall back conservatively: GPU memory total via `gpu.rs`,
/// `vram_free = vram_total`, `ram_available = ram_total * 0.7`.
pub fn hw_info_from_stats(stats: &HardwareStats) -> HwInfo {
    let ram_total = if stats.memory_total_bytes > 0 {
        stats.memory_total_bytes
    } else {
        crate::hardware::total_ram_bytes()
    };
    let ram_available = if stats.memory_total_bytes > 0 {
        stats.memory_total_bytes.saturating_sub(stats.memory_used_bytes)
    } else {
        (ram_total as f64 * 0.7) as u64
    };
    let vram_total = stats
        .gpu_memory_total_bytes
        .or_else(crate::gpu::vram_total_bytes)
        .unwrap_or(0);
    let vram_used = stats.gpu_memory_used_bytes.unwrap_or(0).min(vram_total);
    let vram_free = vram_total.saturating_sub(vram_used);
    let has_dedicated_gpu = stats.gpu_available || vram_total > 0;
    hw_info_from_bytes(
        has_dedicated_gpu,
        vram_total,
        vram_free,
        ram_total,
        ram_available,
        &current_cpu_tier(),
    )
}

/// Byte-based constructor (unit-tested; separates conversion from live APIs).
pub fn hw_info_from_bytes(
    has_dedicated_gpu: bool,
    vram_total_bytes: u64,
    vram_free_bytes: u64,
    ram_total_bytes: u64,
    ram_available_bytes: u64,
    cpu_tier: &str,
) -> HwInfo {
    HwInfo {
        has_dedicated_gpu,
        vram_total_gb: vram_total_bytes as f64 / GB_BYTES,
        vram_free_gb: vram_free_bytes as f64 / GB_BYTES,
        ram_total_gb: ram_total_bytes as f64 / GB_BYTES,
        ram_available_gb: ram_available_bytes as f64 / GB_BYTES,
        cpu_tier: if cpu_tier.eq_ignore_ascii_case("low") {
            "low".to_string()
        } else {
            "normal".to_string()
        },
    }
}

// ---------------------------------------------------------------------------
// Pure decision functions
// ---------------------------------------------------------------------------

fn model<'a>(cfg: &'a RecommendationConfig, key: &str) -> Option<&'a CatalogModel> {
    cfg.catalog.iter().find(|m| m.key == key)
}

fn model_size_gb(cfg: &RecommendationConfig, key: &str) -> Option<f64> {
    model(cfg, key).map(|m| m.approx_size_gb)
}

fn display_name(cfg: &RecommendationConfig, key: &str) -> String {
    model(cfg, key).map(|m| m.display_name.clone()).unwrap_or_else(|| key.to_string())
}

fn fmt_gb(v: f64) -> String {
    let rounded = v.round();
    if (v - rounded).abs() < 0.05 {
        format!("{}", rounded as i64)
    } else {
        format!("{:.1}", v)
    }
}

fn success_message(cfg: &RecommendationConfig, default_key: &str) -> String {
    format!(
        "已根据你的设备自动选择最稳妥的模型：{}。无需设置，点击开始即可。",
        display_name(cfg, default_key)
    )
}

fn smallest_model<'a>(models: impl Iterator<Item = &'a CatalogModel>) -> Option<&'a CatalogModel> {
    models.min_by(|a, b| {
        a.approx_size_gb
            .partial_cmp(&b.approx_size_gb)
            .unwrap_or(std::cmp::Ordering::Equal)
    })
}

/// Catalog models the GPU route can try before falling back to the CPU route (the main
/// downgrade chain truncated after `qwen3-4b`).
fn gpu_route_models(cfg: &RecommendationConfig) -> Vec<&CatalogModel> {
    let chain = &cfg.downgrade_chain;
    let end = chain
        .iter()
        .position(|k| k == "qwen3-4b")
        .map(|pos| pos + 1)
        .unwrap_or(chain.len());
    chain[..end].iter().filter_map(|k| model(cfg, k)).collect()
}

/// Explain which hardware holds the device back when no catalog model can run.
fn build_bottleneck(hw: &HwInfo, cfg: &RecommendationConfig) -> Bottleneck {
    let smallest_cpu = smallest_model(cfg.downgrade_chain.iter().filter_map(|k| model(cfg, k)));
    let (min_model, min_size) = smallest_cpu
        .map(|m| (m.display_name.clone(), m.approx_size_gb))
        .unwrap_or_else(|| ("Qwen3 1.7B".to_string(), 1.3));
    let ram_required_gb = min_size + CPU_OVERHEAD_GB;

    if hw.has_dedicated_gpu {
        let smallest_gpu = smallest_model(gpu_route_models(cfg).into_iter());
        let vram_required_gb = smallest_gpu.map(|m| m.approx_size_gb).unwrap_or(min_size) + GPU_OVERHEAD_GB;
        let kind = if hw.vram_total_gb + 1e-9 < vram_required_gb {
            "ram_vram"
        } else {
            "ram"
        };
        let detail = format!(
            "可用内存 {}GB（总内存 {}GB），运行最小模型 {} 至少需要 {}GB；可用显存 {}GB（总显存 {}GB，GPU 路线至少需要 {}GB）",
            fmt_gb(hw.ram_available_gb),
            fmt_gb(hw.ram_total_gb),
            min_model,
            fmt_gb(ram_required_gb),
            fmt_gb(hw.vram_free_gb),
            fmt_gb(hw.vram_total_gb),
            fmt_gb(vram_required_gb),
        );
        Bottleneck {
            kind: kind.to_string(),
            ram_total_gb: hw.ram_total_gb,
            ram_available_gb: hw.ram_available_gb,
            ram_required_gb,
            vram_total_gb: Some(hw.vram_total_gb),
            vram_free_gb: Some(hw.vram_free_gb),
            vram_required_gb: Some(vram_required_gb),
            min_model,
            detail,
        }
    } else {
        let detail = format!(
            "可用内存 {}GB（总内存 {}GB），运行最小模型 {} 至少需要 {}GB；未检测到可用的独立显卡（按 CPU 路线运行）",
            fmt_gb(hw.ram_available_gb),
            fmt_gb(hw.ram_total_gb),
            min_model,
            fmt_gb(ram_required_gb),
        );
        Bottleneck {
            kind: "ram".to_string(),
            ram_total_gb: hw.ram_total_gb,
            ram_available_gb: hw.ram_available_gb,
            ram_required_gb,
            vram_total_gb: None,
            vram_free_gb: None,
            vram_required_gb: None,
            min_model,
            detail,
        }
    }
}

fn bottleneck_device(kind: &str) -> &'static str {
    if kind == "ram_vram" {
        BOTTLENECK_DEVICE_RAM_VRAM
    } else {
        BOTTLENECK_DEVICE_RAM
    }
}

fn no_model_user_message(detail: &str, device: &str) -> String {
    format!(
        "感谢您的下载和尝试。当前设备暂时无法在本地运行可用模型：{detail}。如果想要升级设备来运行，建议升级{device}。在卸载时选择删除用户数据，能够清理干净本应用对您的设备所做的所有修改。"
    )
}

fn no_model(hw: &HwInfo, cfg: &RecommendationConfig, route: &str, reason: &str) -> Recommendation {
    let bottleneck = build_bottleneck(hw, cfg);
    let user_message = no_model_user_message(&bottleneck.detail, bottleneck_device(&bottleneck.kind));
    Recommendation {
        status: "no_model".to_string(),
        route: route.to_string(),
        default_model: None,
        optional_models: Vec::new(),
        downgrade_chain: Vec::new(),
        warnings: Vec::new(),
        reason: reason.to_string(),
        user_message,
        bottleneck: Some(bottleneck),
    }
}

fn find_tier<'a>(table: &'a RouteTable, total_gb: f64) -> Option<&'a RouteTier> {
    table.tiers.iter().find(|tier| {
        total_gb + 1e-9 >= tier.min_gb && tier.max_gb.map_or(true, |max| total_gb + 1e-9 < max)
    })
}

fn tier_optional_models(tier: &RouteTier, hw: &HwInfo) -> Vec<String> {
    if tier
        .optional_requires_ram_gb
        .map_or(false, |req| hw.ram_total_gb + 1e-9 < req)
    {
        return Vec::new();
    }
    tier.optional_models.clone()
}

fn downgrade_chain_from(config: &RecommendationConfig, default_key: &str) -> Vec<String> {
    if let Some(pos) = config.downgrade_chain.iter().position(|k| k == default_key) {
        config.downgrade_chain[pos..].to_vec()
    } else {
        vec![default_key.to_string()]
    }
}

fn warnings_for(route: &str, optional: &[String]) -> Vec<String> {
    let mut warnings = Vec::new();
    if !optional.is_empty() {
        warnings.push("可选模型速度较慢，适合愿意等待。".to_string());
    }
    if route == "gpu" {
        warnings.push("如显卡后端不可用，将自动使用 CPU 模式，仍可运行。".to_string());
    }
    warnings
}

fn ok_recommendation(
    cfg: &RecommendationConfig,
    route: &str,
    default_key: &str,
    optional_models: Vec<String>,
    reason: String,
    warnings: Vec<String>,
) -> Recommendation {
    Recommendation {
        status: "ok".to_string(),
        route: route.to_string(),
        default_model: Some(default_key.to_string()),
        optional_models,
        downgrade_chain: downgrade_chain_from(cfg, default_key),
        warnings,
        reason,
        user_message: success_message(cfg, default_key),
        bottleneck: None,
    }
}

fn recommend_cpu(hw: &HwInfo, cfg: &RecommendationConfig) -> Recommendation {
    if hw.ram_total_gb + 1e-9 < cfg.cpu_route.min_total_gb {
        return no_model(hw, cfg, "cpu", "可用内存不足");
    }
    let Some(tier) = find_tier(&cfg.cpu_route, hw.ram_total_gb) else {
        return no_model(hw, cfg, "cpu", "可用内存不足");
    };
    let default_key = if hw.cpu_tier.eq_ignore_ascii_case("low") {
        tier.low_cpu_default_model.clone().unwrap_or_else(|| tier.default_model.clone())
    } else {
        tier.default_model.clone()
    };
    let optional = tier_optional_models(tier, hw);
    let warnings = warnings_for("cpu", &optional);
    let reason = format!(
        "未检测到可用独显，内存 {}GB，默认 {}",
        fmt_gb(hw.ram_total_gb),
        display_name(cfg, &default_key)
    );
    ok_recommendation(cfg, "cpu", &default_key, optional, reason, warnings)
}

/// Initial recommendation: pick one default model (and at most one optional) from the
/// hardware tier tables. Pure function — no side effects, no I/O.
pub fn recommend(hw: &HwInfo, cfg: &RecommendationConfig) -> Recommendation {
    let gpu_eligible = hw.has_dedicated_gpu && hw.vram_total_gb + 1e-9 >= cfg.gpu_route.min_total_gb;
    if gpu_eligible {
        if let Some(tier) = find_tier(&cfg.gpu_route, hw.vram_total_gb) {
            let default_key = tier.default_model.clone();
            let optional = tier_optional_models(tier, hw);
            let warnings = warnings_for("gpu", &optional);
            let reason = format!(
                "显存 {}GB，默认 {}",
                fmt_gb(hw.vram_total_gb),
                display_name(cfg, &default_key)
            );
            return ok_recommendation(cfg, "gpu", &default_key, optional, reason, warnings);
        }
    }
    recommend_cpu(hw, cfg)
}

fn gpu_loadable(hw: &HwInfo, size_gb: f64) -> bool {
    hw.vram_free_gb + 1e-9 >= size_gb + 1.5
}

fn cpu_loadable(hw: &HwInfo, size_gb: f64) -> bool {
    hw.ram_available_gb + 1e-9 >= size_gb + 2.0
}

fn downgraded_recommendation(
    hw: &HwInfo,
    cfg: &RecommendationConfig,
    route: &str,
    key: &str,
    previous_optional: &[String],
) -> Recommendation {
    let optional: Vec<String> = previous_optional
        .iter()
        .filter(|m| m.as_str() != key)
        .cloned()
        .collect();
    let mut warnings = warnings_for(route, &optional);
    warnings.push("当前显存/内存偏紧，已自动切换到更小模型以保证可运行。".to_string());
    let reason = if route == "gpu" {
        format!("显存 {}GB，默认 {}", fmt_gb(hw.vram_total_gb), display_name(cfg, key))
    } else {
        format!(
            "未检测到可用独显，内存 {}GB，默认 {}",
            fmt_gb(hw.ram_total_gb),
            display_name(cfg, key)
        )
    };
    ok_recommendation(cfg, route, key, optional, reason, warnings)
}

fn resolve_cpu(hw: &HwInfo, rec: &Recommendation, cfg: &RecommendationConfig) -> Recommendation {
    let Some(default_key) = rec.default_model.as_deref() else {
        return rec.clone();
    };
    let chain = downgrade_chain_from(cfg, default_key);
    for (i, key) in chain.iter().enumerate() {
        let Some(size) = model_size_gb(cfg, key) else { continue };
        if cpu_loadable(hw, size) {
            if i == 0 {
                return rec.clone();
            }
            return downgraded_recommendation(hw, cfg, "cpu", key, &rec.optional_models);
        }
    }
    no_model(hw, cfg, "cpu", "可用内存不足")
}

fn resolve_gpu(hw: &HwInfo, rec: &Recommendation, cfg: &RecommendationConfig) -> Recommendation {
    let Some(default_key) = rec.default_model.as_deref() else {
        return rec.clone();
    };
    let chain = downgrade_chain_from(cfg, default_key);
    // Main GPU chain stops at qwen3-4b; below that we fall back to the CPU route instead.
    let gpu_chain: Vec<String> = match chain.iter().position(|k| k == "qwen3-4b") {
        Some(pos) => chain[..=pos].to_vec(),
        None => chain.clone(),
    };
    for (i, key) in gpu_chain.iter().enumerate() {
        let Some(size) = model_size_gb(cfg, key) else { continue };
        if gpu_loadable(hw, size) {
            if i == 0 {
                return rec.clone();
            }
            return downgraded_recommendation(hw, cfg, "gpu", key, &rec.optional_models);
        }
    }
    // GPU route cannot fit even qwen3-4b -> re-recommend on the CPU route.
    let cpu_rec = recommend_cpu(hw, cfg);
    if cpu_rec.status == "no_model" {
        return cpu_rec;
    }
    let mut resolved = resolve_cpu(hw, &cpu_rec, cfg);
    if resolved.status == "ok" {
        resolved
            .warnings
            .push("显存不足，已自动回退到 CPU 模式重新推荐。".to_string());
    }
    resolved
}

/// Pre-load validation: if the recommended default does not fit the *free* VRAM / available
/// RAM, walk the main downgrade chain to the first loadable model; if the GPU route cannot
/// even fit qwen3-4b, fall back to the CPU route. Optional/special models are validated
/// separately by `optional_model_loadable`. Pure function.
pub fn resolve_loadable(hw: &HwInfo, rec: &Recommendation, cfg: &RecommendationConfig) -> Recommendation {
    if rec.status != "ok" || rec.default_model.is_none() {
        return rec.clone();
    }
    if rec.route == "gpu" {
        resolve_gpu(hw, rec, cfg)
    } else {
        resolve_cpu(hw, rec, cfg)
    }
}

/// Whether an optional (or any) catalog model could load on the given route right now.
pub fn optional_model_loadable(hw: &HwInfo, route: &str, key: &str, cfg: &RecommendationConfig) -> bool {
    let Some(size) = model_size_gb(cfg, key) else {
        return false;
    };
    if route == "gpu" {
        gpu_loadable(hw, size)
    } else {
        cpu_loadable(hw, size)
    }
}

// ---------------------------------------------------------------------------
// User-triggered remote update (GitHub / Gitee raw JSON via system curl.exe)
// ---------------------------------------------------------------------------

async fn fetch_text(url: &str) -> Result<String, String> {
    let mut cmd = tokio::process::Command::new("curl.exe");
    cmd.args([
        "-fsSL",
        "--ssl-no-revoke",
        "--proto",
        "=https",
        "--proto-redir",
        "=https",
        "--max-time",
        "20",
        "--retry",
        "1",
        "-A",
        "LlamaValet",
        "--",
        url,
    ]);
    cmd.stdin(std::process::Stdio::null());
    cmd.stdout(std::process::Stdio::piped());
    cmd.stderr(std::process::Stdio::piped());
    cmd.kill_on_drop(true);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let output = tokio::time::timeout(Duration::from_secs(28), cmd.output())
        .await
        .map_err(|_| "请求超时".to_string())?
        .map_err(|err| format!("无法执行 curl.exe：{err}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let text = stderr.trim();
        return Err(if text.is_empty() {
            format!("下载失败（退出码 {}）", output.status.code().unwrap_or(-1))
        } else {
            text.chars().take(200).collect()
        });
    }
    if output.stdout.len() > 1_048_576 {
        return Err("配置文件过大（超过 1 MB）".to_string());
    }
    String::from_utf8(output.stdout).map_err(|_| "配置文件不是有效的 UTF-8 文本".to_string())
}

/// Fetch the latest mapping table from GitHub or Gitee (explicit user action only), validate
/// it, persist it to `cache_path`, and return the new library. When `preferred` is
/// `Some("github")` / `Some("gitee")`, that source is tried first, then the other one.
pub async fn update_from_remote(
    preferred: Option<&str>,
    cache_path: &Path,
) -> Result<RecommendationLibrary, String> {
    let ordered = ordered_sources(preferred, &github_source_url(), &gitee_source_url());
    if ordered.is_empty() {
        return Err("未配置可用的推荐配置更新源（请检查 GitHub / Gitee 地址或环境变量）".to_string());
    }
    let mut errors: Vec<String> = Vec::new();
    for (name, url) in ordered {
        match fetch_text(&url).await {
            Ok(text) => match parse_and_validate(&text) {
                Ok(config) => {
                    let pretty = serde_json::to_string_pretty(&config)
                        .map_err(|err| format!("序列化配置失败：{err}"))?;
                    atomic_write(cache_path, pretty.as_bytes())
                        .map_err(|err| format!("保存推荐配置失败：{err}"))?;
                    return Ok(RecommendationLibrary { config, source: name.to_string() });
                }
                Err(err) => errors.push(format!("{name}: {err}")),
            },
            Err(err) => errors.push(format!("{name}: {err}")),
        }
    }
    Err(format!("更新推荐配置失败（{}）", errors.join("；")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hw(gpu: bool, vram_total: f64, vram_free: f64, ram_total: f64, ram_available: f64) -> HwInfo {
        HwInfo {
            has_dedicated_gpu: gpu,
            vram_total_gb: vram_total,
            vram_free_gb: vram_free,
            ram_total_gb: ram_total,
            ram_available_gb: ram_available,
            cpu_tier: "normal".to_string(),
        }
    }

    fn cfg() -> &'static RecommendationConfig {
        bundled_config()
    }

    #[test]
    fn bundled_catalog_is_fixed_seven_models() {
        let c = cfg();
        assert_eq!(c.catalog.len(), 7);
        let keys: Vec<&str> = c.catalog.iter().map(|m| m.key.as_str()).collect();
        for expected in [
            "qwen3-1.7b",
            "phi4-mini",
            "qwen3-4b",
            "qwen3-8b",
            "qwen3-14b",
            "qwen3-30b-a3b",
            "qwen3-32b",
        ] {
            assert!(keys.contains(&expected), "missing {expected}");
        }
        for m in &c.catalog {
            assert_eq!(m.quant, "Q4_K_M");
            assert_eq!(m.default_context, 32768);
            assert!(m.download_url_zh.starts_with("https://"));
            assert!(m.download_url_en.starts_with("https://"));
        }
        assert!(c.llama_server.release.starts_with('b'));
        assert!(c.llama_server.downloads.windows.download_url_zh.starts_with("https://hk.gh-proxy.com/"));
        assert!(c.llama_server.downloads.windows.download_url_en.starts_with("https://github.com/"));
        let variants = c
            .llama_server
            .downloads
            .windows
            .variants
            .as_ref()
            .expect("windows variants must be present");
        for key in ["cpu", "vulkan", "cuda12", "cuda13"] {
            assert!(variants.contains_key(key), "missing variant {key}");
        }
        let cuda13 = &variants["cuda13"];
        assert_eq!(cuda13.label, "CUDA 13.5");
        assert_eq!(cuda13.main.file_name_hint, "llama-b13552-bin-win-cuda-13.5-x64.zip");
        let cuda13_dlls = cuda13.dlls.as_ref().expect("cuda13 must bundle the DLLs archive");
        assert_eq!(cuda13_dlls.file_name_hint, "cudart-llama-bin-win-cuda-13.5-x64.zip");
        assert!(cuda13_dlls.download_url_zh.starts_with("https://hk.gh-proxy.com/https://github.com/"));
        assert!(cuda13_dlls.mirrors_zh.iter().any(|u| u.starts_with("https://ghproxy.net/https://github.com/")));
        assert!(cuda13_dlls.mirrors_zh.iter().any(|u| u.starts_with("https://gh-proxy.com/https://github.com/")));
        let zh_candidates = download_candidates(cuda13_dlls, "zh");
        assert_eq!(zh_candidates.len(), 4);
        assert!(zh_candidates[0].starts_with("https://hk.gh-proxy.com/"));
        assert!(zh_candidates.iter().any(|u| u == &cuda13_dlls.download_url_en));
        assert!(zh_candidates.iter().any(|u| u.contains("ghproxy.net/")));
        let en_candidates = download_candidates(cuda13_dlls, "en");
        assert_eq!(en_candidates[0], cuda13_dlls.download_url_en);
        assert!(en_candidates.len() >= 2);
        assert_eq!(zh_candidates, download_candidates(cuda13_dlls, "zh"));
        let cuda12 = &variants["cuda12"];
        assert_eq!(cuda12.main.file_name_hint, "llama-b13552-bin-win-cuda-12.4-x64.zip");
        assert_eq!(
            cuda12.dlls.as_ref().unwrap().file_name_hint,
            "cudart-llama-bin-win-cuda-12.4-x64.zip"
        );
        assert_eq!(variants["vulkan"].main.file_name_hint, "llama-b13552-bin-win-vulkan-x64.zip");
        assert_eq!(variants["cpu"].main.file_name_hint, "llama-b13552-bin-win-cpu-x64.zip");
        assert!(validate_config(c).is_ok());
    }

    #[test]
    fn download_candidates_dedupes_and_keeps_primary_first() {
        let file = LlamaVariantFile {
            download_url_zh: "https://hk.gh-proxy.com/a.zip".to_string(),
            download_url_en: "https://github.com/a.zip".to_string(),
            file_name_hint: "a.zip".to_string(),
            mirrors_zh: vec![
                "https://hk.gh-proxy.com/a.zip".to_string(),
                " https://ghproxy.net/a.zip ".to_string(),
                "https://gh-proxy.com/a.zip".to_string(),
            ],
            mirrors_en: vec!["https://hk.gh-proxy.com/a.zip".to_string()],
        };
        assert_eq!(
            download_candidates(&file, "zh"),
            vec![
                "https://hk.gh-proxy.com/a.zip".to_string(),
                "https://ghproxy.net/a.zip".to_string(),
                "https://gh-proxy.com/a.zip".to_string(),
            ]
        );
        assert_eq!(
            download_candidates(&file, "en"),
            vec![
                "https://github.com/a.zip".to_string(),
                "https://hk.gh-proxy.com/a.zip".to_string(),
            ]
        );
    }

    #[test]
    fn validation_rejects_insecure_mirror() {
        let mut c = cfg().clone();
        c.llama_server
            .downloads
            .windows
            .variants
            .as_mut()
            .unwrap()
            .get_mut("cpu")
            .unwrap()
            .main
            .mirrors_zh
            .push("http://insecure-mirror.example/a.zip".to_string());
        assert!(validate_config(&c).unwrap_err().contains("备用镜像"));
    }

    #[test]
    fn validation_requires_complete_windows_variants() {
        let mut missing_dlls = cfg().clone();
        missing_dlls
            .llama_server
            .downloads
            .windows
            .variants
            .as_mut()
            .unwrap()
            .get_mut("cuda13")
            .unwrap()
            .dlls = None;
        assert!(validate_config(&missing_dlls).unwrap_err().contains("dlls"));

        let mut missing_variant = cfg().clone();
        missing_variant
            .llama_server
            .downloads
            .windows
            .variants
            .as_mut()
            .unwrap()
            .remove("vulkan");
        assert!(validate_config(&missing_variant).unwrap_err().contains("vulkan"));

        let mut insecure_url = cfg().clone();
        insecure_url
            .llama_server
            .downloads
            .windows
            .variants
            .as_mut()
            .unwrap()
            .get_mut("cpu")
            .unwrap()
            .main
            .download_url_en = "http://insecure.example/llama.zip".to_string();
        assert!(validate_config(&insecure_url).is_err());
    }

    #[test]
    fn validation_rejects_broken_references() {
        let mut bad = cfg().clone();
        bad.gpu_route.tiers[1].default_model = "missing-model".to_string();
        assert!(validate_config(&bad).is_err());

        let mut bad2 = cfg().clone();
        bad2.downgrade_chain.push("ghost".to_string());
        assert!(validate_config(&bad2).is_err());
    }

    #[test]
    fn cpu_ram_4gb_returns_no_model_thanks_message() {
        let r = recommend(&hw(false, 0.0, 0.0, 4.0, 2.8), cfg());
        assert_eq!(r.status, "no_model");
        assert_eq!(r.route, "cpu");
        assert_eq!(r.default_model, None);
        assert!(r.optional_models.is_empty());
        assert!(r.downgrade_chain.is_empty());
        assert!(r.user_message.contains("感谢您的下载和尝试"));
        assert!(r.user_message.contains("卸载时选择删除用户数据"));
        assert!(r.user_message.contains("建议升级内存（RAM）"));
        let bn = r.bottleneck.expect("no_model must carry a bottleneck");
        assert_eq!(bn.kind, "ram");
        assert_eq!(bn.min_model, "Qwen3 1.7B");
        assert!((bn.ram_required_gb - 3.3).abs() < 1e-6);
        assert!((bn.ram_available_gb - 2.8).abs() < 1e-6);
        assert!(bn.detail.contains("可用内存 2.8GB"));
        assert!(bn.vram_required_gb.is_none());
    }

    #[test]
    fn no_model_with_small_gpu_reports_ram_vram_bottleneck() {
        // 2GB dedicated GPU (below the 4GB VRAM route minimum) and 4GB RAM.
        let r = recommend(&hw(true, 2.0, 2.0, 4.0, 2.8), cfg());
        assert_eq!(r.status, "no_model");
        let bn = r.bottleneck.expect("no_model must carry a bottleneck");
        assert_eq!(bn.kind, "ram_vram");
        assert_eq!(bn.vram_total_gb, Some(2.0));
        assert!((bn.vram_required_gb.unwrap() - 4.0).abs() < 1e-6);
        assert!(bn.detail.contains("可用显存 2GB"));
        assert!(r.user_message.contains("显存更大的独立显卡"));
    }

    #[test]
    fn cpu_tiers_match_design_doc_matrix() {
        // 8GB -> 1.7B default, phi4-mini optional
        let r8 = recommend(&hw(false, 0.0, 0.0, 8.0, 6.0), cfg());
        assert_eq!(r8.status, "ok");
        assert_eq!(r8.default_model.as_deref(), Some("qwen3-1.7b"));
        assert_eq!(r8.optional_models, vec!["phi4-mini".to_string()]);

        // 16GB -> 4B default, 8B optional
        let r16 = recommend(&hw(false, 0.0, 0.0, 16.0, 12.0), cfg());
        assert_eq!(r16.default_model.as_deref(), Some("qwen3-4b"));
        assert_eq!(r16.optional_models, vec!["qwen3-8b".to_string()]);
        assert!(r16.warnings.iter().any(|w| w.contains("可选模型")));

        // 16GB with low cpu_tier -> default drops to 1.7B
        let mut low = hw(false, 0.0, 0.0, 16.0, 12.0);
        low.cpu_tier = "low".to_string();
        assert_eq!(recommend(&low, cfg()).default_model.as_deref(), Some("qwen3-1.7b"));

        // 32GB -> 8B default, 14B optional
        let r32 = recommend(&hw(false, 0.0, 0.0, 32.0, 24.0), cfg());
        assert_eq!(r32.default_model.as_deref(), Some("qwen3-8b"));
        assert_eq!(r32.optional_models, vec!["qwen3-14b".to_string()]);

        // 64GB -> 14B default, 30B-A3B optional
        let r64 = recommend(&hw(false, 0.0, 0.0, 64.0, 48.0), cfg());
        assert_eq!(r64.default_model.as_deref(), Some("qwen3-14b"));
        assert_eq!(r64.optional_models, vec!["qwen3-30b-a3b".to_string()]);
    }

    #[test]
    fn gpu_tiers_match_design_doc_matrix() {
        // 2GB GPU -> falls back to CPU route
        let r2 = recommend(&hw(true, 2.0, 2.0, 8.0, 6.0), cfg());
        assert_eq!(r2.route, "cpu");
        assert_eq!(r2.default_model.as_deref(), Some("qwen3-1.7b"));

        // 4GB GPU, 16GB RAM -> Qwen3 4B
        let r4 = recommend(&hw(true, 4.0, 4.0, 16.0, 12.0), cfg());
        assert_eq!(r4.route, "gpu");
        assert_eq!(r4.default_model.as_deref(), Some("qwen3-4b"));
        assert!(r4.optional_models.is_empty());

        // 8GB GPU, 16GB RAM -> 8B default
        let r8 = recommend(&hw(true, 8.0, 8.0, 16.0, 12.0), cfg());
        assert_eq!(r8.default_model.as_deref(), Some("qwen3-8b"));
        assert_eq!(r8.optional_models, vec!["qwen3-4b".to_string()]);

        // 12GB GPU, 32GB RAM -> 14B
        let r12 = recommend(&hw(true, 12.0, 12.0, 32.0, 24.0), cfg());
        assert_eq!(r12.default_model.as_deref(), Some("qwen3-14b"));
        assert_eq!(r12.optional_models, vec!["qwen3-8b".to_string()]);

        // 16GB GPU, 32GB RAM -> 14B default + 30B-A3B optional
        let r16 = recommend(&hw(true, 16.0, 16.0, 32.0, 24.0), cfg());
        assert_eq!(r16.default_model.as_deref(), Some("qwen3-14b"));
        assert_eq!(r16.optional_models, vec!["qwen3-30b-a3b".to_string()]);

        // 16GB GPU, 16GB RAM -> no 30B-A3B optional
        let r16low = recommend(&hw(true, 16.0, 16.0, 16.0, 12.0), cfg());
        assert_eq!(r16low.default_model.as_deref(), Some("qwen3-14b"));
        assert!(r16low.optional_models.is_empty());

        // 24GB GPU, 32GB RAM -> 32B
        let r24 = recommend(&hw(true, 24.0, 24.0, 32.0, 24.0), cfg());
        assert_eq!(r24.default_model.as_deref(), Some("qwen3-32b"));
    }

    #[test]
    fn gpu_free_vram_downgrades_to_smaller_model() {
        // 8GB GPU with only 6GB free: 8B needs 5.0 + 1.5 = 6.5 -> drop to 4B (needs 4.0).
        let h = hw(true, 8.0, 6.0, 16.0, 12.0);
        let r = recommend(&h, cfg());
        let resolved = resolve_loadable(&h, &r, cfg());
        assert_eq!(resolved.status, "ok");
        assert_eq!(resolved.route, "gpu");
        assert_eq!(resolved.default_model.as_deref(), Some("qwen3-4b"));
        assert_eq!(
            resolved.downgrade_chain,
            vec!["qwen3-4b".to_string(), "qwen3-1.7b".to_string()]
        );
        assert!(resolved.warnings.iter().any(|w| w.contains("偏紧")));

        // Enough free VRAM keeps the initial default.
        let h2 = hw(true, 8.0, 8.0, 16.0, 12.0);
        let r2 = recommend(&h2, cfg());
        let resolved2 = resolve_loadable(&h2, &r2, cfg());
        assert_eq!(resolved2.default_model.as_deref(), Some("qwen3-8b"));
    }

    #[test]
    fn gpu_route_falls_back_to_cpu_when_even_4b_cannot_fit() {
        // 24GB GPU but only 1GB free -> all GPU chain candidates fail -> CPU re-recommend.
        let h = hw(true, 24.0, 1.0, 32.0, 25.0);
        let r = recommend(&h, cfg());
        assert_eq!(r.route, "gpu");
        assert_eq!(r.default_model.as_deref(), Some("qwen3-32b"));
        let resolved = resolve_loadable(&h, &r, cfg());
        assert_eq!(resolved.status, "ok");
        assert_eq!(resolved.route, "cpu");
        assert_eq!(resolved.default_model.as_deref(), Some("qwen3-8b"));
        assert!(resolved.warnings.iter().any(|w| w.contains("回退到 CPU")));
    }

    #[test]
    fn cpu_route_downgrades_then_no_model_when_even_17b_cannot_fit() {
        // 16GB RAM, only 1GB available: 4B needs 4.5, 1.7B needs 3.3 -> both fail.
        let h = hw(false, 0.0, 0.0, 16.0, 1.0);
        let r = recommend(&h, cfg());
        assert_eq!(r.default_model.as_deref(), Some("qwen3-4b"));
        let resolved = resolve_loadable(&h, &r, cfg());
        assert_eq!(resolved.status, "no_model");
        assert_eq!(resolved.route, "cpu");
        assert!(resolved.user_message.contains("感谢您的下载和尝试"));
        assert!(resolved.bottleneck.is_some());

        // 16GB RAM with 6GB available: 4B needs 4.5 (ok) -> no downgrade.
        let h2 = hw(false, 0.0, 0.0, 16.0, 6.0);
        let r2 = recommend(&h2, cfg());
        assert_eq!(resolve_loadable(&h2, &r2, cfg()).default_model.as_deref(), Some("qwen3-4b"));

        // 8GB RAM with 3.0GB available: 1.7B needs 3.3 -> no_model.
        let h3 = hw(false, 0.0, 0.0, 8.0, 3.0);
        let r3 = recommend(&h3, cfg());
        assert_eq!(resolve_loadable(&h3, &r3, cfg()).status, "no_model");
    }

    #[test]
    fn optional_model_load_validation_is_independent() {
        let h = hw(false, 0.0, 0.0, 16.0, 5.0);
        // qwen3-8b needs 5.0 + 2.0 = 7.0 -> not loadable now, but default stays 4B.
        assert!(!optional_model_loadable(&h, "cpu", "qwen3-8b", cfg()));
        assert!(optional_model_loadable(&h, "cpu", "qwen3-4b", cfg()));
        let r = recommend(&h, cfg());
        assert_eq!(r.default_model.as_deref(), Some("qwen3-4b"));
    }

    #[test]
    fn recommendation_json_shape_is_stable() {
        let value = serde_json::to_value(recommend(&hw(true, 8.0, 8.0, 16.0, 12.0), cfg())).unwrap();
        let obj = value.as_object().unwrap();
        let mut keys: Vec<&str> = obj.keys().map(String::as_str).collect();
        keys.sort();
        assert_eq!(
            keys,
            vec![
                "bottleneck",
                "default_model",
                "downgrade_chain",
                "optional_models",
                "reason",
                "route",
                "status",
                "user_message",
                "warnings"
            ]
        );
        assert_eq!(obj["status"], "ok");
        assert_eq!(obj["route"], "gpu");
        assert_eq!(obj["default_model"], "qwen3-8b");
        assert!(obj["bottleneck"].is_null());
    }

    #[test]
    fn update_sources_order_skips_empty_and_dedupes() {
        assert_eq!(
            ordered_sources(None, "https://a", ""),
            vec![("github", "https://a".to_string())]
        );
        assert_eq!(
            ordered_sources(None, "https://a", "https://b")
                .into_iter()
                .map(|(name, _)| name)
                .collect::<Vec<_>>(),
            vec!["github", "gitee"]
        );
        assert_eq!(
            ordered_sources(Some("gitee"), "https://a", "https://b")
                .into_iter()
                .map(|(name, _)| name)
                .collect::<Vec<_>>(),
            vec!["gitee", "github"]
        );
        assert_eq!(ordered_sources(Some("github"), "https://a", "https://a").len(), 1);
        assert!(ordered_sources(None, "", "").is_empty());
    }

    #[test]
    fn hw_info_from_stats_uses_dashboard_sample_and_conservative_defaults() {
        let stats = HardwareStats {
            cpu_usage_percent: Some(10.0),
            memory_used_bytes: 4_000_000_000,
            memory_total_bytes: 16_000_000_000,
            gpu_available: true,
            gpu_name: Some("NVIDIA GeForce RTX 4060".to_string()),
            gpu_utilization_percent: Some(5.0),
            gpu_memory_used_bytes: Some(2_000_000_000),
            gpu_memory_total_bytes: Some(8_000_000_000),
            gpu_temperature_c: Some(40.0),
            sampled_at: Some("2026-12-21T00:00:00+08:00".to_string()),
        };
        let info = hw_info_from_stats(&stats);
        assert!(info.has_dedicated_gpu);
        assert!((info.vram_total_gb - 8.0).abs() < 1e-6);
        assert!((info.vram_free_gb - 6.0).abs() < 1e-6);
        assert!((info.ram_total_gb - 16.0).abs() < 1e-6);
        assert!((info.ram_available_gb - 12.0).abs() < 1e-6);

        // Byte-based conversion with conservative no-GPU values (independent of the host GPU).
        let no_gpu = hw_info_from_bytes(false, 0, 0, 16_000_000_000, 11_200_000_000, "low");
        assert!(!no_gpu.has_dedicated_gpu);
        assert_eq!(no_gpu.vram_total_gb, 0.0);
        assert!((no_gpu.ram_total_gb - 16.0).abs() < 1e-6);
        assert!((no_gpu.ram_available_gb - 11.2).abs() < 1e-6);
        assert_eq!(no_gpu.cpu_tier, "low");
    }

    #[test]
    fn cpu_tier_mapping_is_conservative() {
        assert_eq!(cpu_tier_from_cores(2), "low");
        assert_eq!(cpu_tier_from_cores(4), "low");
        assert_eq!(cpu_tier_from_cores(8), "normal");
        assert_eq!(cpu_tier_from_cores(0), "normal");
    }

    #[test]
    fn invalid_local_cache_falls_back_to_bundled() {
        let tmp = std::env::temp_dir().join(format!("llamavalet-rec-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let path = tmp.join("model-recommendation.json");
        fs::write(&path, "{ not json }").unwrap();
        let lib = load_library(&path);
        assert_eq!(lib.source, "bundled");
        assert_eq!(lib.config.catalog.len(), 7);
        let _ = fs::remove_dir_all(&tmp);
    }
}

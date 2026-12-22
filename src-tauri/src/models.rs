use std::path::Path;
use std::sync::OnceLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::config::Config;
use crate::util::now_rfc3339_local;

fn default_true() -> bool {
    true
}

/// `n_gpu_layers = -1` means "do not pass `--n-gpu-layers`; let llama.cpp decide (auto)".
pub const AUTO_N_GPU_LAYERS: i64 = -1;
/// `--n-cpu-moe 999` keeps the MoE expert weights of every layer on CPU.
pub const CPU_MOE_ALL_LAYERS: u32 = 999;
/// Maximum total length (in characters) accepted for custom launch arguments.
pub const MAX_EXTRA_ARGS_CHARS: usize = 4096;

/// Model entry persisted in `models.json` (design doc §5.2, extended with agent-config flags from §7.2).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ModelEntry {
    pub id: String,
    pub name: String,
    pub files: Vec<String>,
    pub primary_file: String,
    pub shard_count: u32,
    pub size_bytes: u64,
    #[serde(default)]
    pub quantization: Option<String>,
    /// GGUF `general.architecture` (e.g. `qwen4exp`, `qwen2`); `None` for legacy entries not yet inspected.
    #[serde(default)]
    pub architecture: Option<String>,
    /// Whether the GGUF uses a Mixture-of-Experts feed-forward layout.
    #[serde(default)]
    pub is_moe: bool,
    /// GGUF `{arch}.expert_count` when present.
    #[serde(default)]
    pub expert_count: Option<u32>,
    pub ctx_size: u32,
    /// When true, the launch context is auto-sized from model metadata + current free VRAM/RAM.
    /// `ctx_size` then stores the last resolved/fallback value (and is used when auto is off).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ctx_size_auto: Option<bool>,
    /// GGUF `{arch}.context_length` (training context cap, disk-derived).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_context: Option<u32>,
    /// GGUF `{arch}.block_count` (disk-derived; used to estimate partial GPU offload).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub block_count: Option<u32>,
    /// Estimated f16 KV-cache bytes per token (disk-derived from GGUF attention metadata).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kv_bytes_per_token: Option<u64>,
    pub n_predict: i64,
    pub n_gpu_layers: i64,
    #[serde(default)]
    pub extra_args: Vec<String>,
    #[serde(default)]
    pub supports_embeddings: bool,
    #[serde(default = "default_true")]
    pub supports_tools: bool,
    #[serde(default = "default_true")]
    pub supports_chat: bool,
    #[serde(default = "default_true")]
    pub supports_completion: bool,
    #[serde(default = "default_true")]
    pub recommended: bool,
    #[serde(default)]
    pub display_name: Option<String>,
    pub added_at: String,
}

/// `models.json` file envelope.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ModelsFile {
    #[serde(default)]
    pub models: Vec<ModelEntry>,
}

/// Shard metadata parsed from names like `a-00001-of-00003.gguf`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShardInfo {
    /// Group base name, e.g. `a` or `Qwen2.5-7B-Q4_K_M`.
    pub group: String,
    /// 1-based shard index.
    pub index: u32,
    /// Declared total shard count.
    pub total: u32,
}

fn shard_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)^(.+?)[-_](\d{5})[-_](?:of|0f)[-_](\d{5})\.gguf$").expect("valid shard regex")
    })
}

fn quant_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(Q\d+_K(?:_[SML])?|Q\d+_\d|F16|BF16|F32|IQ\d+_\w+)").expect("valid quant regex")
    })
}

fn param_count_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(?:^|[-_\s(x])(\d+(?:\.\d+)?[BM])(?:[-_.\s)]|$)").expect("valid param-count regex")
    })
}

/// Parse shard info from a `.gguf` file name (ignores `of` vs `0f` typo).
pub fn parse_shard(file_name: &str) -> Option<ShardInfo> {
    let caps = shard_regex().captures(file_name)?;
    let group = caps.get(1)?.as_str().to_string();
    let index: u32 = caps.get(2)?.as_str().parse().ok()?;
    let total: u32 = caps.get(3)?.as_str().parse().ok()?;
    if group.trim().is_empty() || index == 0 || total == 0 {
        return None;
    }
    Some(ShardInfo { group, index, total })
}

/// Default model name for a file: shard group base name, or the file stem.
pub fn default_name_from_file(file_name: &str) -> String {
    if let Some(info) = parse_shard(file_name) {
        return info.group;
    }
    let stem = file_name
        .strip_suffix(".gguf")
        .or_else(|| file_name.strip_suffix(".GGUF"))
        .unwrap_or(file_name);
    stem.to_string()
}

/// Parse quantization tag from a model/file name, normalized to uppercase (`Q4_K_M`).
pub fn parse_quantization(name: &str) -> Option<String> {
    quant_regex().find(name).map(|m| m.as_str().to_ascii_uppercase())
}

/// Quantization tag parsed from a model file path's file name (disk-derived metadata).
pub fn quantization_from_file(path: &str) -> Option<String> {
    Path::new(path)
        .file_name()
        .and_then(|f| f.to_str())
        .and_then(parse_quantization)
}

/// Parse parameter count (e.g. `7B`, `1.5B`, `32B`) from a model/file name.
pub fn parse_param_count(name: &str) -> Option<String> {
    param_count_regex()
        .captures(name)
        .map(|c| c[1].to_ascii_uppercase())
}

impl ModelEntry {
    /// Create a new model entry from scanned files, filling default parameters from config.
    pub fn from_files(
        name: String,
        primary_file: String,
        files: Vec<String>,
        size_bytes: u64,
        config: &Config,
    ) -> Self {
        // `quantization` is disk-derived: the GGUF file name wins over the editable model name.
        let quant = quantization_from_file(&primary_file).or_else(|| parse_quantization(&name));
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            name,
            shard_count: files.len() as u32,
            files,
            primary_file,
            size_bytes,
            quantization: quant,
            architecture: None,
            is_moe: false,
            expert_count: None,
            ctx_size: config.default_ctx_size,
            ctx_size_auto: Some(true),
            native_context: None,
            block_count: None,
            kv_bytes_per_token: None,
            n_predict: config.default_n_predict,
            n_gpu_layers: config.default_n_gpu_layers,
            extra_args: Vec::new(),
            supports_embeddings: false,
            supports_tools: true,
            supports_chat: true,
            supports_completion: true,
            recommended: true,
            display_name: None,
            added_at: now_rfc3339_local(),
        }
    }

    /// Display name used by the agent config API (§7.2): `Qwen2.5-7B-Instruct (Q4_K_M)`.
    pub fn effective_display_name(&self) -> String {
        if let Some(custom) = &self.display_name {
            let trimmed = custom.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
        if let Some(q) = &self.quantization {
            let lower = self.name.to_ascii_lowercase();
            let q_lower = q.to_ascii_lowercase();
            for sep in ['-', '_'] {
                let suffix = format!("{sep}{q_lower}");
                if lower.ends_with(&suffix) && self.name.len() > suffix.len() {
                    let base = &self.name[..self.name.len() - suffix.len()];
                    return format!("{base} ({q})");
                }
            }
        }
        self.name.clone()
    }

    /// Recompute disk-derived metadata from `primary_file`. The model `name` is just an
    /// editable identifier, so renaming it must never leave quantization/parameter count stale.
    pub fn refresh_derived_metadata(&mut self) {
        self.quantization = quantization_from_file(&self.primary_file);
    }

    /// Fill GGUF-derived context/KV fields from metadata.
    pub fn apply_gguf_meta(&mut self, meta: &crate::gguf::GgufMeta) {
        self.architecture = meta.architecture.clone();
        self.is_moe = meta.is_moe();
        self.expert_count = meta.expert_count;
        self.block_count = meta.block_count;
        self.native_context = meta.context_length;
        self.kv_bytes_per_token = meta.kv_bytes_per_token();
    }

    /// Whether context length is managed automatically.
    pub fn ctx_size_auto_enabled(&self) -> bool {
        self.ctx_size_auto.unwrap_or(false)
    }

    /// Parameter count parsed from the primary file name first (disk-derived), then model name.
    pub fn parameter_count(&self) -> Option<String> {
        Path::new(&self.primary_file)
            .file_name()
            .and_then(|f| f.to_str())
            .and_then(parse_param_count)
            .or_else(|| parse_param_count(&self.name))
    }
}

/// Trim, drop empty entries and validate custom launch arguments.
///
/// Shared by model saving (`update_model`) and process startup so a value that can be saved
/// is always launchable: control characters are rejected and the total length is capped.
pub fn validate_extra_args(args: &[String]) -> Result<Vec<String>, String> {
    let mut cleaned = Vec::with_capacity(args.len());
    let mut total_chars = 0usize;
    for raw in args {
        let arg = raw.trim();
        if arg.is_empty() {
            continue;
        }
        if arg.chars().any(|c| c.is_control()) {
            return Err("自定义参数不能包含控制字符".to_string());
        }
        total_chars += arg.chars().count();
        if total_chars > MAX_EXTRA_ARGS_CHARS {
            return Err(format!(
                "自定义参数总长度不能超过 {MAX_EXTRA_ARGS_CHARS} 个字符"
            ));
        }
        cleaned.push(arg.to_string());
    }
    Ok(cleaned)
}

/// Whether any extra argument already configures MoE-on-CPU placement.
pub fn extra_args_has_cpu_moe(args: &[String]) -> bool {
    args.iter().any(|raw| {
        let arg = raw.trim().to_ascii_lowercase();
        arg == "-cmoe"
            || arg == "--cpu-moe"
            || arg == "-ncmoe"
            || arg == "--n-cpu-moe"
            || arg.starts_with("--n-cpu-moe=")
            || arg.starts_with("-ncmoe=")
            || arg.starts_with("--cpu-moe=")
    })
}

/// Whether `model` is a MoE model whose weights are larger than the available VRAM.
pub fn moe_exceeds_vram(model: &ModelEntry, vram_total_bytes: Option<u64>) -> bool {
    model.is_moe && vram_total_bytes.is_some_and(|vram| model.size_bytes > vram)
}

/// Apply the default launch rule for large MoE models:
/// if the model is MoE and larger than total VRAM, and the user has not customized the GPU-layer
/// count (still the `999` default) nor configured MoE-on-CPU placement themselves, switch the
/// default from `--n-gpu-layers 999` to `--n-cpu-moe 999` (and omit `--n-gpu-layers`).
/// Returns `true` when the entry was modified.
pub fn apply_moe_defaults(model: &mut ModelEntry, vram_total_bytes: Option<u64>) -> bool {
    if !moe_exceeds_vram(model, vram_total_bytes) {
        return false;
    }
    if extra_args_has_cpu_moe(&model.extra_args) {
        return false;
    }
    // Only rewrite the untouched default (`999`); explicit user choices are respected.
    if model.n_gpu_layers < 999 {
        return false;
    }
    model.n_gpu_layers = AUTO_N_GPU_LAYERS;
    model.extra_args.push("--n-cpu-moe".to_string());
    model.extra_args.push(CPU_MOE_ALL_LAYERS.to_string());
    true
}

/// Make `desired` unique among `taken` (case-insensitive) by appending ` (2)`, ` (3)`, …
pub fn unique_name(desired: &str, taken: &[String]) -> String {
    let exists = |candidate: &str| taken.iter().any(|t| t.eq_ignore_ascii_case(candidate));
    if !exists(desired) {
        return desired.to_string();
    }
    for n in 2..10_000 {
        let candidate = format!("{desired} ({n})");
        if !exists(&candidate) {
            return candidate;
        }
    }
    format!("{desired} ({})", uuid::Uuid::new_v4())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_shards_variants() {
        let s = parse_shard("Qwen2.5-7B-Q4_K_M-00001-of-00003.gguf").unwrap();
        assert_eq!(s.group, "Qwen2.5-7B-Q4_K_M");
        assert_eq!((s.index, s.total), (1, 3));

        // lowercase + "0f" typo variant
        let s = parse_shard("a-00002-0f-00003.gguf").unwrap();
        assert_eq!(s.group, "a");
        assert_eq!((s.index, s.total), (2, 3));

        let s = parse_shard("llama-00010_OF-00010.GGUF").unwrap();
        assert_eq!(s.group, "llama");
        assert_eq!((s.index, s.total), (10, 10));

        assert!(parse_shard("plain.gguf").is_none());
        assert!(parse_shard("plain.gguf.gguf").is_none());
        assert!(parse_shard("a-00000-of-00002.gguf").is_none());
    }

    #[test]
    fn default_name_rules() {
        assert_eq!(default_name_from_file("Qwen2.5-7B-Instruct-Q4_K_M.gguf"), "Qwen2.5-7B-Instruct-Q4_K_M");
        assert_eq!(default_name_from_file("a-00001-of-00003.gguf"), "a");
        assert_eq!(default_name_from_file("MyModel.GGUF"), "MyModel");
    }

    #[test]
    fn parses_quantization() {
        assert_eq!(parse_quantization("Qwen2.5-7B-Instruct-Q4_K_M").as_deref(), Some("Q4_K_M"));
        assert_eq!(parse_quantization("model-q8_0.gguf").as_deref(), Some("Q8_0"));
        assert_eq!(parse_quantization("Llama-3-8B-Q6_K").as_deref(), Some("Q6_K"));
        assert_eq!(parse_quantization("Llama-3-8B-Q5_K_S").as_deref(), Some("Q5_K_S"));
        assert_eq!(parse_quantization("phi-3-F16").as_deref(), Some("F16"));
        assert_eq!(parse_quantization("model-bf16").as_deref(), Some("BF16"));
        assert_eq!(parse_quantization("model-IQ4_XS").as_deref(), Some("IQ4_XS"));
        assert_eq!(parse_quantization("model-Q3_K_L").as_deref(), Some("Q3_K_L"));
        assert_eq!(parse_quantization("unknown-model"), None);
    }

    #[test]
    fn parses_param_count() {
        assert_eq!(parse_param_count("Qwen2.5-7B-Instruct-Q4_K_M").as_deref(), Some("7B"));
        assert_eq!(parse_param_count("Llama-3.1-8B").as_deref(), Some("8B"));
        assert_eq!(parse_param_count("model-1.5B-q4_k_m").as_deref(), Some("1.5B"));
        assert_eq!(parse_param_count("Qwen2.5-7B-Instruct").as_deref(), Some("7B"));
        assert_eq!(parse_param_count("Mixtral-8x7B-Instruct").as_deref(), Some("7B"));
        assert_eq!(parse_param_count("embeddinggemma-300M"), Some("300M".into()));
        assert_eq!(parse_param_count("plain-model-Q4_K_M"), None);
    }

    #[test]
    fn quantization_and_params_stay_disk_derived_after_rename() {
        let cfg = Config::default();
        let mut m = ModelEntry::from_files(
            "Foo-Q4_K_M".into(),
            "D:/m/Foo-7B-Q4_K_M.gguf".into(),
            vec!["D:/m/Foo-7B-Q4_K_M.gguf".into()],
            10,
            &cfg,
        );
        assert_eq!(m.quantization.as_deref(), Some("Q4_K_M"));
        assert_eq!(m.parameter_count().as_deref(), Some("7B"));

        // Renaming the entry (editable identifier) must not fake a different quantization/size.
        m.name = "Foo-F16-13B".into();
        m.refresh_derived_metadata();
        assert_eq!(m.quantization.as_deref(), Some("Q4_K_M"));
        assert_eq!(m.parameter_count().as_deref(), Some("7B"));
        assert_eq!(m.effective_display_name(), "Foo-F16-13B");

        // File without any quantization tag yields no quantization rather than the stale value.
        m.primary_file = "D:/m/mystery.gguf".into();
        m.refresh_derived_metadata();
        assert_eq!(m.quantization, None);
    }

    #[test]
    fn display_name_derivation() {
        let cfg = Config::default();
        let m = ModelEntry::from_files(
            "Qwen2.5-7B-Instruct-Q4_K_M".into(),
            "D:\\m\\Qwen2.5-7B-Instruct-Q4_K_M.gguf".into(),
            vec!["D:\\m\\Qwen2.5-7B-Instruct-Q4_K_M.gguf".into()],
            10,
            &cfg,
        );
        assert_eq!(m.effective_display_name(), "Qwen2.5-7B-Instruct (Q4_K_M)");
        assert_eq!(m.parameter_count().as_deref(), Some("7B"));

        let mut m2 = m.clone();
        m2.name = "custom-name".into();
        assert_eq!(m2.effective_display_name(), "custom-name");
        m2.display_name = Some("我的模型".into());
        assert_eq!(m2.effective_display_name(), "我的模型");
    }

    #[test]
    fn moe_defaults_switch_to_n_cpu_moe_when_larger_than_vram() {
        let cfg = Config::default();
        let mut m = ModelEntry::from_files(
            "Qwen4-35B-A3B".into(),
            "D:\\m\\q.gguf".into(),
            vec!["D:\\m\\q.gguf".into()],
            35 * 1024 * 1024 * 1024,
            &cfg,
        );
        m.is_moe = true;
        m.architecture = Some("qwen4exp".into());
        m.expert_count = Some(256);
        assert_eq!(m.n_gpu_layers, 999);
        assert!(m.extra_args.is_empty());

        // 16 GiB VRAM < 35 GiB model → switch to --n-cpu-moe 999, auto ngl
        assert!(apply_moe_defaults(&mut m, Some(16 * 1024 * 1024 * 1024)));
        assert_eq!(m.n_gpu_layers, AUTO_N_GPU_LAYERS);
        assert_eq!(m.extra_args, vec!["--n-cpu-moe".to_string(), "999".to_string()]);
        // Idempotent.
        assert!(!apply_moe_defaults(&mut m, Some(16 * 1024 * 1024 * 1024)));

        // Same model fits in a 48 GiB GPU → untouched.
        let mut fits = ModelEntry::from_files("m".into(), "D:\\m\\m.gguf".into(), vec![], 12 * 1024 * 1024 * 1024, &cfg);
        fits.is_moe = true;
        assert!(!apply_moe_defaults(&mut fits, Some(16 * 1024 * 1024 * 1024)));
        assert_eq!(fits.n_gpu_layers, 999);
        assert!(fits.extra_args.is_empty());

        // Dense model larger than VRAM → untouched.
        let mut dense = ModelEntry::from_files("d".into(), "D:\\m\\d.gguf".into(), vec![], 35 * 1024 * 1024 * 1024, &cfg);
        dense.is_moe = false;
        assert!(!apply_moe_defaults(&mut dense, Some(16 * 1024 * 1024 * 1024)));
        assert_eq!(dense.n_gpu_layers, 999);

        // User already configured MoE-on-CPU → untouched.
        let mut custom = ModelEntry::from_files("c".into(), "D:\\m\\c.gguf".into(), vec![], 35 * 1024 * 1024 * 1024, &cfg);
        custom.is_moe = true;
        custom.extra_args = vec!["--n-cpu-moe=20".into()];
        assert!(!apply_moe_defaults(&mut custom, Some(16 * 1024 * 1024 * 1024)));
        assert_eq!(custom.n_gpu_layers, 999);

        // User picked a custom layer count → untouched.
        let mut layers = ModelEntry::from_files("l".into(), "D:\\m\\l.gguf".into(), vec![], 35 * 1024 * 1024 * 1024, &cfg);
        layers.is_moe = true;
        layers.n_gpu_layers = 20;
        assert!(!apply_moe_defaults(&mut layers, Some(16 * 1024 * 1024 * 1024)));
        assert!(layers.extra_args.is_empty());

        // Unknown VRAM → untouched.
        let mut unknown = ModelEntry::from_files("u".into(), "D:\\m\\u.gguf".into(), vec![], 35 * 1024 * 1024 * 1024, &cfg);
        unknown.is_moe = true;
        assert!(!apply_moe_defaults(&mut unknown, None));
        assert_eq!(unknown.n_gpu_layers, 999);
    }

    #[test]
    fn validates_extra_args() {
        assert_eq!(
            validate_extra_args(&["  --threads  ".into(), "".into(), " 8 ".into()]).unwrap(),
            vec!["--threads".to_string(), "8".to_string()]
        );
        assert_eq!(validate_extra_args(&[]).unwrap(), Vec::<String>::new());
        let err = validate_extra_args(&["--chat-template".into(), "a\nb".into()]).unwrap_err();
        assert!(err.contains("控制字符"));
        let long = "x".repeat(MAX_EXTRA_ARGS_CHARS + 1);
        assert!(validate_extra_args(&[long]).unwrap_err().contains("总长度"));
        // Exactly at the limit is accepted.
        let ok = "x".repeat(MAX_EXTRA_ARGS_CHARS);
        assert_eq!(validate_extra_args(&[ok]).unwrap().len(), 1);
    }

    #[test]
    fn detects_cpu_moe_arguments() {
        assert!(extra_args_has_cpu_moe(&["--n-cpu-moe".into(), "30".into()]));
        assert!(extra_args_has_cpu_moe(&["--n-cpu-moe=30".into()]));
        assert!(extra_args_has_cpu_moe(&["-cmoe".into()]));
        assert!(extra_args_has_cpu_moe(&["-NCMOE=12".into()]));
        assert!(!extra_args_has_cpu_moe(&["--n-cpu-ffn".into(), "20".into()]));
        assert!(!extra_args_has_cpu_moe(&["--threads".into(), "8".into()]));
    }

    #[test]
    fn unique_name_suffixes() {
        let taken = vec!["A".to_string(), "a (2)".to_string()];
        assert_eq!(unique_name("a", &taken), "a (3)");
        assert_eq!(unique_name("B", &taken), "B");
    }
}

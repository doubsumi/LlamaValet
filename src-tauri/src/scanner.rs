use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use rayon::prelude::*;
use serde::Serialize;

use crate::config::Config;
use crate::models::{default_name_from_file, parse_quantization, parse_shard, unique_name, ModelEntry};
use crate::util::{clean_path_string, path_key};

/// GGUF files smaller than this are ignored (real model weights are always larger).
pub const MIN_GGUF_SIZE_BYTES: u64 = 1024 * 1024;

/// Directory names that are pruned during every scan (case-insensitive).
/// See design doc §6.2.
pub const SKIP_DIR_NAMES: &[&str] = &[
    "windows",
    "program files",
    "program files (x86)",
    "programdata",
    "$recycle.bin",
    "system volume information",
    "recovery",
    "node_modules",
    ".git",
    ".svn",
    ".hg",
    ".venv",
    "venv",
    "__pycache__",
    ".cache",
    ".npm",
    ".cargo",
    ".rustup",
    "onedrivetemp",
    "msocache",
    "winsxs",
    "$windows.~bt",
    "$windows.~ws",
    "perflogs",
];

const PROGRESS_INTERVAL: Duration = Duration::from_millis(120);

/// Progress payload pushed to the frontend during a scan.
#[derive(Debug, Clone, Serialize, Default, PartialEq)]
pub struct ScanProgress {
    pub scanned_files: u64,
    pub found_ggufs: u64,
    pub current_dir: String,
}

/// Result summary of one scan run.
#[derive(Debug, Clone, Serialize, Default, PartialEq)]
pub struct ScanSummary {
    pub scanned_files: u64,
    pub found_ggufs: u64,
    pub models_added: usize,
    pub models_updated: usize,
    pub total_models: usize,
    pub duration_ms: u64,
    pub roots: Vec<String>,
}

/// A model reconstructed from one or more GGUF files on disk (before merging into models.json).
#[derive(Debug, Clone, Serialize, Default, PartialEq)]
pub struct ScannedModel {
    pub name_hint: String,
    pub primary_file: String,
    pub files: Vec<String>,
    pub size_bytes: u64,
    pub shard_count: u32,
    pub quantization: Option<String>,
    /// GGUF `general.architecture` read from the primary shard's metadata header.
    pub architecture: Option<String>,
    /// Whether the primary shard declares Mixture-of-Experts metadata.
    pub is_moe: bool,
    /// GGUF `{arch}.expert_count` when declared.
    pub expert_count: Option<u32>,
    /// GGUF `{arch}.block_count`.
    pub block_count: Option<u32>,
    /// GGUF `{arch}.context_length`.
    pub native_context: Option<u32>,
    /// Estimated f16 KV cache bytes per token from GGUF attention metadata.
    pub kv_bytes_per_token: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum GgufReject {
    TooSmall,
    Unreadable,
    BadMagic,
}

struct Candidate {
    path: PathBuf,
    size: u64,
}

struct ScanCtx<'a> {
    scanned_files: AtomicU64,
    candidates: Mutex<Vec<Candidate>>,
    last_emit: Mutex<Instant>,
    emit: &'a (dyn Fn(ScanProgress) + Sync),
}

impl<'a> ScanCtx<'a> {
    fn new(emit: &'a (dyn Fn(ScanProgress) + Sync)) -> Self {
        Self {
            scanned_files: AtomicU64::new(0),
            candidates: Mutex::new(Vec::new()),
            last_emit: Mutex::new(Instant::now() - PROGRESS_INTERVAL),
            emit,
        }
    }

    fn maybe_emit(&self, dir: &Path) {
        let mut last = match self.last_emit.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        if last.elapsed() < PROGRESS_INTERVAL {
            return;
        }
        *last = Instant::now();
        let found = self.candidates.lock().map(|c| c.len() as u64).unwrap_or(0);
        (self.emit)(ScanProgress {
            scanned_files: self.scanned_files.load(Ordering::Relaxed),
            found_ggufs: found,
            current_dir: dir.to_string_lossy().to_string(),
        });
    }
}

/// Should this directory be pruned from the walk?
pub fn should_skip_dir(name: &str, full_path: &Path) -> bool {
    let lower = name.to_ascii_lowercase();
    if SKIP_DIR_NAMES.contains(&lower.as_str()) {
        return true;
    }
    // `AppData\Local\Temp` (and anything below it) is pruned by path fragment.
    if lower == "temp" {
        let path = full_path.to_string_lossy().replace('/', "\\").to_ascii_lowercase();
        if path.contains("\\appdata\\local\\temp") {
            return true;
        }
    }
    false
}

fn has_gguf_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("gguf"))
        .unwrap_or(false)
}

/// Validate the first 8 bytes of a GGUF file. Returns the format version on success.
pub fn parse_gguf_header(bytes: &[u8; 8]) -> Option<u32> {
    if &bytes[0..4] != b"GGUF" {
        return None;
    }
    let version = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
    if (1..=3).contains(&version) {
        Some(version)
    } else {
        None
    }
}

fn check_gguf_file(path: &Path, size: u64) -> Result<u32, GgufReject> {
    if size < MIN_GGUF_SIZE_BYTES {
        return Err(GgufReject::TooSmall);
    }
    let mut file = File::open(path).map_err(|_| GgufReject::Unreadable)?;
    let mut header = [0u8; 8];
    file.read_exact(&mut header).map_err(|_| GgufReject::Unreadable)?;
    parse_gguf_header(&header).ok_or(GgufReject::BadMagic)
}

fn visit_dir(dir: &Path, ctx: &ScanCtx) {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(_) => return,
    };

    let mut subdirs: Vec<PathBuf> = Vec::new();
    let mut local: Vec<Candidate> = Vec::new();
    let mut file_count: u64 = 0;

    for entry in entries.flatten() {
        let file_type = match entry.file_type() {
            Ok(t) => t,
            Err(_) => continue,
        };
        if file_type.is_symlink() {
            // Skips symlinks and NTFS junctions, avoiding cycles and duplicate trees.
            continue;
        }
        if file_type.is_dir() {
            let child = entry.path();
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if !should_skip_dir(&name, &child) {
                subdirs.push(child);
            }
        } else if file_type.is_file() {
            file_count += 1;
            let path = entry.path();
            if has_gguf_extension(&path) {
                let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
                local.push(Candidate { path, size });
            }
        }
    }

    if file_count > 0 {
        ctx.scanned_files.fetch_add(file_count, Ordering::Relaxed);
    }
    if !local.is_empty() {
        if let Ok(mut guard) = ctx.candidates.lock() {
            guard.extend(local);
        }
    }
    ctx.maybe_emit(dir);

    if !subdirs.is_empty() {
        subdirs.into_par_iter().for_each(|d| visit_dir(&d, ctx));
    }
}

/// All existing drive roots (`C:\`, `D:\`, …). Used by the "全盘扫描" action.
pub fn list_drive_roots() -> Vec<PathBuf> {
    (b'A'..=b'Z')
        .map(|c| PathBuf::from(format!("{}:\\", c as char)))
        .filter(|p| p.exists())
        .collect()
}

struct RawScan {
    scanned_files: u64,
    valid: Vec<Candidate>,
}

fn walk_and_validate(roots: &[PathBuf], emit: &(dyn Fn(ScanProgress) + Sync)) -> RawScan {
    let ctx = ScanCtx::new(emit);
    roots.par_iter().for_each(|root| {
        if root.is_dir() {
            visit_dir(root, &ctx);
        }
    });

    let mut candidates = match ctx.candidates.lock() {
        Ok(mut guard) => std::mem::take(&mut *guard),
        Err(poisoned) => std::mem::take(&mut *poisoned.into_inner()),
    };
    candidates.sort_by_key(|c| path_key(&c.path));
    candidates.dedup_by_key(|c| path_key(&c.path));

    let valid: Vec<Candidate> = candidates
        .into_par_iter()
        .filter(|c| match check_gguf_file(&c.path, c.size) {
            Ok(_) => true,
            Err(GgufReject::BadMagic) => {
                log::warn!("跳过非 GGUF 文件: {}", c.path.display());
                false
            }
            Err(_) => false,
        })
        .collect();

    RawScan {
        scanned_files: ctx.scanned_files.load(Ordering::Relaxed),
        valid,
    }
}

/// Group validated GGUF files into logical models (shards merged by base name).
pub fn group_files(files: &[(PathBuf, u64)]) -> Vec<ScannedModel> {
    struct Group {
        base_name: String,
        entries: Vec<(u32, u32, PathBuf, u64)>, // (index, declared_total, path, size)
    }

    let mut groups: HashMap<String, Group> = HashMap::new();
    for (path, size) in files {
        let file_name = match path.file_name().and_then(|n| n.to_str()) {
            Some(name) => name,
            None => continue,
        };
        let parent_key = path
            .parent()
            .map(path_key)
            .unwrap_or_default();
        if let Some(info) = parse_shard(file_name) {
            let key = format!("shard\x1f{parent_key}\x1f{}", info.group.to_lowercase());
            groups
                .entry(key)
                .or_insert_with(|| Group {
                    base_name: info.group.clone(),
                    entries: Vec::new(),
                })
                .entries
                .push((info.index, info.total, path.clone(), *size));
        } else {
            let key = format!("file\x1f{}", path_key(path));
            groups.entry(key).or_insert_with(|| Group {
                base_name: default_name_from_file(file_name),
                entries: Vec::new(),
            })
            .entries
            .push((1, 1, path.clone(), *size));
        }
    }

    let mut models: Vec<ScannedModel> = groups
        .into_values()
        .filter_map(|mut group| {
            group.entries.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| path_key(&a.2).cmp(&path_key(&b.2))));
            let primary = group.entries.first()?.2.clone();
            let quantization = parse_quantization(&group.base_name).or_else(|| {
                primary
                    .file_name()
                    .and_then(|n| n.to_str())
                    .and_then(parse_quantization)
            });
            let meta = crate::gguf::read_meta(&primary);
            Some(ScannedModel {
                name_hint: group.base_name,
                primary_file: clean_path_string(&primary.to_string_lossy()),
                files: group
                    .entries
                    .iter()
                    .map(|(_, _, p, _)| clean_path_string(&p.to_string_lossy()))
                    .collect(),
                size_bytes: group.entries.iter().map(|(_, _, _, s)| *s).sum(),
                shard_count: group.entries.len() as u32,
                quantization,
                architecture: meta.as_ref().and_then(|m| m.architecture.clone()),
                is_moe: meta.as_ref().map(|m| m.is_moe()).unwrap_or(false),
                expert_count: meta.as_ref().and_then(|m| m.expert_count),
                block_count: meta.as_ref().and_then(|m| m.block_count),
                native_context: meta.as_ref().and_then(|m| m.context_length),
                kv_bytes_per_token: meta.as_ref().and_then(|m| m.kv_bytes_per_token()),
            })
        })
        .collect();
    models.sort_by_key(|m| path_key(Path::new(&m.primary_file)));
    models
}

pub struct ScanOutcome {
    pub models: Vec<ScannedModel>,
    pub scanned_files: u64,
    pub found_ggufs: u64,
    pub duration_ms: u64,
}

/// Full scan: walk → validate headers → group shards.
pub fn scan_roots(roots: &[PathBuf], emit: &(dyn Fn(ScanProgress) + Sync)) -> ScanOutcome {
    let started = Instant::now();
    let raw = walk_and_validate(roots, emit);
    let found_ggufs = raw.valid.len() as u64;
    (emit)(ScanProgress {
        scanned_files: raw.scanned_files,
        found_ggufs,
        current_dir: String::new(),
    });
    let pairs: Vec<(PathBuf, u64)> = raw.valid.into_iter().map(|c| (c.path, c.size)).collect();
    let models = group_files(&pairs);
    ScanOutcome {
        models,
        scanned_files: raw.scanned_files,
        found_ggufs,
        duration_ms: started.elapsed().as_millis() as u64,
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct MergeOutcome {
    pub added: usize,
    pub updated: usize,
}

/// Merge scanned models into the persisted list.
/// Existing entries are matched by `primary_file`: user-defined names/params are preserved,
/// disk-derived fields (files, size, shard count, quantization, GGUF architecture metadata) are refreshed.
pub fn merge_scanned(existing: &mut Vec<ModelEntry>, scanned: Vec<ScannedModel>, config: &Config) -> MergeOutcome {
    let vram = if scanned.iter().any(|s| s.is_moe) {
        crate::gpu::vram_total_bytes()
    } else {
        None
    };
    merge_scanned_with_vram(existing, scanned, config, vram)
}

/// Same as [`merge_scanned`] with an explicit VRAM size (used by tests and callers that already know it).
pub fn merge_scanned_with_vram(
    existing: &mut Vec<ModelEntry>,
    scanned: Vec<ScannedModel>,
    config: &Config,
    vram_total_bytes: Option<u64>,
) -> MergeOutcome {
    let mut by_primary: HashMap<String, usize> = existing
        .iter()
        .enumerate()
        .map(|(i, m)| (path_key(Path::new(&m.primary_file)), i))
        .collect();
    let mut taken: Vec<String> = existing.iter().map(|m| m.name.clone()).collect();
    let mut outcome = MergeOutcome::default();

    for item in scanned {
        let key = path_key(Path::new(&item.primary_file));
        if let Some(&idx) = by_primary.get(&key) {
            let model = &mut existing[idx];
            let meta_changed = model.architecture != item.architecture
                || model.is_moe != item.is_moe
                || model.expert_count != item.expert_count;
            model.files = item.files;
            model.primary_file = item.primary_file;
            model.shard_count = item.shard_count;
            model.size_bytes = item.size_bytes;
            if item.quantization.is_some() {
                model.quantization = item.quantization;
            }
            model.architecture = item.architecture;
            model.is_moe = item.is_moe;
            model.expert_count = item.expert_count;
            model.block_count = item.block_count;
            model.native_context = item.native_context;
            model.kv_bytes_per_token = item.kv_bytes_per_token;
            if meta_changed {
                crate::models::apply_moe_defaults(model, vram_total_bytes);
            }
            outcome.updated += 1;
        } else {
            let name = unique_name(&item.name_hint, &taken);
            taken.push(name.clone());
            let mut entry = ModelEntry::from_files(
                name,
                item.primary_file,
                item.files,
                item.size_bytes,
                config,
            );
            entry.quantization = item.quantization;
            entry.architecture = item.architecture;
            entry.is_moe = item.is_moe;
            entry.expert_count = item.expert_count;
            entry.block_count = item.block_count;
            entry.native_context = item.native_context;
            entry.kv_bytes_per_token = item.kv_bytes_per_token;
            crate::models::apply_moe_defaults(&mut entry, vram_total_bytes);
            let idx = existing.len();
            by_primary.insert(key, idx);
            existing.push(entry);
            outcome.added += 1;
        }
    }
    outcome
}

/// Import a single manually-chosen GGUF file (shard siblings in the same directory are picked up automatically).
pub fn import_single_file(path: &Path) -> Result<ScannedModel, String> {
    if !path.is_file() {
        return Err(format!("文件不存在: {}", path.display()));
    }
    if !has_gguf_extension(path) {
        return Err("仅支持 .gguf 文件".into());
    }
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "无效的文件名".to_string())?;
    let size = fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    match check_gguf_file(path, size) {
        Ok(_) => {}
        Err(GgufReject::TooSmall) => return Err("文件小于 1 MiB，不是有效的 GGUF 模型".into()),
        Err(GgufReject::BadMagic) => return Err("文件头不是有效的 GGUF（magic/version 校验失败）".into()),
        Err(GgufReject::Unreadable) => return Err("无法读取文件".into()),
    }

    let mut files: Vec<(PathBuf, u64)> = vec![(path.to_path_buf(), size)];
    if let Some(info) = parse_shard(file_name) {
        let parent = path.parent().unwrap_or_else(|| Path::new("."));
        if let Ok(entries) = fs::read_dir(parent) {
            for entry in entries.flatten() {
                let p = entry.path();
                if !p.is_file() || path_key(&p) == path_key(path) || !has_gguf_extension(&p) {
                    continue;
                }
                let name = match p.file_name().and_then(|n| n.to_str()) {
                    Some(n) => n,
                    None => continue,
                };
                if let Some(sibling) = parse_shard(name) {
                    if sibling.group.eq_ignore_ascii_case(&info.group) && sibling.total == info.total {
                        let s = entry.metadata().map(|m| m.len()).unwrap_or(0);
                        files.push((p, s));
                    }
                }
            }
        }
    }

    let mut models = group_files(&files);
    if models.is_empty() {
        return Err("无法解析模型文件".into());
    }
    Ok(models.remove(0))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use crate::config::Config;

    struct TempDir(PathBuf);
    impl TempDir {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("llamavalet-{tag}-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&dir).unwrap();
            TempDir(dir)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn write_gguf(path: &Path, header: &[u8; 8], size: u64) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        let mut file = File::create(path).unwrap();
        file.write_all(header).unwrap();
        file.set_len(size).unwrap();
    }

    fn gguf_header(version: u32) -> [u8; 8] {
        let mut h = [0u8; 8];
        h[..4].copy_from_slice(b"GGUF");
        h[4..].copy_from_slice(&version.to_le_bytes());
        h
    }

    #[test]
    fn header_validation() {
        assert_eq!(parse_gguf_header(&gguf_header(1)), Some(1));
        assert_eq!(parse_gguf_header(&gguf_header(3)), Some(3));
        assert_eq!(parse_gguf_header(&gguf_header(0)), None);
        assert_eq!(parse_gguf_header(&gguf_header(4)), None);
        let mut bad = gguf_header(3);
        bad[0] = b'X';
        assert_eq!(parse_gguf_header(&bad), None);
    }

    #[test]
    fn prunes_noise_directories() {
        assert!(should_skip_dir("node_modules", Path::new(r"D:\proj\node_modules")));
        assert!(should_skip_dir("Node_Modules", Path::new(r"D:\proj\Node_Modules")));
        assert!(should_skip_dir(".git", Path::new(r"D:\proj\.git")));
        assert!(should_skip_dir("Windows", Path::new(r"C:\Windows")));
        assert!(should_skip_dir("Program Files", Path::new(r"C:\Program Files")));
        assert!(should_skip_dir("ProgramData", Path::new(r"C:\ProgramData")));
        assert!(should_skip_dir("Temp", Path::new(r"C:\Users\x\AppData\Local\Temp")));
        assert!(!should_skip_dir("Temp", Path::new(r"D:\Models\Temp")));
        assert!(!should_skip_dir("Models", Path::new(r"D:\Models")));
        assert!(!should_skip_dir("models", Path::new(r"D:\Models\models")));
    }

    #[test]
    fn scans_groups_and_filters() {
        let tmp = TempDir::new("scan");
        let root = tmp.path().join("models");
        let big = 1_200_000u64;

        write_gguf(&root.join("plain-q4_k_m.gguf"), &gguf_header(3), big);
        write_gguf(&root.join("shard-a-00001-of-00002.gguf"), &gguf_header(3), big);
        write_gguf(&root.join("shard-a-00002-of-00002.gguf"), &gguf_header(3), big);
        write_gguf(&root.join("shard-b-00001-0f-00002.gguf"), &gguf_header(2), big);
        write_gguf(&root.join("shard-b-00002-0f-00002.gguf"), &gguf_header(2), big);
        write_gguf(&root.join("bad.gguf"), b"NOTGGUF!", big);
        write_gguf(&root.join("ver9.gguf"), &gguf_header(9), big);
        write_gguf(&root.join("tiny.gguf"), &gguf_header(3), 100);
        write_gguf(&root.join("nested/deep/ok-f16.gguf"), &gguf_header(1), big);
        // Everything below must be pruned:
        write_gguf(&root.join("node_modules/skipme.gguf"), &gguf_header(3), big);
        write_gguf(&root.join(".git/skipme.gguf"), &gguf_header(3), big);
        write_gguf(&root.join("appdata/Local/Temp/skipme.gguf"), &gguf_header(3), big);
        write_gguf(&root.join("__pycache__/skipme.gguf"), &gguf_header(3), big);

        let progress: Mutex<Vec<ScanProgress>> = Mutex::new(Vec::new());
        let emit = |p: ScanProgress| progress.lock().unwrap().push(p);
        let outcome = scan_roots(&[root.clone()], &emit);

        // 4 models: plain, shard-a, shard-b, nested ok
        let names: Vec<&str> = outcome.models.iter().map(|m| m.name_hint.as_str()).collect();
        assert_eq!(names.len(), 4, "models: {names:?}");
        assert!(names.contains(&"plain-q4_k_m"));
        assert!(names.contains(&"shard-a"));
        assert!(names.contains(&"shard-b"));
        assert!(names.contains(&"ok-f16"));
        assert!(!names.iter().any(|n| n.to_lowercase().contains("skipme")));

        // 6 valid gguf files (plain=1, a=2, b=2, nested=1)
        assert_eq!(outcome.found_ggufs, 6);
        // invalid/tiny files were still counted as scanned files
        assert!(outcome.scanned_files >= 9);

        let a = outcome.models.iter().find(|m| m.name_hint == "shard-a").unwrap();
        assert_eq!(a.shard_count, 2);
        assert!(a.primary_file.ends_with("shard-a-00001-of-00002.gguf"));
        assert_eq!(a.files.len(), 2);
        assert_eq!(a.size_bytes, big * 2);
        let b = outcome.models.iter().find(|m| m.name_hint == "shard-b").unwrap();
        assert!(b.primary_file.ends_with("shard-b-00001-0f-00002.gguf"));

        let plain = outcome.models.iter().find(|m| m.name_hint == "plain-q4_k_m").unwrap();
        assert_eq!(plain.quantization.as_deref(), Some("Q4_K_M"));
        assert_eq!(plain.shard_count, 1);

        // progress events were emitted, final one carries the validated count
        let events = progress.lock().unwrap();
        assert!(!events.is_empty());
        let last = events.last().unwrap();
        assert_eq!(last.found_ggufs, 6);
    }

    #[test]
    fn merge_preserves_user_fields_and_updates_disk_fields() {
        let tmp = TempDir::new("merge");
        let primary = tmp.path().join("a-00001-of-00002.gguf");
        let cfg = Config::default();

        let mut existing = vec![ModelEntry::from_files(
            "My Fancy Model".into(),
            primary.to_string_lossy().into(),
            vec![primary.to_string_lossy().into()],
            10,
            &cfg,
        )];
        existing[0].ctx_size = 8192;
        existing[0].n_gpu_layers = 40;
        existing[0].extra_args = vec!["--threads".into(), "8".into()];

        let scanned = vec![
            ScannedModel {
                name_hint: "a".into(),
                primary_file: primary.to_string_lossy().into(),
                files: vec![
                    primary.to_string_lossy().into(),
                    tmp.path().join("a-00002-of-00002.gguf").to_string_lossy().into(),
                ],
                size_bytes: 42,
                shard_count: 2,
                quantization: Some("Q4_K_M".into()),
                ..Default::default()
            },
            // same default name as an unrelated existing model → must be suffixed
            ScannedModel {
                name_hint: "My Fancy Model".into(),
                primary_file: tmp.path().join("other.gguf").to_string_lossy().into(),
                files: vec![tmp.path().join("other.gguf").to_string_lossy().into()],
                size_bytes: 7,
                shard_count: 1,
                quantization: None,
                ..Default::default()
            },
        ];
        let outcome = merge_scanned(&mut existing, scanned, &cfg);
        assert_eq!(outcome, MergeOutcome { added: 1, updated: 1 });
        assert_eq!(existing.len(), 2);

        let first = &existing[0];
        assert_eq!(first.name, "My Fancy Model");
        assert_eq!(first.ctx_size, 8192);
        assert_eq!(first.n_gpu_layers, 40);
        assert_eq!(first.extra_args, vec!["--threads", "8"]);
        assert_eq!(first.shard_count, 2);
        assert_eq!(first.size_bytes, 42);
        assert_eq!(first.quantization.as_deref(), Some("Q4_K_M"));

        assert_eq!(existing[1].name, "My Fancy Model (2)");
        assert_eq!(existing[1].size_bytes, 7);
    }

    #[test]
    fn merge_applies_moe_defaults_for_large_moe_models() {
        const GIB: u64 = 1024 * 1024 * 1024;
        let mut existing: Vec<ModelEntry> = Vec::new();
        let scanned = vec![ScannedModel {
            name_hint: "Qwen4-35B-A3B".into(),
            primary_file: r"D:\m\qwen4-00001-of-00002.gguf".into(),
            files: vec![r"D:\m\qwen4-00001-of-00002.gguf".into(), r"D:\m\qwen4-00002-of-00002.gguf".into()],
            size_bytes: 35 * GIB,
            shard_count: 2,
            quantization: Some("Q4_K_M".into()),
            architecture: Some("qwen4exp".into()),
            is_moe: true,
            expert_count: Some(256),
            ..Default::default()
        }];
        let outcome = merge_scanned_with_vram(&mut existing, scanned, &Config::default(), Some(16 * GIB));
        assert_eq!(outcome.added, 1);
        assert_eq!(existing[0].architecture.as_deref(), Some("qwen4exp"));
        assert!(existing[0].is_moe);
        assert_eq!(existing[0].expert_count, Some(256));
        assert_eq!(existing[0].n_gpu_layers, crate::models::AUTO_N_GPU_LAYERS);
        assert_eq!(existing[0].extra_args, vec!["--n-cpu-moe".to_string(), "999".to_string()]);

        // A MoE model that fits in VRAM keeps the normal default.
        let small = ScannedModel {
            name_hint: "gpt-oss-20b".into(),
            primary_file: r"D:\m\gpt-oss-20b.gguf".into(),
            files: vec![r"D:\m\gpt-oss-20b.gguf".into()],
            size_bytes: 12 * GIB,
            shard_count: 1,
            quantization: None,
            architecture: Some("gpt-oss".into()),
            is_moe: true,
            expert_count: Some(32),
            ..Default::default()
        };
        let outcome = merge_scanned_with_vram(&mut existing, vec![small], &Config::default(), Some(16 * GIB));
        assert_eq!(outcome.added, 1);
        assert_eq!(existing[1].n_gpu_layers, 999);
        assert!(existing[1].extra_args.is_empty());
    }

    #[test]
    fn import_single_file_collects_shards() {
        let tmp = TempDir::new("import");
        let big = 1_200_000u64;
        let s1 = tmp.path().join("model-q8_0-00001-of-00002.gguf");
        let s2 = tmp.path().join("model-q8_0-00002-of-00002.gguf");
        write_gguf(&s1, &gguf_header(3), big);
        write_gguf(&s2, &gguf_header(3), big);

        let model = import_single_file(&s2).unwrap();
        assert_eq!(model.name_hint, "model-q8_0");
        assert_eq!(model.shard_count, 2);
        assert!(model.primary_file.ends_with("model-q8_0-00001-of-00002.gguf"));
        assert_eq!(model.quantization.as_deref(), Some("Q8_0"));

        let bad = tmp.path().join("bad.gguf");
        write_gguf(&bad, b"XXXXXXXX", big);
        assert!(import_single_file(&bad).is_err());
        assert!(import_single_file(&tmp.path().join("missing.gguf")).is_err());
    }
}

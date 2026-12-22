//! Shared llama-server environment helpers.
//!
//! - Picks the llama.cpp backend matching the user's GPU (NVIDIA CUDA 13 / CUDA 12, other
//!   dedicated GPU -> Vulkan, otherwise CPU) from the driver's CUDA capability.
//! - Detects the backend of an installed `llama-server.exe` by inspecting the DLLs next to it
//!   (no process spawn, no network).
//! - Downloads the llama.cpp archive bundle (main archive + CUDA runtime DLLs archive) directly
//!   into the user's Downloads folder after an explicit button click, checks downloaded archives
//!   and extracts them together into a user-chosen directory (Windows `tar.exe`, built-in zip
//!   support, no extra crates).

use std::collections::HashSet;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

#[cfg(windows)]
fn hide_console(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn hide_console(_cmd: &mut Command) {}

// ---------------------------------------------------------------------------
// Download variant selection
// ---------------------------------------------------------------------------

/// Recommended llama.cpp Windows download variant for this machine.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LlamaVariantPlan {
    /// `cuda13` | `cuda12` | `vulkan` | `cpu`
    pub variant: String,
    pub has_nvidia: bool,
    /// Driver CUDA version reported by `nvidia-smi` (e.g. `13.5`).
    pub cuda_version: Option<String>,
    /// Name of a non-NVIDIA dedicated GPU (AMD Radeon RX/Pro or Intel Arc), if any.
    pub other_gpu_name: Option<String>,
}

/// Pure variant decision: NVIDIA -> CUDA 13 when driver CUDA major >= 13 else CUDA 12;
/// other dedicated GPU -> Vulkan; otherwise CPU.
pub fn recommended_variant(has_nvidia: bool, cuda_major: Option<u32>, has_other_gpu: bool) -> &'static str {
    if has_nvidia {
        if cuda_major.unwrap_or(12) >= 13 {
            "cuda13"
        } else {
            "cuda12"
        }
    } else if has_other_gpu {
        "vulkan"
    } else {
        "cpu"
    }
}

/// Evaluate the recommended variant from live hardware probes (cached inside `gpu`).
pub fn variant_plan() -> LlamaVariantPlan {
    let cuda_version = crate::gpu::cuda_version();
    let has_nvidia = cuda_version.is_some();
    let other_gpu_name = if has_nvidia { None } else { crate::gpu::other_dedicated_gpu() };
    let cuda_major = cuda_version.as_deref().and_then(crate::gpu::cuda_major_of);
    LlamaVariantPlan {
        variant: recommended_variant(has_nvidia, cuda_major, other_gpu_name.is_some()).to_string(),
        has_nvidia,
        cuda_version,
        other_gpu_name,
    }
}

// ---------------------------------------------------------------------------
// Installed backend detection
// ---------------------------------------------------------------------------

/// Backend of an installed `llama-server.exe`, derived from sibling DLLs.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LlamaBackendInfo {
    /// `cuda` | `vulkan` | `cpu` | `unknown`
    pub backend: String,
    /// A CUDA build was found (`ggml-cuda*.dll`) but the CUDA runtime DLLs (cudart/cublas)
    /// are missing next to the executable.
    pub cuda_dlls_missing: bool,
}

/// Inspect the directory of `llama-server.exe` and classify its backend.
pub fn detect_backend(exe: &Path) -> Option<LlamaBackendInfo> {
    if !exe.is_file() {
        return None;
    }
    let dir = exe.parent()?;
    let mut has_cuda = false;
    let mut has_vulkan = false;
    let mut has_cpu = false;
    let mut has_cudart = false;
    for entry in fs::read_dir(dir).ok()?.flatten() {
        let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
        if !name.ends_with(".dll") {
            continue;
        }
        if name.starts_with("ggml-cuda") {
            has_cuda = true;
        } else if name.starts_with("ggml-vulkan") {
            has_vulkan = true;
        } else if name.starts_with("ggml-cpu") {
            has_cpu = true;
        }
        if name.starts_with("cudart") || name.starts_with("cublas") {
            has_cudart = true;
        }
    }
    let backend = if has_cuda {
        "cuda"
    } else if has_vulkan {
        "vulkan"
    } else if has_cpu {
        "cpu"
    } else {
        // Single-binary / statically linked builds: treat as CPU.
        "cpu"
    };
    Some(LlamaBackendInfo {
        backend: backend.to_string(),
        cuda_dlls_missing: has_cuda && !has_cudart,
    })
}

// ---------------------------------------------------------------------------
// Downloads folder, archive inspection, extraction
// ---------------------------------------------------------------------------

/// User's Downloads folder used as the destination for directly downloaded bundles.
pub fn downloads_dir() -> Result<PathBuf, String> {
    dirs::download_dir()
        .or_else(|| dirs::home_dir().map(|home| home.join("Downloads")))
        .ok_or_else(|| "无法确定系统下载目录".to_string())
}

pub fn safe_download_name(name: &str, allowed_exts: &[&str]) -> Result<String, String> {
    let trimmed = name.trim();
    let bad = trimmed.is_empty()
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
        || trimmed.contains(':')
        || trimmed.contains('*')
        || trimmed.contains('?')
        || trimmed.contains('"')
        || trimmed.contains('<')
        || trimmed.contains('>')
        || trimmed.contains('|');
    if bad {
        return Err(format!("非法的下载文件名：{name}"));
    }
    let lower = trimmed.to_ascii_lowercase();
    if !allowed_exts.iter().any(|ext| lower.ends_with(ext)) {
        return Err(format!("不支持的文件类型：{name}"));
    }
    Ok(trimmed.to_string())
}

/// Only accept a plain `.zip` archive file name (llama-server downloads).
pub fn safe_archive_name(name: &str) -> Result<String, String> {
    safe_download_name(name, &[".zip"])
}

/// Choose a destination for a new download. When `file_name` already exists in `dir`, reuse is
/// unsafe (the file may belong to another model or an older version), so append ` (2)`, ` (3)`, …
/// to force a fresh download instead of overwriting or registering the existing file.
pub fn unique_download_path(dir: &Path, file_name: &str) -> (String, PathBuf) {
    let first = dir.join(file_name);
    if !first.exists() {
        return (file_name.to_string(), first);
    }
    let (stem, ext) = match file_name.rfind('.') {
        Some(idx) if idx > 0 => (&file_name[..idx], &file_name[idx..]),
        _ => (file_name, ""),
    };
    for n in 2..10_000 {
        let candidate = format!("{stem} ({n}){ext}");
        let path = dir.join(&candidate);
        if !path.exists() {
            return (candidate, path);
        }
    }
    let candidate = format!("{stem} ({}){ext}", uuid::Uuid::new_v4());
    let path = dir.join(&candidate);
    (candidate, path)
}

/// Status of one expected archive inside the downloads folder.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LlamaArchiveStatus {
    pub file_name: String,
    pub path: String,
    pub exists: bool,
    pub bytes: u64,
}

/// Check result for a recorded download bundle.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LlamaArchiveCheck {
    pub dir: String,
    pub archives: Vec<LlamaArchiveStatus>,
}

/// Check whether all given archive names exist in `dir`.
pub fn check_archives_in(dir: &Path, names: &[String]) -> LlamaArchiveCheck {
    let mut archives = Vec::new();
    for name in names {
        let (file_name, path, exists, bytes) = match safe_archive_name(name) {
            Ok(safe) => {
                let path = dir.join(&safe);
                let meta = fs::metadata(&path).ok().filter(|m| m.is_file());
                let exists = meta.is_some();
                let bytes = meta.map(|m| m.len()).unwrap_or(0);
                (safe, path.to_string_lossy().to_string(), exists, bytes)
            }
            Err(_) => (name.clone(), String::new(), false, 0),
        };
        archives.push(LlamaArchiveStatus { file_name, path, exists, bytes });
    }
    LlamaArchiveCheck { dir: dir.to_string_lossy().to_string(), archives }
}

fn zip_magic(path: &Path) -> bool {
    let mut file = match fs::File::open(path) {
        Ok(f) => f,
        Err(_) => return false,
    };
    let mut head = [0u8; 4];
    file.read_exact(&mut head).is_ok() && head == [0x50, 0x4b, 0x03, 0x04]
}

fn gguf_magic(path: &Path) -> bool {
    let mut file = match fs::File::open(path) {
        Ok(f) => f,
        Err(_) => return false,
    };
    let mut head = [0u8; 4];
    file.read_exact(&mut head).is_ok() && &head == b"GGUF"
}

/// Minimum plausible size for a llama.cpp Windows archive (guards against HTML error pages).
pub const MIN_ARCHIVE_BYTES: u64 = 100_000;
/// Minimum plausible size for a GGUF model file (same bound as `add_model_file`).
pub const MIN_GGUF_BYTES: u64 = 1_048_576;

/// File kind accepted by the shared downloader.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DownloadKind {
    /// llama.cpp Windows archive (`.zip`).
    Zip,
    /// GGUF model weights (`.gguf`).
    Gguf,
}

/// Validate a completed download for the expected kind (magic bytes + minimum size).
pub fn valid_download(kind: DownloadKind, path: &Path) -> bool {
    let Ok(meta) = fs::metadata(path) else { return false };
    if !meta.is_file() {
        return false;
    }
    match kind {
        DownloadKind::Zip => meta.len() >= MIN_ARCHIVE_BYTES && zip_magic(path),
        DownloadKind::Gguf => meta.len() >= MIN_GGUF_BYTES && gguf_magic(path),
    }
}

/// Download job phase reported by the shared downloader to the job manager/UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DownloadPhase {
    Probing,
    Downloading,
    Paused,
    Done,
}

impl DownloadPhase {
    pub fn as_str(self) -> &'static str {
        match self {
            DownloadPhase::Probing => "probing",
            DownloadPhase::Downloading => "downloading",
            DownloadPhase::Paused => "paused",
            DownloadPhase::Done => "done",
        }
    }
}

/// Control + progress reporting interface implemented by the download job registry.
/// The downloader polls `cancel_requested` / `pause_requested` while a transfer is running,
/// kills & re-spawns `curl.exe` accordingly (resume uses `-C -` on the same `.part` file).
pub trait DownloadCtx: Send + Sync {
    fn pause_requested(&self) -> bool;
    fn cancel_requested(&self) -> bool;
    /// When cancelled, remove the incomplete `.part` file (used by "stop & delete partials").
    fn delete_partial_on_cancel(&self) -> bool;
    /// Called whenever downloaded bytes / total size / instantaneous speed / source URL change.
    fn progress(&self, downloaded: u64, total: Option<u64>, speed_bps: f64, source: &str);
    /// Called when the job enters a new phase.
    fn phase(&self, phase: DownloadPhase);
}

/// One download source after speed probing.
#[derive(Debug, Clone, PartialEq)]
struct RankedSource {
    url: String,
    total: Option<u64>,
}

/// Parse the total archive size out of curl `-D` response headers.
/// Prefers `Content-Range: bytes a-b/total` (range probe) and falls back to `Content-Length`
/// (last positive value; redirect response bodies usually carry length 0).
pub fn parse_total_from_headers(text: &str) -> Option<u64> {
    let mut range_total: Option<u64> = None;
    let mut content_length: Option<u64> = None;
    for line in text.lines() {
        let lower = line.trim().to_ascii_lowercase();
        if let Some(rest) = lower.strip_prefix("content-range:") {
            if let Some((_, total)) = rest.split_once('/') {
                if let Ok(n) = total.trim().parse::<u64>() {
                    if n > 0 {
                        range_total = Some(n);
                    }
                }
            }
        } else if let Some(rest) = lower.strip_prefix("content-length:") {
            if let Ok(n) = rest.trim().parse::<u64>() {
                if n > 0 {
                    content_length = Some(n);
                }
            }
        }
    }
    range_total.or(content_length)
}

/// Probe one source with a bounded ranged request: measure throughput and read total size.
async fn probe_source(url: &str, ctx: Option<&Arc<dyn DownloadCtx>>) -> Option<(f64, Option<u64>)> {
    let tag = format!("llamavalet-probe-{}", uuid::Uuid::new_v4());
    let probe = std::env::temp_dir().join(format!("{tag}.bin"));
    let headers = std::env::temp_dir().join(format!("{tag}.hdr"));
    let mut cmd = tokio::process::Command::new("curl.exe");
    cmd.args([
        "-sSL", "--ssl-no-revoke", "--proto", "=https", "--proto-redir", "=https",
        "--connect-timeout", "5", "--max-time", "5", "-A", "LlamaValet",
        "-r", "0-262143", "-D",
    ])
    .arg(&headers)
    .arg("-o").arg(&probe)
    .arg("-w").arg("%{http_code} %{size_download} %{time_total}")
    .arg("--").arg(url)
    .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null())
    .kill_on_drop(true);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let output = if let Some(ctx) = ctx {
        let fut = cmd.output();
        tokio::pin!(fut);
        loop {
            tokio::select! {
                res = &mut fut => break res.ok()?,
                _ = tokio::time::sleep(Duration::from_millis(200)) => {
                    if ctx.cancel_requested() {
                        let _ = fs::remove_file(&probe);
                        let _ = fs::remove_file(&headers);
                        return None;
                    }
                }
            }
        }
    } else {
        tokio::time::timeout(Duration::from_secs(7), cmd.output()).await.ok()?.ok()?
    };
    let stdout = String::from_utf8_lossy(&output.stdout);
    let line = stdout.trim().lines().last().unwrap_or("").trim();
    let mut parts = line.split_whitespace();
    let http: u32 = parts.next()?.parse().ok()?;
    let size: u64 = parts.next()?.parse().ok()?;
    let elapsed: f64 = parts.next().and_then(|v| v.parse().ok()).unwrap_or(0.0);
    let total = fs::read_to_string(&headers).ok().and_then(|h| parse_total_from_headers(&h));
    let _ = fs::remove_file(&probe);
    let _ = fs::remove_file(&headers);
    if (http == 200 || http == 206) && size > 0 && elapsed > 0.0 {
        Some((size as f64 / elapsed.max(0.001), total))
    } else {
        None
    }
}

/// Probe every candidate source concurrently and order them fastest-first. Sources that fail
/// probing stay at the end (config order) so a real download can still retry them.
async fn rank_sources(urls: &[String], ctx: Option<&Arc<dyn DownloadCtx>>) -> Vec<RankedSource> {
    let mut unique: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for raw in urls {
        let url = raw.trim().to_string();
        if !url.is_empty() && seen.insert(url.clone()) {
            unique.push(url);
        }
    }
    let mut set = tokio::task::JoinSet::new();
    for url in unique {
        let ctx = ctx.cloned();
        set.spawn(async move {
            let probe = probe_source(&url, ctx.as_ref()).await;
            (url, probe)
        });
    }
    let mut fast: Vec<(f64, RankedSource)> = Vec::new();
    let mut fallback: Vec<RankedSource> = Vec::new();
    while let Some(result) = set.join_next().await {
        match result {
            Ok((url, Some((speed, total)))) => fast.push((speed, RankedSource { url, total })),
            Ok((url, None)) => fallback.push(RankedSource { url, total: None }),
            Err(_) => {}
        }
    }
    fast.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    let mut out: Vec<RankedSource> = fast.into_iter().map(|(_, source)| source).collect();
    out.extend(fallback);
    out
}

enum AttemptOutcome {
    Done,
    Paused,
    Cancelled,
    Failed { detail: String, range_unsupported: bool },
}

/// Run one curl download attempt (resume-aware) with periodic progress polling, bounded by the
/// user's pause/cancel state. Returns `Done` with the `.part` file complete.
async fn run_curl_attempt(
    url: &str,
    part: &Path,
    total: Option<u64>,
    kind: DownloadKind,
    ctx: Option<&Arc<dyn DownloadCtx>>,
) -> AttemptOutcome {
    if let Some(t) = total {
        if t > 0 {
            if let Ok(meta) = fs::metadata(part) {
                if meta.len() >= t && !valid_download(kind, part) {
                    let _ = fs::remove_file(part);
                }
            }
        }
    }
    let resume = fs::metadata(part).map(|m| m.len() > 0).unwrap_or(false);
    let err_path = part.with_extension("curl-err");
    let _ = fs::remove_file(&err_path);
    let err_file = match fs::File::create(&err_path) {
        Ok(f) => f,
        Err(err) => {
            return AttemptOutcome::Failed {
                detail: format!("无法创建下载日志：{err}"),
                range_unsupported: false,
            }
        }
    };
    let start_bytes = fs::metadata(part).map(|m| m.len()).unwrap_or(0);
    let mut cmd = tokio::process::Command::new("curl.exe");
    cmd.args([
        "-fsSL", "--ssl-no-revoke", "--proto", "=https", "--proto-redir", "=https",
        "--connect-timeout", "15", "--speed-limit", "8192", "--speed-time", "30",
        "-A", "LlamaValet",
    ]);
    if resume {
        cmd.args(["-C", "-"]);
    }
    cmd.arg("-o").arg(part).arg("--").arg(url)
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::from(err_file))
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(err) => return AttemptOutcome::Failed {
            detail: format!("无法执行 curl.exe 下载：{err}"),
            range_unsupported: false,
        },
    };
    let started = Instant::now();
    if let Some(ctx) = ctx {
        ctx.progress(start_bytes, total, 0.0, url);
    }
    let mut last_bytes = start_bytes;
    let mut last_at = started;
    loop {
        if let Some(ctx) = ctx {
            let stop = ctx.cancel_requested() || ctx.pause_requested();
            if stop {
                let paused = ctx.pause_requested() && !ctx.cancel_requested();
                let _ = child.start_kill();
                let _ = child.wait().await;
                let _ = fs::remove_file(&err_path);
                return if paused { AttemptOutcome::Paused } else { AttemptOutcome::Cancelled };
            }
        }
        tokio::select! {
            status = child.wait() => {
                let status = match status {
                    Ok(s) => s,
                    Err(err) => {
                        let _ = fs::remove_file(&err_path);
                        return AttemptOutcome::Failed {
                            detail: format!("等待 curl.exe 失败：{err}"),
                            range_unsupported: false,
                        };
                    }
                };
                let stderr_text = fs::read_to_string(&err_path).unwrap_or_default();
                let _ = fs::remove_file(&err_path);
                if status.success() {
                    let bytes = fs::metadata(part).map(|m| m.len()).unwrap_or(0);
                    if let Some(ctx) = ctx {
                        let elapsed = started.elapsed().as_secs_f64().max(0.001);
                        let speed = bytes.saturating_sub(start_bytes) as f64 / elapsed;
                        ctx.progress(bytes, total, speed, url);
                    }
                    return AttemptOutcome::Done;
                }
                let code = status.code().unwrap_or(-1);
                let detail: String = stderr_text.trim().chars().take(200).collect();
                let detail = if detail.is_empty() { format!("curl 退出码 {code}") } else { detail };
                return AttemptOutcome::Failed { detail, range_unsupported: code == 33 };
            }
            _ = tokio::time::sleep(Duration::from_millis(300)) => {
                let bytes = fs::metadata(part).map(|m| m.len()).unwrap_or(0);
                let now = Instant::now();
                let dt = now.duration_since(last_at).as_secs_f64();
                if let Some(ctx) = ctx {
                    let speed = if dt > 0.05 { bytes.saturating_sub(last_bytes) as f64 / dt } else { 0.0 };
                    ctx.progress(bytes, total, speed, url);
                }
                last_bytes = bytes;
                last_at = now;
            }
        }
    }
}

/// Remove the partial file when the user chose "stop and delete incomplete files".
fn cleanup_on_cancel(ctx: &Option<Arc<dyn DownloadCtx>>, part: &Path) {
    if ctx.as_ref().map(|c| c.delete_partial_on_cancel()).unwrap_or(false) {
        let _ = fs::remove_file(part);
    }
}

/// Download one file to `dest` if it is not already valid for `kind`. Candidate URLs are
/// speed-probed first; the fastest working source is used, with automatic mirror failover
/// (resuming the `.part` file) and slow-transfer detection. Supports pause (kill + resume on
/// the same `.part`) and cancel through `ctx`. Only invoked after an explicit user click.
/// Returns `(final_bytes, source_url)`.
pub async fn download_file(
    urls: &[String],
    dest: &Path,
    label: &str,
    kind: DownloadKind,
    ctx: Option<Arc<dyn DownloadCtx>>,
) -> Result<(u64, String), String> {
    if let Ok(meta) = fs::metadata(dest) {
        if kind == DownloadKind::Gguf {
            // Never treat an existing GGUF as this download: it could be a different model or an
            // older version with the same file name. Callers pick a unique path up front; this is
            // a final guard against races / future callers.
            return Err(format!(
                "目标文件已存在，拒绝复用或覆盖：{}",
                dest.display()
            ));
        }
        if meta.is_file() && valid_download(kind, dest) {
            if let Some(c) = &ctx {
                c.progress(meta.len(), Some(meta.len()), 0.0, "");
                c.phase(DownloadPhase::Done);
            }
            return Ok((meta.len(), String::new()));
        }
    }
    let file_name = dest
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| label.to_string());
    let part = dest.with_file_name(format!("{file_name}.part"));
    if let Some(c) = &ctx {
        c.phase(DownloadPhase::Probing);
    }
    let sources = rank_sources(urls, ctx.as_ref()).await;
    if ctx.as_ref().map(|c| c.cancel_requested()).unwrap_or(false) {
        cleanup_on_cancel(&ctx, &part);
        return Err("已取消下载".to_string());
    }
    if sources.is_empty() {
        return Err(format!("{label} 没有可用的下载源"));
    }
    let mut errors: Vec<String> = Vec::new();
    for source in &sources {
        let mut cleaned_retry = false;
        loop {
            if let Some(c) = &ctx {
                if c.cancel_requested() {
                    cleanup_on_cancel(&ctx, &part);
                    return Err("已取消下载".to_string());
                }
                if c.pause_requested() {
                    c.phase(DownloadPhase::Paused);
                    loop {
                        tokio::time::sleep(Duration::from_millis(200)).await;
                        if c.cancel_requested() {
                            cleanup_on_cancel(&ctx, &part);
                            return Err("已取消下载".to_string());
                        }
                        if !c.pause_requested() {
                            break;
                        }
                    }
                }
                c.phase(DownloadPhase::Downloading);
            }
            match run_curl_attempt(&source.url, &part, source.total, kind, ctx.as_ref()).await {
                AttemptOutcome::Done => {
                    let meta = match fs::metadata(&part) {
                        Ok(meta) => meta,
                        Err(err) => {
                            errors.push(format!("{}：下载后未找到文件（{err}）", host_of(&source.url)));
                            break;
                        }
                    };
                    if !valid_download(kind, &part) {
                        let _ = fs::remove_file(&part);
                        errors.push(format!("{} 返回的不是有效文件", host_of(&source.url)));
                        break;
                    }
                    if dest.exists() {
                        let _ = fs::remove_file(dest);
                    }
                    fs::rename(&part, dest).map_err(|err| format!("保存 {label} 失败：{err}"))?;
                    let final_bytes = meta.len();
                    if let Some(c) = &ctx {
                        let total = source.total.unwrap_or(final_bytes).max(final_bytes);
                        c.progress(final_bytes, Some(total), 0.0, &source.url);
                        c.phase(DownloadPhase::Done);
                    }
                    return Ok((final_bytes, source.url.clone()));
                }
                AttemptOutcome::Paused => continue,
                AttemptOutcome::Cancelled => {
                    cleanup_on_cancel(&ctx, &part);
                    return Err("已取消下载".to_string());
                }
                AttemptOutcome::Failed { detail, range_unsupported } => {
                    let host = host_of(&source.url);
                    if range_unsupported {
                        let _ = fs::remove_file(&part);
                        if !cleaned_retry {
                            cleaned_retry = true;
                            continue;
                        }
                    }
                    errors.push(format!("{host}：{detail}"));
                    break;
                }
            }
        }
    }
    Err(format!("下载 {label} 失败（{}）：{}", errors.len(), errors.join("；")))
}

/// Host part of a URL, for concise error/progress labels.
pub fn host_of(url: &str) -> String {
    url.split("://")
        .nth(1)
        .unwrap_or(url)
        .split('/')
        .next()
        .unwrap_or(url)
        .to_string()
}

/// Run `tar.exe -xf` for one archive into `dest` (bsdtar supports zip on Windows 10/11).
fn extract_one(archive: &Path, dest: &Path) -> Result<(), String> {
    let tar = std::env::var_os("SystemRoot")
        .map(|root| PathBuf::from(root).join("System32").join("tar.exe"))
        .filter(|p| p.is_file())
        .unwrap_or_else(|| PathBuf::from("tar.exe"));
    let mut cmd = Command::new(tar);
    cmd.arg("-xf").arg(archive).arg("-C").arg(dest);
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped());
    #[cfg(windows)]
    hide_console(&mut cmd);
    let output = cmd.output().map_err(|err| format!("无法执行系统 tar.exe：{err}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let detail: String = stderr.trim().chars().take(200).collect();
        return Err(format!(
            "解压 {} 失败{}",
            archive.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
            if detail.is_empty() { String::new() } else { format!("：{detail}") }
        ));
    }
    Ok(())
}

/// Extract the given archives (resolved inside `archives_dir`) together into `dest`.
pub fn extract_archives_in(archives_dir: &Path, names: &[String], dest: &Path) -> Result<(), String> {
    if names.is_empty() {
        return Err("没有可解压的压缩包".to_string());
    }
    fs::create_dir_all(dest).map_err(|err| format!("无法创建目标目录 {}：{err}", dest.display()))?;
    for name in names {
        let safe = safe_archive_name(name)?;
        let archive = archives_dir.join(&safe);
        if !archive.is_file() {
            return Err(format!("下载目录中找不到压缩包：{safe}"));
        }
        if !zip_magic(&archive) {
            return Err(format!("{safe} 不是有效的 zip 压缩包"));
        }
        extract_one(&archive, dest)?;
    }
    Ok(())
}

/// Find `llama-server.exe` in `dest` (root first, then up to two directory levels, bounded).
pub fn find_llama_server_in(dest: &Path) -> Option<PathBuf> {
    let root = dest.join("llama-server.exe");
    if root.is_file() {
        return Some(root);
    }
    let mut queue = std::collections::VecDeque::new();
    queue.push_back((dest.to_path_buf(), 0usize));
    let mut visited = 0usize;
    while let Some((dir, depth)) = queue.pop_front() {
        if visited > 200 {
            break;
        }
        visited += 1;
        let Ok(read_dir) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in read_dir.flatten() {
            let path = entry.path();
            if path.is_dir() {
                if depth < 2 {
                    queue.push_back((path, depth + 1));
                }
            } else if entry.file_name().to_string_lossy().eq_ignore_ascii_case("llama-server.exe") {
                return Some(path);
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recommended_variant_follows_gpu_and_cuda_major() {
        assert_eq!(recommended_variant(true, Some(13), false), "cuda13");
        assert_eq!(recommended_variant(true, Some(12), false), "cuda12");
        assert_eq!(recommended_variant(true, None, false), "cuda12");
        assert_eq!(recommended_variant(false, None, true), "vulkan");
        assert_eq!(recommended_variant(false, None, false), "cpu");
        // NVIDIA takes priority over any other adapter.
        assert_eq!(recommended_variant(true, Some(14), true), "cuda13");
    }

    #[test]
    fn backend_detection_reads_sibling_dlls() {
        let tmp = std::env::temp_dir().join(format!("llamavalet-backend-{}", uuid::Uuid::new_v4()));
        let dir = tmp.join("cuda");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("llama-server.exe"), b"x").unwrap();
        for name in ["ggml-cuda.dll", "ggml-cpu-x64.dll", "llama.dll"] {
            fs::write(dir.join(name), b"x").unwrap();
        }
        let info = detect_backend(&dir.join("llama-server.exe")).unwrap();
        assert_eq!(info.backend, "cuda");
        assert!(info.cuda_dlls_missing);
        fs::write(dir.join("cudart64_13.dll"), b"x").unwrap();
        fs::write(dir.join("cublas64_13.dll"), b"x").unwrap();
        let info = detect_backend(&dir.join("llama-server.exe")).unwrap();
        assert_eq!(info.backend, "cuda");
        assert!(!info.cuda_dlls_missing);

        let vk = tmp.join("vulkan");
        fs::create_dir_all(&vk).unwrap();
        fs::write(vk.join("llama-server.exe"), b"x").unwrap();
        fs::write(vk.join("ggml-vulkan.dll"), b"x").unwrap();
        fs::write(vk.join("ggml-cpu.dll"), b"x").unwrap();
        assert_eq!(detect_backend(&vk.join("llama-server.exe")).unwrap().backend, "vulkan");

        let cpu = tmp.join("cpu");
        fs::create_dir_all(&cpu).unwrap();
        fs::write(cpu.join("llama-server.exe"), b"x").unwrap();
        fs::write(cpu.join("ggml-cpu.dll"), b"x").unwrap();
        let info = detect_backend(&cpu.join("llama-server.exe")).unwrap();
        assert_eq!(info.backend, "cpu");
        assert!(!info.cuda_dlls_missing);

        assert!(detect_backend(&cpu.join("missing.exe")).is_none());
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn content_range_and_length_headers_yield_total_size() {
        let headers = "HTTP/1.1 302 Found\r\ncontent-length: 0\r\nLocation: https://x/y\r\n\r\nHTTP/1.1 206 Partial Content\r\ncontent-length: 262144\r\ncontent-range: bytes 0-262143/239727416\r\n";
        assert_eq!(parse_total_from_headers(headers), Some(239727416));
        let headers_len = "HTTP/1.1 200 OK\nContent-Length: 426314199\n";
        assert_eq!(parse_total_from_headers(headers_len), Some(426314199));
        assert_eq!(parse_total_from_headers("content-range: bytes 0-9/*"), None);
        assert_eq!(parse_total_from_headers("no headers here"), None);
        assert_eq!(host_of("https://hk.gh-proxy.com/https://github.com/x"), "hk.gh-proxy.com");
    }

    #[test]
    fn gguf_validation_and_download_names() {
        use std::io::{Seek, SeekFrom, Write};
        let tmp = std::env::temp_dir().join(format!("llamavalet-gguf-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let gguf = tmp.join("model.gguf");
        fs::write(&gguf, vec![0u8; (MIN_GGUF_BYTES as usize) + 4]).unwrap();
        let mut file = fs::OpenOptions::new().write(true).open(&gguf).unwrap();
        file.seek(SeekFrom::Start(0)).unwrap();
        file.write_all(b"GGUF").unwrap();
        assert!(valid_download(DownloadKind::Gguf, &gguf));
        assert!(!valid_download(DownloadKind::Zip, &gguf));
        let tiny = tmp.join("tiny.gguf");
        fs::write(&tiny, b"GGUF").unwrap();
        assert!(!valid_download(DownloadKind::Gguf, &tiny));
        assert_eq!(safe_download_name("model.gguf", &[".gguf"]).unwrap(), "model.gguf");
        assert!(safe_download_name("model.gguf", &[".zip"]).is_err());
        assert!(safe_download_name("../model.gguf", &[".gguf"]).is_err());
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn unique_download_path_avoids_existing_files() {
        let tmp = std::env::temp_dir().join(format!("llamavalet-unique-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let (name, path) = unique_download_path(&tmp, "model-Q4_K_M.gguf");
        assert_eq!(name, "model-Q4_K_M.gguf");
        assert_eq!(path, tmp.join("model-Q4_K_M.gguf"));

        fs::write(tmp.join("model-Q4_K_M.gguf"), b"existing").unwrap();
        let (name2, path2) = unique_download_path(&tmp, "model-Q4_K_M.gguf");
        assert_eq!(name2, "model-Q4_K_M (2).gguf");
        assert_eq!(path2, tmp.join("model-Q4_K_M (2).gguf"));
        fs::write(&path2, b"existing too").unwrap();
        let (name3, _) = unique_download_path(&tmp, "model-Q4_K_M.gguf");
        assert_eq!(name3, "model-Q4_K_M (3).gguf");
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn archive_names_are_sanitized() {
        assert_eq!(safe_archive_name(" llama.zip ").unwrap(), "llama.zip");
        assert!(safe_archive_name("../evil.zip").is_err());
        assert!(safe_archive_name("sub/dir.zip").is_err());
        assert!(safe_archive_name("a\\b.zip").is_err());
        assert!(safe_archive_name("C:evil.zip").is_err());
        assert!(safe_archive_name("llama.7z").is_err());
        assert!(safe_archive_name("").is_err());
    }

    #[test]
    fn archive_check_reports_existence_and_size() {
        let tmp = std::env::temp_dir().join(format!("llamavalet-arch-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        fs::write(tmp.join("a.zip"), b"PK\x03\x04data").unwrap();
        let check = check_archives_in(&tmp, &["a.zip".to_string(), "b.zip".to_string(), "../c.zip".to_string()]);
        assert_eq!(check.archives[0].exists, true);
        assert_eq!(check.archives[0].bytes, 8);
        assert_eq!(check.archives[1].exists, false);
        assert_eq!(check.archives[2].exists, false);
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn finds_llama_server_at_root_or_nested() {
        let tmp = std::env::temp_dir().join(format!("llamavalet-find-{}", uuid::Uuid::new_v4()));
        let nested = tmp.join("bin").join("llama.cpp");
        fs::create_dir_all(&nested).unwrap();
        assert!(find_llama_server_in(&tmp).is_none());
        fs::write(nested.join("llama-server.exe"), b"x").unwrap();
        let found = find_llama_server_in(&tmp).unwrap();
        assert!(found.ends_with("llama-server.exe"));
        let _ = fs::remove_dir_all(&tmp);
    }
}

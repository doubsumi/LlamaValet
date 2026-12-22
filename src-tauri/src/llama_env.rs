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

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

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

/// Only accept a plain `.zip` file name (no directories, no drive letters, no `..`).
pub fn safe_archive_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
        || trimmed.contains(':')
        || trimmed.contains('*')
        || trimmed.contains('?')
        || trimmed.contains('"')
        || trimmed.contains('<')
        || trimmed.contains('>')
        || trimmed.contains('|')
    {
        return Err(format!("非法的压缩包文件名：{name}"));
    }
    if !trimmed.to_ascii_lowercase().ends_with(".zip") {
        return Err(format!("仅支持 .zip 压缩包：{name}"));
    }
    Ok(trimmed.to_string())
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

/// Minimum plausible size for a llama.cpp Windows archive (guards against HTML error pages).
pub const MIN_ARCHIVE_BYTES: u64 = 100_000;

/// Download one archive to `dest` (via system `curl.exe`) if it is not already a valid zip of
/// sufficient size. Returns the final size in bytes. Only invoked after an explicit user click.
pub async fn download_file(url: &str, dest: &Path, label: &str) -> Result<u64, String> {
    if let Ok(meta) = fs::metadata(dest) {
        if meta.is_file() && meta.len() >= MIN_ARCHIVE_BYTES && zip_magic(dest) {
            return Ok(meta.len());
        }
    }
    let file_name = dest
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| label.to_string());
    let part = dest.with_file_name(format!("{file_name}.part"));

    let mut cmd = tokio::process::Command::new("curl.exe");
    cmd.args([
        "-fsSL",
        "--ssl-no-revoke",
        "--proto",
        "=https",
        "--proto-redir",
        "=https",
        "--connect-timeout",
        "30",
        "--speed-limit",
        "1024",
        "--speed-time",
        "120",
        "--retry",
        "2",
        "-A",
        "LlamaValet",
        "-o",
    ])
    .arg(&part)
    .arg("--")
    .arg(url)
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let output = tokio::time::timeout(Duration::from_secs(7200), cmd.output())
        .await
        .map_err(|_| format!("下载 {label} 超时"))?
        .map_err(|err| {
            let _ = fs::remove_file(&part);
            format!("无法执行 curl.exe 下载 {label}：{err}")
        })?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let text = stderr.trim();
        let detail: String = text.chars().take(200).collect();
        let _ = fs::remove_file(&part);
        return Err(if detail.is_empty() {
            format!("下载 {label} 失败（退出码 {}）", output.status.code().unwrap_or(-1))
        } else {
            format!("下载 {label} 失败：{detail}")
        });
    }
    let meta = fs::metadata(&part).map_err(|err| format!("下载 {label} 后未找到文件：{err}"))?;
    if meta.len() < MIN_ARCHIVE_BYTES || !zip_magic(&part) {
        let _ = fs::remove_file(&part);
        return Err(format!("下载的 {label} 不是有效的 zip 压缩包（可能下载被拦截或网络异常）"));
    }
    if dest.exists() {
        let _ = fs::remove_file(dest);
    }
    fs::rename(&part, dest).map_err(|err| format!("保存 {label} 失败：{err}"))?;
    Ok(meta.len())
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

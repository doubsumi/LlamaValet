use std::collections::HashSet;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use tokio::process::Command;
use tokio::time::timeout;

use crate::util::path_key;

const EXE_NAMES: &[&str] = &["llama-server.exe", "server.exe"];
const KNOWN_DIR_HINTS: &[&str] = &["llama.cpp", ".llama", "llama-cpp", "llama"];
const VERSION_TIMEOUT: Duration = Duration::from_secs(10);

/// Run `<exe> --version` and return its trimmed output (stdout + stderr).
pub async fn run_version(exe: &Path) -> Result<String, String> {
    if !exe.is_file() {
        return Err(format!("文件不存在: {}", exe.display()));
    }
    let mut cmd = Command::new(exe);
    cmd.arg("--version")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    #[cfg(windows)]
    {
        // Avoid flashing a console window when probing the executable.
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let output = match timeout(VERSION_TIMEOUT, cmd.output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(err)) => return Err(format!("无法运行 {}: {err}", exe.display())),
        Err(_) => return Err("校验超时（10s）".into()),
    };

    let mut text = String::new();
    text.push_str(&String::from_utf8_lossy(&output.stdout));
    let stderr = String::from_utf8_lossy(&output.stderr);
    if !stderr.trim().is_empty() {
        if !text.is_empty() {
            text.push('\n');
        }
        text.push_str(&stderr);
    }
    let text = text.trim().to_string();
    if !output.status.success() && text.is_empty() {
        return Err(format!(
            "{} --version 退出码 {:?}",
            exe.display(),
            output.status.code()
        ));
    }
    if text.is_empty() {
        return Err("未返回版本信息".into());
    }
    if text.len() > 4000 {
        Ok(format!("{}…", &text[..4000]))
    } else {
        Ok(text)
    }
}

fn looks_like_llama_dir(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.contains("llama") || KNOWN_DIR_HINTS.contains(&lower.as_str())
}

/// Collect executable candidates inside a llama-related directory (bounded depth).
fn scan_llama_dir(dir: &Path, depth: u8, out: &mut Vec<PathBuf>) {
    if depth == 0 || !dir.is_dir() {
        return;
    }
    for name in EXE_NAMES {
        let exe = dir.join(name);
        if exe.is_file() {
            out.push(exe);
        }
    }
    // Some builds place binaries under `build\bin` or a similar subdirectory.
    let limit = if depth > 1 { 3 } else { 0 };
    if limit == 0 {
        return;
    }
    let mut visited = 0;
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            if visited >= 32 {
                break;
            }
            let path = entry.path();
            let file_type = match entry.file_type() {
                Ok(t) => t,
                Err(_) => continue,
            };
            if file_type.is_dir() && !file_type.is_symlink() {
                visited += 1;
                scan_llama_dir(&path, depth - 1, out);
            }
        }
    }
}

fn push_unique(list: &mut Vec<PathBuf>, seen: &mut HashSet<String>, path: PathBuf) {
    if seen.insert(path_key(&path)) {
        list.push(path);
    }
}

/// Synchronously gather plausible `llama-server.exe` locations.
pub fn collect_candidates(extra_roots: &[PathBuf]) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    // 1. PATH entries.
    if let Some(path_var) = env::var_os("PATH") {
        for dir in env::split_paths(&path_var) {
            if dir.is_dir() {
                for name in EXE_NAMES {
                    let exe = dir.join(name);
                    if exe.is_file() {
                        push_unique(&mut out, &mut seen, exe);
                    }
                }
            }
        }
    }

    // 2. Search roots: configured scan roots + common install locations.
    let mut roots: Vec<PathBuf> = Vec::new();
    roots.extend(extra_roots.iter().cloned());
    if let Some(v) = env::var_os("LOCALAPPDATA") {
        let local = PathBuf::from(&v);
        roots.push(local.join("Programs"));
        roots.push(local);
    }
    if let Some(v) = env::var_os("ProgramFiles") {
        roots.push(PathBuf::from(v));
    }
    if let Some(v) = env::var_os("ProgramFiles(x86)") {
        roots.push(PathBuf::from(v));
    }
    if let Some(v) = env::var_os("USERPROFILE") {
        roots.push(PathBuf::from(v));
    }
    // Fixed drive roots (catches layouts like `D:\llama-b13435-bin-win-cuda-13.5-x64`).
    for drive in crate::scanner::list_drive_roots() {
        roots.push(drive);
    }

    for root in &roots {
        if !root.is_dir() {
            continue;
        }
        // Known subdirectory names directly under the root.
        for hint in KNOWN_DIR_HINTS {
            let dir = root.join(hint);
            if dir.is_dir() {
                scan_llama_dir(&dir, 3, &mut out);
            }
        }
        // Any direct child whose name mentions "llama".
        if let Ok(entries) = fs::read_dir(root) {
            for entry in entries.flatten() {
                let file_type = match entry.file_type() {
                    Ok(t) => t,
                    Err(_) => continue,
                };
                if !file_type.is_dir() || file_type.is_symlink() {
                    continue;
                }
                let name = entry.file_name();
                let name = name.to_string_lossy();
                if looks_like_llama_dir(&name) {
                    scan_llama_dir(&entry.path(), 2, &mut out);
                }
            }
        }
    }

    out
}

/// Find and verify all `llama-server.exe` installations.
pub async fn find_servers(extra_roots: &[PathBuf]) -> Vec<PathBuf> {
    let candidates = collect_candidates(extra_roots);
    let mut verified = Vec::new();
    for exe in candidates {
        match run_version(&exe).await {
            Ok(version) => {
                log::info!("找到 llama-server: {} ({})", exe.display(), version.lines().next().unwrap_or(""));
                verified.push(exe);
            }
            Err(err) => {
                log::debug!("候选被拒绝 {}: {err}", exe.display());
            }
        }
    }
    verified
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collects_from_extra_root() {
        let tmp = std::env::temp_dir().join(format!("llamavalet-find-{}", uuid::Uuid::new_v4()));
        let bin = tmp.join("llama.cpp").join("build").join("bin");
        fs::create_dir_all(&bin).unwrap();
        fs::write(bin.join("llama-server.exe"), b"MZ").unwrap();
        let cands = collect_candidates(&[tmp.clone()]);
        assert!(cands.iter().any(|p| p.ends_with("llama-server.exe")), "candidates: {cands:?}");
        let _ = fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn run_version_rejects_missing_file() {
        assert!(run_version(Path::new(r"Z:\definitely\missing\llama-server.exe")).await.is_err());
    }
}

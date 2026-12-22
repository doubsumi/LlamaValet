//! Lightweight GPU VRAM query (NVIDIA via `nvidia-smi`), cached briefly.
//!
//! M4 will expand this into the full HardwareMonitor (CPU / RAM / GPU utilization).

use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

const CACHE_TTL: Duration = Duration::from_secs(30);

#[cfg(windows)]
fn hide_console(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn hide_console(_cmd: &mut Command) {}

/// Run `nvidia-smi` and sum the total VRAM (MiB → bytes) of all NVIDIA GPUs.
/// Returns `None` when no NVIDIA tool / GPU is available.
fn query_vram_total_bytes() -> Option<u64> {
    let mut cmd = Command::new("nvidia-smi");
    cmd.args(["--query-gpu=memory.total", "--format=csv,noheader,nounits"]);
    hide_console(&mut cmd);
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let mut total_mib: u64 = 0;
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mib: u64 = trimmed.parse().ok()?;
        total_mib = total_mib.saturating_add(mib);
    }
    if total_mib == 0 {
        None
    } else {
        Some(total_mib.saturating_mul(1024 * 1024))
    }
}

/// Total VRAM across NVIDIA GPUs in bytes, cached for 30 seconds.
pub fn vram_total_bytes() -> Option<u64> {
    static CACHE: OnceLock<Mutex<Option<(Instant, Option<u64>)>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(None));
    let mut guard = cache.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some((at, value)) = *guard {
        if at.elapsed() < CACHE_TTL {
            return value;
        }
    }
    let value = query_vram_total_bytes();
    *guard = Some((Instant::now(), value));
    value
}

/// Parse the maximum CUDA version reported by `nvidia-smi` output.
/// Handles both classic `CUDA Version: 12.4` and newer `CUDA UMD Version: 13.5` headers.
pub fn parse_cuda_version(text: &str) -> Option<String> {
    for line in text.lines() {
        let lower = line.to_ascii_lowercase();
        let Some(cuda_pos) = lower.find("cuda") else {
            continue;
        };
        let rest_lower = &lower[cuda_pos..];
        let Some(ver_pos) = rest_lower.find("version:") else {
            continue;
        };
        let after = &line[cuda_pos + ver_pos + "version:".len()..];
        let token = after
            .trim_start()
            .split(|c: char| !(c.is_ascii_digit() || c == '.'))
            .next()
            .unwrap_or("")
            .trim_matches('.');
        if token.is_empty() || !token.starts_with(|c: char| c.is_ascii_digit()) {
            continue;
        }
        let parts: Vec<&str> = token.split('.').filter(|p| !p.is_empty()).take(2).collect();
        if !parts.is_empty() {
            return Some(parts.join("."));
        }
    }
    None
}

/// Major CUDA version from a version string such as `13.5` or `12.4`.
pub fn cuda_major_of(version: &str) -> Option<u32> {
    version.split('.').next()?.parse().ok()
}

fn query_nvidia_smi_text() -> Option<String> {
    let mut cmd = Command::new("nvidia-smi");
    hide_console(&mut cmd);
    let output = cmd.output().ok()?;
    if !output.status.success() && output.stdout.is_empty() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout).to_string();
    if text.trim().is_empty() {
        None
    } else {
        Some(text)
    }
}

/// Driver CUDA version (e.g. `13.5`) reported by `nvidia-smi`, cached for 30 seconds.
pub fn cuda_version() -> Option<String> {
    static CACHE: OnceLock<Mutex<Option<(Instant, Option<String>)>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(None));
    let mut guard = cache.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some((at, value)) = guard.as_ref() {
        if at.elapsed() < CACHE_TTL {
            return value.clone();
        }
    }
    let value = query_nvidia_smi_text().and_then(|t| parse_cuda_version(&t));
    *guard = Some((Instant::now(), value.clone()));
    value
}

/// Pick a non-NVIDIA dedicated GPU (AMD Radeon RX/Pro or Intel Arc) from adapter names.
/// Integrated graphics (`Radeon(TM) Graphics`, Intel UHD/Iris) are ignored.
pub fn find_other_dedicated_gpu(names: &[String]) -> Option<String> {
    for raw in names {
        let name = raw.trim();
        if name.is_empty() {
            continue;
        }
        let lower = name.to_ascii_lowercase();
        if lower.contains("nvidia") || lower.contains("microsoft basic") {
            continue;
        }
        let amd_discrete = lower.contains("radeon")
            && !lower.contains("graphics")
            && !lower.contains("vega");
        let intel_discrete = lower.contains("intel") && lower.contains("arc");
        if amd_discrete || intel_discrete {
            return Some(name.to_string());
        }
    }
    None
}

fn query_video_controllers() -> Vec<String> {
    let mut cmd = Command::new("powershell.exe");
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name",
    ]);
    hide_console(&mut cmd);
    match cmd.output() {
        Ok(output) => String::from_utf8_lossy(&output.stdout)
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .map(str::to_string)
            .collect(),
        Err(_) => Vec::new(),
    }
}

/// Non-NVIDIA dedicated GPU name if one is present (queried once per process).
pub fn other_dedicated_gpu() -> Option<String> {
    static CACHE: OnceLock<Option<String>> = OnceLock::new();
    CACHE
        .get_or_init(|| find_other_dedicated_gpu(&query_video_controllers()))
        .clone()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cuda_version_parses_classic_and_umd_headers() {
        let classic = "+-----------------------------------------------------------------------------+\n| NVIDIA-SMI 550.54.14   Driver Version: 550.54.14   CUDA Version: 12.4 |";
        assert_eq!(parse_cuda_version(classic).as_deref(), Some("12.4"));
        assert_eq!(cuda_major_of("12.4"), Some(12));

        let umd = "| NVIDIA-SMI 621.24   KMD Version: 621.24   CUDA UMD Version: 13.5 |";
        assert_eq!(parse_cuda_version(umd).as_deref(), Some("13.5"));
        assert_eq!(cuda_major_of("13.5"), Some(13));

        assert_eq!(parse_cuda_version("no cuda info here"), None);
        assert_eq!(parse_cuda_version("CUDA Version: "), None);
    }

    #[test]
    fn other_dedicated_gpu_skips_integrated_adapters() {
        let names = vec![
            "Intel(R) UHD Graphics 770".to_string(),
            "AMD Radeon(TM) Graphics".to_string(),
            "Microsoft Basic Display Adapter".to_string(),
        ];
        assert_eq!(find_other_dedicated_gpu(&names), None);

        let names = vec![
            "Intel(R) UHD Graphics 770".to_string(),
            "AMD Radeon RX 7900 XTX".to_string(),
        ];
        assert_eq!(find_other_dedicated_gpu(&names).as_deref(), Some("AMD Radeon RX 7900 XTX"));

        let names = vec!["Intel(R) Arc(TM) A770 Graphics".to_string()];
        assert_eq!(
            find_other_dedicated_gpu(&names).as_deref(),
            Some("Intel(R) Arc(TM) A770 Graphics")
        );

        let names = vec!["NVIDIA GeForce RTX 4090".to_string()];
        assert_eq!(find_other_dedicated_gpu(&names), None);
    }
}

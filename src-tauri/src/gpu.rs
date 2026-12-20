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

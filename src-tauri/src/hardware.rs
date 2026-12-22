//! HardwareMonitor (M4, design doc §6.6): samples CPU / RAM (Windows APIs) and NVIDIA GPU
//! (`nvidia-smi`) every 2 seconds and caches the latest values in `AppState`.
//!
//! - CPU usage: `GetSystemTimes` deltas (kernel + user, minus idle) → average across all cores.
//! - Memory: `GlobalMemoryStatusEx` (used = total physical − available).
//! - GPU: `nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu`
//!   with a 1.5s timeout; missing tool / no GPU → `gpu_available = false` and the UI hides
//!   the GPU rows.

use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::state::AppState;
use crate::util::now_rfc3339_local;

const SAMPLE_INTERVAL: Duration = Duration::from_secs(2);
const NVIDIA_TIMEOUT: Duration = Duration::from_millis(1500);

/// Cached hardware sample returned by the `get_hardware_stats` command.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct HardwareStats {
    /// Average CPU usage over all cores in percent (0-100); `None` until two samples exist.
    pub cpu_usage_percent: Option<f32>,
    pub memory_used_bytes: u64,
    pub memory_total_bytes: u64,
    /// `true` only when `nvidia-smi` answered with at least one GPU.
    pub gpu_available: bool,
    pub gpu_name: Option<String>,
    pub gpu_utilization_percent: Option<f32>,
    pub gpu_memory_used_bytes: Option<u64>,
    pub gpu_memory_total_bytes: Option<u64>,
    pub gpu_temperature_c: Option<f32>,
    pub sampled_at: Option<String>,
}

impl Default for HardwareStats {
    fn default() -> Self {
        Self {
            cpu_usage_percent: None,
            memory_used_bytes: 0,
            memory_total_bytes: 0,
            gpu_available: false,
            gpu_name: None,
            gpu_utilization_percent: None,
            gpu_memory_used_bytes: None,
            gpu_memory_total_bytes: None,
            gpu_temperature_c: None,
            sampled_at: None,
        }
    }
}

/// Raw CPU tick counters from `GetSystemTimes` (100ns units).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CpuTimes {
    pub idle: u64,
    pub kernel: u64,
    pub user: u64,
}

/// Average CPU usage percent between two `GetSystemTimes` samples.
/// On Windows `kernel` time includes `idle` time, so busy = (kernel + user) − idle.
pub fn compute_cpu_percent(prev: &CpuTimes, cur: &CpuTimes) -> Option<f32> {
    let idle = cur.idle.saturating_sub(prev.idle);
    let kernel = cur.kernel.saturating_sub(prev.kernel);
    let user = cur.user.saturating_sub(prev.user);
    let total = kernel.saturating_add(user);
    if total == 0 {
        return None;
    }
    let busy = total.saturating_sub(idle.min(total));
    Some(((busy as f64 / total as f64) * 100.0).clamp(0.0, 100.0) as f32)
}

#[derive(Debug, Clone, PartialEq)]
struct GpuSample {
    name: String,
    utilization_percent: Option<f32>,
    memory_used_bytes: u64,
    memory_total_bytes: u64,
    temperature_c: Option<f32>,
}

fn parse_optional_f32(token: &str) -> Option<f32> {
    token.trim().parse::<f32>().ok().filter(|v| v.is_finite())
}

fn parse_optional_u64(token: &str) -> Option<u64> {
    token
        .trim()
        .parse::<f64>()
        .ok()
        .filter(|v| v.is_finite() && *v >= 0.0)
        .map(|v| v.round() as u64)
}

/// Parse `nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu
/// --format=csv,noheader,nounits` output. Aggregates multiple GPUs (memory summed, utilization
/// averaged, temperature maxed). Returns `None` when no valid GPU line exists.
fn parse_nvidia_smi(text: &str) -> Option<GpuSample> {
    let mut names: Vec<String> = Vec::new();
    let mut util_sum = 0.0f64;
    let mut util_count = 0u32;
    let mut temp_max: Option<f32> = None;
    let mut mem_used = 0u64;
    let mut mem_total = 0u64;
    let mut gpu_count = 0u32;

    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let parts: Vec<&str> = line.split(',').map(str::trim).collect();
        if parts.len() < 5 {
            continue;
        }
        let split = parts.len() - 4;
        let name = parts[..split].join(", ");
        let util = parse_optional_f32(parts[split]);
        let used = parse_optional_u64(parts[split + 1]);
        let total = parse_optional_u64(parts[split + 2]);
        let temp = parse_optional_f32(parts[split + 3]);
        let (Some(used), Some(total)) = (used, total) else {
            continue;
        };
        gpu_count += 1;
        if !name.is_empty() && !names.iter().any(|n| n == &name) {
            names.push(name);
        }
        if let Some(u) = util {
            util_sum += u as f64;
            util_count += 1;
        }
        if let Some(t) = temp {
            temp_max = Some(temp_max.map_or(t, |prev| prev.max(t)));
        }
        mem_used = mem_used.saturating_add(used * 1024 * 1024);
        mem_total = mem_total.saturating_add(total * 1024 * 1024);
    }

    if gpu_count == 0 {
        return None;
    }
    Some(GpuSample {
        name: names.join(" / "),
        utilization_percent: if util_count > 0 {
            Some(((util_sum / util_count as f64) as f32).clamp(0.0, 100.0))
        } else {
            None
        },
        memory_used_bytes: mem_used,
        memory_total_bytes: mem_total,
        temperature_c: temp_max,
    })
}

async fn query_gpu() -> Option<GpuSample> {
    let mut cmd = tokio::process::Command::new("nvidia-smi");
    cmd.args([
        "--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu",
        "--format=csv,noheader,nounits",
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
    let output = tokio::time::timeout(NVIDIA_TIMEOUT, cmd.output()).await.ok()?.ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    parse_nvidia_smi(&text)
}

#[cfg(windows)]
fn sample_system(prev: &mut Option<CpuTimes>) -> (Option<f32>, u64, u64) {
    use std::mem::size_of;
    use windows_sys::Win32::Foundation::FILETIME;
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    use windows_sys::Win32::System::Threading::GetSystemTimes;

    let mut cpu = None;
    let zero = FILETIME {
        dwLowDateTime: 0,
        dwHighDateTime: 0,
    };
    let mut idle = zero;
    let mut kernel = zero;
    let mut user = zero;
    // SAFETY: all three pointers are valid, writable FILETIME structs for the call duration.
    let ok = unsafe { GetSystemTimes(&mut idle, &mut kernel, &mut user) };
    if ok != 0 {
        let to_u64 = |t: FILETIME| ((t.dwHighDateTime as u64) << 32) | t.dwLowDateTime as u64;
        let cur = CpuTimes {
            idle: to_u64(idle),
            kernel: to_u64(kernel),
            user: to_u64(user),
        };
        if let Some(previous) = *prev {
            cpu = compute_cpu_percent(&previous, &cur);
        }
        *prev = Some(cur);
    }

    let mut mem = MEMORYSTATUSEX {
        dwLength: size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    // SAFETY: `mem` is a properly sized and initialized MEMORYSTATUSEX.
    let mem_ok = unsafe { GlobalMemoryStatusEx(&mut mem) };
    if mem_ok != 0 {
        let total = mem.ullTotalPhys;
        let used = mem.ullTotalPhys.saturating_sub(mem.ullAvailPhys);
        (cpu, used, total)
    } else {
        (cpu, 0, 0)
    }
}

#[cfg(not(windows))]
fn sample_system(_prev: &mut Option<CpuTimes>) -> (Option<f32>, u64, u64) {
    (None, 0, 0)
}

/// `(total_physical_bytes, available_physical_bytes)` from `GlobalMemoryStatusEx`.
#[cfg(windows)]
pub fn memory_status() -> (u64, u64) {
    use std::mem::size_of;
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};

    let mut mem = MEMORYSTATUSEX {
        dwLength: size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    // SAFETY: `mem` is a properly sized and initialized MEMORYSTATUSEX.
    if unsafe { GlobalMemoryStatusEx(&mut mem) } != 0 {
        (mem.ullTotalPhys, mem.ullAvailPhys)
    } else {
        (0, 0)
    }
}

#[cfg(not(windows))]
pub fn memory_status() -> (u64, u64) {
    (0, 0)
}

/// Total physical memory in bytes (0 when the API is unavailable). Used by M7 onboarding
/// before the first 2-second hardware sample has landed.
pub fn total_ram_bytes() -> u64 {
    memory_status().0
}

/// Take one hardware sample, cache it in `AppState`, and return it.
pub async fn sample_once(state: &AppState, prev_cpu: &mut Option<CpuTimes>) -> HardwareStats {
    let (cpu, mem_used, mem_total) = sample_system(prev_cpu);
    let gpu = query_gpu().await;
    let stats = HardwareStats {
        cpu_usage_percent: cpu,
        memory_used_bytes: mem_used,
        memory_total_bytes: mem_total,
        gpu_available: gpu.is_some(),
        gpu_name: gpu.as_ref().map(|g| g.name.clone()).filter(|n| !n.is_empty()),
        gpu_utilization_percent: gpu.as_ref().and_then(|g| g.utilization_percent),
        gpu_memory_used_bytes: gpu.as_ref().map(|g| g.memory_used_bytes),
        gpu_memory_total_bytes: gpu.as_ref().map(|g| g.memory_total_bytes),
        gpu_temperature_c: gpu.as_ref().and_then(|g| g.temperature_c),
        sampled_at: Some(now_rfc3339_local()),
    };
    *state.hardware() = stats.clone();
    stats
}

/// Latest cached hardware sample.
pub fn current(state: &AppState) -> HardwareStats {
    state.hardware().clone()
}

/// Spawn the 2-second hardware sampling loop.
pub fn spawn(state: Arc<AppState>) {
    tauri::async_runtime::spawn(async move {
        let mut prev_cpu: Option<CpuTimes> = None;
        loop {
            sample_once(&state, &mut prev_cpu).await;
            tokio::time::sleep(SAMPLE_INTERVAL).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cpu_percent_uses_kernel_plus_user_minus_idle() {
        let prev = CpuTimes {
            idle: 1_000,
            kernel: 2_000,
            user: 1_000,
        };
        // kernel delta 1000 (includes 600 idle), user delta 1000 → total 2000, busy 1400 → 70%
        let cur = CpuTimes {
            idle: 1_600,
            kernel: 3_000,
            user: 2_000,
        };
        let pct = compute_cpu_percent(&prev, &cur).unwrap();
        assert!((pct - 70.0).abs() < 0.01);
        // Identical samples → no ticks elapsed → unknown.
        assert_eq!(compute_cpu_percent(&prev, &prev), None);
    }

    #[test]
    fn parses_nvidia_smi_single_gpu() {
        let gpu = parse_nvidia_smi("NVIDIA GeForce RTX 5060 Ti, 37, 2048, 16311, 52.5\n").unwrap();
        assert_eq!(gpu.name, "NVIDIA GeForce RTX 5060 Ti");
        assert_eq!(gpu.utilization_percent, Some(37.0));
        assert_eq!(gpu.memory_used_bytes, 2048 * 1024 * 1024);
        assert_eq!(gpu.memory_total_bytes, 16311 * 1024 * 1024);
        assert_eq!(gpu.temperature_c, Some(52.5));
    }

    #[test]
    fn aggregates_multiple_gpus_and_handles_na() {
        let text = "\
NVIDIA A, 20, 1000, 8000, 40
NVIDIA A, 60, 3000, 8000, 55
";
        let gpu = parse_nvidia_smi(text).unwrap();
        assert_eq!(gpu.name, "NVIDIA A");
        assert_eq!(gpu.utilization_percent, Some(40.0));
        assert_eq!(gpu.memory_used_bytes, 4000 * 1024 * 1024);
        assert_eq!(gpu.memory_total_bytes, 16000 * 1024 * 1024);
        assert_eq!(gpu.temperature_c, Some(55.0));

        let na = parse_nvidia_smi("NVIDIA A, [N/A], 100, 8000, [N/A]").unwrap();
        assert_eq!(na.utilization_percent, None);
        assert_eq!(na.temperature_c, None);
    }

    #[test]
    fn missing_or_invalid_nvidia_output_degrades() {
        assert!(parse_nvidia_smi("").is_none());
        assert!(parse_nvidia_smi("NVIDIA-SMI has failed").is_none());
        assert!(parse_nvidia_smi("NVIDIA A, 10, [N/A], 8000, 30").is_none());
    }
}

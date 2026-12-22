//! Hardware-aware context-length planning.
//!
//! Modern agents expect at least 32K tokens of context, while a fixed 4K default forces constant
//! compaction and a too-large context can exhaust VRAM/RAM. Auto mode resolves at launch from:
//! - model native context (`{arch}.context_length`),
//! - estimated KV cache bytes per token from GGUF attention metadata,
//! - expected VRAM/RAM share for the configured offload and currently free memory.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::hardware::{self, HardwareStats};
use crate::models::{extra_args_has_cpu_moe, ModelEntry};
use crate::state::AppState;

/// Preferred ceiling for automatic sizing.
pub const MAX_AUTO_CTX: u32 = 131_072;
/// Minimum context recommended for mainstream agents.
pub const MIN_AGENT_CTX: u32 = 32_768;
/// Candidate context tiers (descending). The model's capped native context is tried first.
pub const AUTO_CTX_TIERS: &[u32] = &[131_072, 65_536, 32_768, 16_384, 8_192, 4_096, 2_048, 1_024];

/// VRAM kept free for compute buffers / display / runtime allocations.
pub const GPU_RUNTIME_RESERVE_BYTES: u64 = 1280 * 1024 * 1024;
/// System RAM kept free for the OS + app runtime when weights or KV live in RAM.
pub const RAM_RUNTIME_RESERVE_BYTES: u64 = 2 * 1024 * 1024 * 1024;
/// For `--n-cpu-moe`, routed experts go to CPU RAM; non-expert GPU share estimated at 25%.
pub const MOE_GPU_WEIGHT_PERCENT: u64 = 25;

const GIB: u64 = 1024 * 1024 * 1024;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct MemorySnapshot {
    pub ram_total_bytes: u64,
    pub ram_available_bytes: u64,
    pub vram_total_bytes: Option<u64>,
    pub vram_free_bytes: Option<u64>,
}

impl MemorySnapshot {
    pub fn from_hardware(hw: &HardwareStats) -> Self {
        let (vram_total, vram_free) = if hw.gpu_available {
            match hw.gpu_memory_total_bytes.filter(|t| *t > 0) {
                Some(total) => (
                    Some(total),
                    Some(total.saturating_sub(hw.gpu_memory_used_bytes.unwrap_or(0))),
                ),
                None => (None, None),
            }
        } else {
            (None, None)
        };
        Self {
            ram_total_bytes: hw.memory_total_bytes,
            ram_available_bytes: hw.memory_total_bytes.saturating_sub(hw.memory_used_bytes),
            vram_total_bytes: vram_total,
            vram_free_bytes: vram_free,
        }
    }

    /// Latest memory state; falls back to direct system queries before the first sample lands.
    pub fn current(state: &AppState) -> Self {
        let hw = hardware::current(state);
        let mut snap = Self::from_hardware(&hw);
        if snap.ram_total_bytes == 0 {
            let (total, available) = hardware::memory_status();
            snap.ram_total_bytes = total;
            snap.ram_available_bytes = available;
        }
        if snap.vram_total_bytes.is_none() {
            if let Some(total) = crate::gpu::vram_total_bytes() {
                snap.vram_total_bytes = Some(total);
                // No used-memory sample yet: reserve ~2 GiB for the desktop/driver baseline.
                snap.vram_free_bytes = Some(total.saturating_sub(2 * GIB));
            }
        }
        snap
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ContextPlan {
    pub auto: bool,
    /// Effective context for this launch / preview.
    pub ctx_size: u32,
    /// Stored/fallback model value (`models.json` `ctx_size`).
    pub configured_ctx_size: u32,
    pub native_context: Option<u32>,
    /// Uppermost context auto mode will consider (capped native / fallback).
    pub auto_ceiling: u32,
    pub kv_bytes_per_token: Option<u64>,
    pub kv_known: bool,
    pub estimated_kv_bytes: u64,
    pub kv_budget_bytes: u64,
    /// Auto: chosen tier fits estimate. Manual: KV + model fit the estimate.
    pub fits_budget: bool,
    /// Auto was forced below the capped native context by the memory budget.
    pub budget_limited: bool,
    /// Model weights (+ minimum reserves) fit the expected devices.
    pub model_fits_memory: bool,
    pub memory_known: bool,
    /// `gpu` | `gpu_kv_cpu` | `moe_cpu_experts` | `mixed` | `cpu`
    pub route: String,
    /// Auto mode will add `--no-kv-offload` (KV cache in system RAM).
    pub kv_offload_cpu: bool,
    pub ram_total_bytes: u64,
    pub ram_available_bytes: u64,
    pub vram_total_bytes: Option<u64>,
    pub vram_free_bytes: Option<u64>,
}

#[derive(Debug, Clone, Copy)]
struct ModelShape {
    native_context: Option<u32>,
    block_count: Option<u32>,
    kv_bytes_per_token: Option<u64>,
}

fn model_shape(model: &ModelEntry) -> ModelShape {
    let mut shape = ModelShape {
        native_context: model.native_context,
        block_count: model.block_count,
        kv_bytes_per_token: model.kv_bytes_per_token,
    };
    if shape.native_context.is_some()
        && shape.block_count.is_some()
        && shape.kv_bytes_per_token.is_some()
    {
        return shape;
    }
    if let Some(meta) = crate::gguf::read_meta(Path::new(&model.primary_file)) {
        if shape.native_context.is_none() {
            shape.native_context = meta.context_length;
        }
        if shape.block_count.is_none() {
            shape.block_count = meta.block_count;
        }
        if shape.kv_bytes_per_token.is_none() {
            shape.kv_bytes_per_token = meta.kv_bytes_per_token();
        }
    }
    shape
}

fn extra_args_has_flag(extra_args: &[String], names: &[&str]) -> bool {
    extra_args.iter().any(|raw| {
        let token = raw.trim();
        let head = token.split('=').next().unwrap_or("").to_ascii_lowercase();
        names.iter().any(|name| head == *name)
    })
}

#[derive(Debug, Clone, Copy)]
struct BudgetEstimate {
    kv_budget_bytes: u64,
    model_fits_memory: bool,
    route: &'static str,
    kv_offload_cpu: bool,
    memory_known: bool,
}

fn scaled_room(value: u64, part_of_whole: f64) -> u64 {
    if part_of_whole <= 0.0 {
        return u64::MAX;
    }
    let scaled = value as f64 / part_of_whole;
    if scaled.is_finite() && scaled < u64::MAX as f64 {
        scaled as u64
    } else {
        u64::MAX
    }
}

fn cpu_budget(weights: u64, ram_available: u64) -> (u64, bool) {
    let needed = weights.saturating_add(RAM_RUNTIME_RESERVE_BYTES);
    (ram_available.saturating_sub(needed), ram_available >= needed)
}

fn estimate_budget(
    model: &ModelEntry,
    blocks: Option<u32>,
    n_gpu_layers: i64,
    extra_args: &[String],
    mem: &MemorySnapshot,
) -> BudgetEstimate {
    let weights = model.size_bytes;
    let kv_cpu_forced = extra_args_has_flag(extra_args, &["-nkvo", "--no-kv-offload"]);
    let kv_gpu_forced = extra_args_has_flag(extra_args, &["-kvo", "--kv-offload"]);
    let vram_free = mem.vram_free_bytes.unwrap_or(0);
    let has_gpu = mem.vram_total_bytes.is_some_and(|t| t > 0) && vram_free > 0;

    // CPU-only route (explicit n_gpu_layers=0, or no usable GPU).
    if n_gpu_layers == 0 || !has_gpu {
        let (budget, fits) = cpu_budget(weights, mem.ram_available_bytes);
        return BudgetEstimate {
            kv_budget_bytes: budget,
            model_fits_memory: fits,
            route: "cpu",
            kv_offload_cpu: false,
            memory_known: mem.ram_total_bytes > 0,
        };
    }

    // MoE with routed experts on CPU (`--n-cpu-moe`): shared weights stay on GPU.
    if extra_args_has_cpu_moe(extra_args) {
        let gpu_weights = ((weights as u128 * MOE_GPU_WEIGHT_PERCENT as u128) / 100) as u64;
        let cpu_weights = weights.saturating_sub(gpu_weights);
        let gpu_need = gpu_weights.saturating_add(GPU_RUNTIME_RESERVE_BYTES);
        let gpu_fit = vram_free >= gpu_need;
        let (cpu_kv_budget, cpu_fit) = cpu_budget(cpu_weights, mem.ram_available_bytes);
        if gpu_fit {
            let gpu_room = vram_free.saturating_sub(gpu_need);
            return if kv_cpu_forced {
                BudgetEstimate {
                    kv_budget_bytes: cpu_kv_budget,
                    model_fits_memory: cpu_fit,
                    route: "moe_cpu_experts",
                    kv_offload_cpu: true,
                    memory_known: mem.vram_total_bytes.is_some(),
                }
            } else {
                BudgetEstimate {
                    kv_budget_bytes: gpu_room,
                    model_fits_memory: cpu_fit,
                    route: "moe_cpu_experts",
                    kv_offload_cpu: false,
                    memory_known: mem.vram_total_bytes.is_some(),
                }
            };
        }
        let (budget, _fits) = cpu_budget(weights, mem.ram_available_bytes);
        return BudgetEstimate {
            kv_budget_bytes: if kv_cpu_forced { budget } else { 0 },
            model_fits_memory: false,
            route: "cpu",
            kv_offload_cpu: kv_cpu_forced,
            memory_known: mem.ram_total_bytes > 0,
        };
    }

    // Dense / standard MoE: estimate the fraction of layers offloaded to the GPU.
    let frac = if n_gpu_layers < 0 {
        let need = weights.saturating_add(GPU_RUNTIME_RESERVE_BYTES);
        if vram_free >= need {
            1.0
        } else {
            let room = vram_free.saturating_sub(GPU_RUNTIME_RESERVE_BYTES);
            (room as f64 / weights.max(1) as f64).clamp(0.0, 1.0)
        }
    } else if let Some(blocks) = blocks.filter(|b| *b > 0) {
        (n_gpu_layers as f64 / blocks as f64).clamp(0.0, 1.0)
    } else if n_gpu_layers >= 999 {
        1.0
    } else {
        0.0
    };

    if frac <= 0.0 {
        let (budget, fits) = cpu_budget(weights, mem.ram_available_bytes);
        return BudgetEstimate {
            kv_budget_bytes: budget,
            model_fits_memory: fits,
            route: "cpu",
            kv_offload_cpu: false,
            memory_known: mem.ram_total_bytes > 0,
        };
    }

    let gpu_weights = (weights as f64 * frac) as u64;
    let cpu_weights = weights.saturating_sub(gpu_weights);
    let gpu_need = gpu_weights.saturating_add(GPU_RUNTIME_RESERVE_BYTES);
    let gpu_weight_fit = vram_free >= gpu_need;
    let gpu_room = vram_free.saturating_sub(gpu_need);
    let cpu_frac = 1.0 - frac;
    let (cpu_room, cpu_fit) = if cpu_weights > 0 {
        let needed = cpu_weights.saturating_add(RAM_RUNTIME_RESERVE_BYTES);
        (
            mem.ram_available_bytes.saturating_sub(needed),
            mem.ram_available_bytes >= needed,
        )
    } else {
        (u64::MAX, true)
    };
    let model_fits = gpu_weight_fit && cpu_fit;
    let route = if frac >= 0.999 {
        "gpu"
    } else {
        "mixed"
    };
    let memory_known = mem.vram_total_bytes.is_some();

    if kv_cpu_forced {
        // All KV cache in system RAM: GPU holds only its weights; CPU also holds its weight share.
        let kv_budget = if cpu_weights > 0 {
            cpu_room
        } else {
            mem.ram_available_bytes
                .saturating_sub(RAM_RUNTIME_RESERVE_BYTES)
        };
        let kv_route = if route == "gpu" { "gpu_kv_cpu" } else { route };
        return BudgetEstimate {
            kv_budget_bytes: kv_budget,
            model_fits_memory: model_fits,
            route: kv_route,
            kv_offload_cpu: true,
            memory_known: memory_known && mem.ram_total_bytes > 0,
        };
    }
    if kv_gpu_forced {
        // All KV cache on GPU: gpu_weights + KV <= free VRAM - reserve.
        return BudgetEstimate {
            kv_budget_bytes: if gpu_weight_fit { gpu_room } else { 0 },
            model_fits_memory: model_fits,
            route,
            kv_offload_cpu: false,
            memory_known,
        };
    }
    // Default KV placement follows the offloaded layer fraction.
    let gpu_part = if frac > 0.0 {
        scaled_room(gpu_room, frac)
    } else {
        u64::MAX
    };
    let cpu_part = if cpu_frac > 1e-6 {
        scaled_room(cpu_room, cpu_frac)
    } else {
        u64::MAX
    };
    BudgetEstimate {
        kv_budget_bytes: gpu_part.min(cpu_part),
        model_fits_memory: model_fits,
        route,
        kv_offload_cpu: false,
        memory_known,
    }
}

fn auto_ceiling(shape: &ModelShape) -> u32 {
    match (shape.native_context, shape.kv_bytes_per_token) {
        (Some(native), _) if native > 0 => native.min(MAX_AUTO_CTX),
        (None, Some(_)) => 32_768,
        _ => 8_192,
    }
}

fn choose_tier(cap: u32, kv_bytes_per_token: u64, budget: u64) -> (u32, bool) {
    let cap = cap.max(128);
    let mut candidates: Vec<u32> = vec![cap];
    for tier in AUTO_CTX_TIERS {
        if *tier < cap {
            candidates.push(*tier);
        }
    }
    for ctx in &candidates {
        let need = kv_bytes_per_token.saturating_mul(*ctx as u64);
        if need <= budget {
            return (*ctx, true);
        }
    }
    let floor = cap.min(*AUTO_CTX_TIERS.last().unwrap_or(&1_024));
    (floor.max(128), false)
}

/// Resolve a context plan for a launch (or preview with overrides).
/// `override_ctx = Some(n)` forces manual context for this launch; `None` follows auto mode.
pub fn plan_for_launch(
    model: &ModelEntry,
    n_gpu_layers: i64,
    extra_args: &[String],
    mem: MemorySnapshot,
    override_ctx: Option<u32>,
) -> ContextPlan {
    let shape = model_shape(model);
    let auto = override_ctx.is_none() && model.ctx_size_auto_enabled();
    let ceiling = auto_ceiling(&shape);
    let mut estimate = estimate_budget(model, shape.block_count, n_gpu_layers, extra_args, &mem);
    let kv_per = shape.kv_bytes_per_token;
    let kv_cpu_forced = extra_args_has_flag(extra_args, &["-nkvo", "--no-kv-offload"]);
    let kv_gpu_forced = extra_args_has_flag(extra_args, &["-kvo", "--kv-offload"]);

    let ctx_size: u32;
    let fits_budget: bool;
    let mut budget_limited = false;

    if auto {
        if !estimate.memory_known {
            ctx_size = ceiling.min(8_192).max(128);
            fits_budget = false;
        } else if let Some(kv) = kv_per {
            let (mut chosen, mut chosen_fits) = choose_tier(ceiling, kv, estimate.kv_budget_bytes);
            // If full-GPU weights fit but VRAM holds only a small KV cache, move just the KV
            // cache to RAM (`--no-kv-offload`) when that reaches an agent-friendly context.
            if chosen < MIN_AGENT_CTX
                && estimate.route == "gpu"
                && estimate.model_fits_memory
                && !kv_cpu_forced
                && !kv_gpu_forced
            {
                let cpu_kv_budget = mem
                    .ram_available_bytes
                    .saturating_sub(RAM_RUNTIME_RESERVE_BYTES);
                let (alt, alt_fits) = choose_tier(ceiling, kv, cpu_kv_budget);
                if alt >= MIN_AGENT_CTX && alt > chosen && alt_fits {
                    chosen = alt;
                    chosen_fits = true;
                    estimate.kv_budget_bytes = cpu_kv_budget;
                    estimate.kv_offload_cpu = true;
                    estimate.route = "gpu_kv_cpu";
                }
            }
            budget_limited = chosen < ceiling && chosen_fits;
            ctx_size = chosen;
            fits_budget = chosen_fits && estimate.model_fits_memory;
        } else {
            ctx_size = ceiling.min(8_192).max(128);
            fits_budget = estimate.model_fits_memory;
        }
    } else {
        let requested = override_ctx.unwrap_or(model.ctx_size).clamp(128, 4_194_304);
        ctx_size = requested;
        fits_budget = match kv_per {
            Some(kv) => {
                let need = kv.saturating_mul(requested as u64);
                estimate.kv_offload_cpu
                    || (estimate.memory_known
                        && estimate.model_fits_memory
                        && need <= estimate.kv_budget_bytes)
            }
            None => false,
        };
    }

    let estimated_kv_bytes = kv_per
        .map(|kv| kv.saturating_mul(ctx_size as u64))
        .unwrap_or(0);

    ContextPlan {
        auto,
        ctx_size,
        configured_ctx_size: model.ctx_size,
        native_context: shape.native_context,
        auto_ceiling: ceiling,
        kv_bytes_per_token: kv_per,
        kv_known: kv_per.is_some(),
        estimated_kv_bytes,
        kv_budget_bytes: estimate.kv_budget_bytes,
        fits_budget,
        budget_limited,
        model_fits_memory: estimate.model_fits_memory,
        memory_known: estimate.memory_known,
        route: estimate.route.to_string(),
        kv_offload_cpu: estimate.kv_offload_cpu,
        ram_total_bytes: mem.ram_total_bytes,
        ram_available_bytes: mem.ram_available_bytes,
        vram_total_bytes: mem.vram_total_bytes,
        vram_free_bytes: mem.vram_free_bytes,
    }
}

/// Resolve with the model's own defaults (applies the large-MoE CPU-offload default first).
pub fn plan_for_model(model: &ModelEntry, mem: MemorySnapshot) -> ContextPlan {
    let mut prepared = model.clone();
    if prepared.is_moe {
        crate::models::apply_moe_defaults(&mut prepared, mem.vram_total_bytes);
    }
    plan_for_launch(&prepared, prepared.n_gpu_layers, &prepared.extra_args, mem, None)
}

/// Clone models with the effective context in `ctx_size` for UI / Agent config.
pub fn enrich_for_display(
    models: &[ModelEntry],
    mem: MemorySnapshot,
    active: Option<(&str, u32)>,
) -> Vec<ModelEntry> {
    models
        .iter()
        .map(|model| {
            let mut out = model.clone();
            if model.ctx_size_auto_enabled() {
                let active_ctx = active
                    .filter(|(id, _)| *id == model.id.as_str())
                    .map(|(_, ctx)| ctx);
                out.ctx_size = active_ctx.unwrap_or_else(|| plan_for_model(model, mem).ctx_size);
            }
            out
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Config;

    fn sample(size: u64, native: u32, blocks: u32, kv: u64) -> ModelEntry {
        let cfg = Config::default();
        let mut m = ModelEntry::from_files(
            "Test-7B-Q4_K_M".into(),
            "D:/models/Test-7B-Q4_K_M.gguf".into(),
            vec!["D:/models/Test-7B-Q4_K_M.gguf".into()],
            size,
            &cfg,
        );
        m.native_context = Some(native);
        m.block_count = Some(blocks);
        m.kv_bytes_per_token = Some(kv);
        m
    }

    fn mem(ram_gb: u64, avail_gb: u64, vram_gb: u64, vram_free_gb: f64) -> MemorySnapshot {
        MemorySnapshot {
            ram_total_bytes: ram_gb * GIB,
            ram_available_bytes: avail_gb * GIB,
            vram_total_bytes: Some(vram_gb * GIB),
            vram_free_bytes: Some((vram_free_gb * GIB as f64) as u64),
        }
    }

    #[test]
    fn auto_falls_back_to_kv_in_ram_for_agent_context() {
        let m = sample(12 * GIB, 131_072, 48, 196_608);
        let p = plan_for_launch(&m, 999, &[], mem(32, 20, 16, 15.0), None);
        assert!(p.auto);
        assert_eq!(p.ctx_size, 65_536);
        assert_eq!(p.route, "gpu_kv_cpu");
        assert!(p.kv_offload_cpu);
        assert!(p.fits_budget);
        assert!(p.budget_limited);
    }

    #[test]
    fn auto_uses_gpu_kv_when_it_fits() {
        let m = sample(5 * GIB, 262_144, 32, 32_768);
        let p = plan_for_launch(&m, 999, &[], mem(32, 20, 16, 15.0), None);
        assert_eq!(p.ctx_size, 131_072);
        assert_eq!(p.route, "gpu");
        assert!(!p.kv_offload_cpu);
        assert!(p.fits_budget);
        assert!(!p.budget_limited);
    }

    #[test]
    fn auto_reduces_context_when_vram_is_tight() {
        let m = sample(5 * GIB, 262_144, 32, 32_768);
        let p = plan_for_launch(&m, 999, &[], mem(32, 2, 8, 6.75), None);
        assert_eq!(p.ctx_size, 16_384);
        assert!(p.fits_budget);
        assert!(p.budget_limited);
        assert!(!p.kv_offload_cpu);
    }

    #[test]
    fn manual_context_is_not_rewritten() {
        let mut m = sample(5 * GIB, 262_144, 32, 32_768);
        m.ctx_size_auto = Some(false);
        m.ctx_size = 65_536;
        let p = plan_for_launch(&m, 999, &[], mem(32, 20, 8, 6.75), None);
        assert!(!p.auto);
        assert_eq!(p.ctx_size, 65_536);
        assert!(!p.fits_budget);
        assert!(!p.budget_limited);
        assert!(!p.kv_offload_cpu);
    }

    #[test]
    fn cpu_route_uses_system_ram_budget() {
        let m = sample(5 * GIB, 262_144, 32, 32_768);
        let p = plan_for_launch(&m, 999, &[], mem(64, 60, 0, 0.0), None);
        assert_eq!(p.route, "cpu");
        assert_eq!(p.ctx_size, 131_072);
        assert!(p.fits_budget);
    }

    #[test]
    fn moe_cpu_offload_counts_gpu_shared_weights() {
        let mut m = sample(20 * GIB, 262_144, 40, 32_768);
        m.is_moe = true;
        let args = vec!["--n-cpu-moe".to_string(), "999".to_string()];
        let p = plan_for_launch(&m, -1, &args, mem(32, 20, 16, 15.0), None);
        assert_eq!(p.route, "moe_cpu_experts");
        assert_eq!(p.ctx_size, 131_072);
        assert!(p.model_fits_memory);
        assert!(p.fits_budget);
    }

    #[test]
    fn unknown_metadata_uses_conservative_context() {
        let cfg = Config::default();
        let m = ModelEntry::from_files(
            "Unknown-Q4_K_M".into(),
            "Z:/missing/Unknown-Q4_K_M.gguf".into(),
            vec!["Z:/missing/Unknown-Q4_K_M.gguf".into()],
            5 * GIB,
            &cfg,
        );
        let p = plan_for_launch(&m, 999, &[], mem(32, 20, 16, 15.0), None);
        assert!(!p.kv_known);
        assert_eq!(p.ctx_size, 8_192);
    }

    #[test]
    fn enrich_uses_active_launched_context() {
        let m = sample(5 * GIB, 262_144, 32, 32_768);
        let mut manual = m.clone();
        manual.id = "manual".into();
        manual.ctx_size_auto = Some(false);
        manual.ctx_size = 4_096;
        let out = enrich_for_display(
            &[m.clone(), manual],
            mem(32, 20, 16, 15.0),
            Some((m.id.as_str(), 16_000)),
        );
        assert_eq!(out[0].ctx_size, 16_000);
        assert_eq!(out[1].ctx_size, 4_096);
    }
}

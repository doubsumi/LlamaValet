//! MetricsCollector + StatsManager (M4, design doc §6.5 / §6.8).
//!
//! While the active instance is `Running`, a background task polls
//! `http://127.0.0.1:8080/metrics` (Prometheus text) and `/slots` every second:
//! - the parsed values are stored as the active instance's live `MetricsSnapshot`;
//! - counter deltas (current totals − previous totals) are added to `stats.json`
//!   (`global` + `per_model[model_name]`), because `/metrics` counters restart from 0
//!   whenever llama-server is restarted;
//! - `stats.json` is flushed atomically every 5 seconds while dirty and immediately when
//!   the instance stops / fails.
//!
//! If `/metrics` is unavailable the collector degrades to `/slots` (slot occupancy only)
//! and keeps the previous snapshot's counters. Requests completed through the routing
//! proxy are counted separately (`record_request`) since `b13435` has no `requests_total`
//! counter (see `docs/llama-cpp-compat.md`).

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::config::LLAMA_SERVER_PORT;
use crate::process::{InstanceInfo, InstanceState};
use crate::state::AppState;
use crate::util::now_rfc3339_local;

const SAMPLE_INTERVAL: Duration = Duration::from_millis(1000);
const STATS_FLUSH_INTERVAL: Duration = Duration::from_secs(5);
const SCRAPE_TIMEOUT: Duration = Duration::from_millis(1200);
const FINAL_SCRAPE_TIMEOUT: Duration = Duration::from_millis(600);

/// Live values parsed from one `/metrics` + `/slots` scrape (design doc §5.4, extended
/// with the fields this llama.cpp build actually exports).
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(default)]
pub struct MetricsSnapshot {
    /// Cumulative prompt tokens processed by this instance (`llamacpp:prompt_tokens_total`).
    pub prompt_tokens_total: u64,
    /// Cumulative generated tokens (`llamacpp:tokens_predicted_total`).
    pub generated_tokens_total: u64,
    /// Prompt processing speed in tokens/second (`llamacpp:prompt_tokens_seconds`).
    pub prompt_tokens_seconds: f64,
    /// Generation speed in tokens/second (`llamacpp:predicted_tokens_seconds`).
    pub predicted_tokens_seconds: f64,
    /// KV cache usage ratio 0..1 when the build exports it.
    pub kv_cache_usage_ratio: Option<f64>,
    /// Requests currently being processed (`llamacpp:requests_processing`).
    pub requests_processing: u32,
    /// Requests waiting in the server queue (`llamacpp:requests_deferred`).
    pub requests_deferred: u32,
    /// `(used_slots, total_slots)` derived from `/slots` (`is_processing` flags).
    pub concurrent_slots: Option<(u32, u32)>,
    /// Live generation speed (tokens/s) computed from `/slots` `next_token.n_decoded` deltas
    /// while a request is decoding. In build b13435 `/metrics` counters only update when a
    /// request finishes, so this is what makes speed visible *during* streaming.
    pub live_generation_tps: Option<f64>,
    /// Tokens decoded so far for the in-flight request(s) (sum of `/slots` `n_decoded`).
    pub live_generation_tokens: Option<u64>,
    pub sampled_at: String,
    /// Last raw `/metrics` body (shown in the session page's "raw metrics" panel).
    pub raw: String,
}

/// Summary of one `GET /slots` response.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SlotState {
    pub used: u32,
    pub total: u32,
    pub processing_slots: u32,
    /// Sum of `next_token[].n_decoded` across processing slots (live decode progress).
    pub live_decoded: u64,
}

/// Per-process baseline for deriving live decode speed from `/slots`.
#[derive(Debug, Clone, Default)]
pub struct LiveGenState {
    pub pid: Option<u32>,
    pub last_decoded: u64,
    pub last_at: Option<std::time::Instant>,
}

/// Differential baseline for `/metrics` counters of the current process.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct MetricsBaseline {
    pub pid: Option<u32>,
    pub prompt_tokens_total: u64,
    pub generated_tokens_total: u64,
}

/// Parse Prometheus exposition text into `metric name → value` (labels stripped).
pub fn parse_prometheus(text: &str) -> BTreeMap<String, f64> {
    let mut map = BTreeMap::new();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let mut parts = line.split_whitespace();
        let Some(name_token) = parts.next() else {
            continue;
        };
        let Some(value_token) = parts.next() else {
            continue;
        };
        let Ok(value) = value_token.parse::<f64>() else {
            continue;
        };
        if !value.is_finite() {
            continue;
        }
        let name = match name_token.find('{') {
            Some(idx) => &name_token[..idx],
            None => name_token,
        };
        // Target metrics are unlabeled; for labeled families keep the largest value so
        // duplicates never hide data (only used for display metrics, not counters here).
        map.entry(name.to_string())
            .and_modify(|existing: &mut f64| {
                if value > *existing {
                    *existing = value;
                }
            })
            .or_insert(value);
    }
    map
}

fn metric(map: &BTreeMap<String, f64>, key: &str) -> Option<f64> {
    map.get(key).copied()
}

fn non_negative_round(value: Option<f64>) -> u64 {
    value.filter(|v| v.is_finite() && *v > 0.0).map(|v| v.round() as u64).unwrap_or(0)
}

fn non_negative_u32(value: Option<f64>) -> u32 {
    value
        .filter(|v| v.is_finite() && *v > 0.0)
        .map(|v| v.round().min(u32::MAX as f64) as u32)
        .unwrap_or(0)
}

fn positive_f64(value: Option<f64>) -> f64 {
    value.filter(|v| v.is_finite() && *v > 0.0).unwrap_or(0.0)
}

/// Build a snapshot from raw `/metrics` text plus optional `/slots` occupancy.
///
/// Metric name mapping (design doc §6.5 + `docs/llama-cpp-compat.md`):
/// - prompt tokens: `llamacpp:prompt_tokens_total`
/// - generated tokens: `llamacpp:tokens_predicted_total` (older/newer alias `predicted_tokens_total`)
/// - prompt speed: `llamacpp:prompt_tokens_seconds`
/// - generation speed: `llamacpp:predicted_tokens_seconds`
/// - KV cache: `llamacpp:kv_cache_usage_ratio` (optional — absent in build b13435)
/// - processing requests: `llamacpp:requests_processing`
/// - deferred requests: `llamacpp:requests_deferred`
pub fn snapshot_from_metrics(
    text: &str,
    slots: Option<SlotState>,
    live_speed: Option<f64>,
    sampled_at: String,
) -> MetricsSnapshot {
    let map = parse_prometheus(text);
    let prompt_total = non_negative_round(metric(&map, "llamacpp:prompt_tokens_total"));
    let generated_total = non_negative_round(
        metric(&map, "llamacpp:tokens_predicted_total")
            .or_else(|| metric(&map, "llamacpp:predicted_tokens_total")),
    );
    // The instantaneous speed gauges are reset by llama.cpp shortly after a request ends;
    // fall back to the cumulative average (`*_seconds_total`) so the last speed stays visible.
    let prompt_seconds_total = positive_f64(metric(&map, "llamacpp:prompt_seconds_total"));
    let predicted_seconds_total = positive_f64(metric(&map, "llamacpp:tokens_predicted_seconds_total"));
    let mut prompt_speed = positive_f64(metric(&map, "llamacpp:prompt_tokens_seconds"));
    let mut gen_speed = positive_f64(metric(&map, "llamacpp:predicted_tokens_seconds"));
    if prompt_speed == 0.0 && prompt_seconds_total > 0.0 {
        prompt_speed = prompt_total as f64 / prompt_seconds_total;
    }
    if gen_speed == 0.0 && predicted_seconds_total > 0.0 {
        gen_speed = generated_total as f64 / predicted_seconds_total;
    }
    let kv = metric(&map, "llamacpp:kv_cache_usage_ratio").filter(|v| v.is_finite() && *v >= 0.0);
    let processing = non_negative_u32(metric(&map, "llamacpp:requests_processing"));
    let deferred = non_negative_u32(metric(&map, "llamacpp:requests_deferred"));

    MetricsSnapshot {
        prompt_tokens_total: prompt_total,
        generated_tokens_total: generated_total,
        prompt_tokens_seconds: prompt_speed,
        predicted_tokens_seconds: gen_speed,
        kv_cache_usage_ratio: kv,
        requests_processing: processing,
        requests_deferred: deferred,
        concurrent_slots: slots.map(|s| (s.used, s.total)),
        live_generation_tps: if slots.map(|s| s.processing_slots).unwrap_or(0) > 0 {
            live_speed.filter(|v| v.is_finite() && *v > 0.0)
        } else {
            None
        },
        live_generation_tokens: slots.and_then(|s| {
            if s.processing_slots > 0 {
                Some(s.live_decoded)
            } else {
                None
            }
        }),
        sampled_at,
        raw: text.to_string(),
    }
}

/// Update the live decode-speed baseline from a `/slots` sample and return the current
/// tokens/second (only while at least one slot is processing and tokens advanced).
pub fn update_live_speed(state: &AppState, pid: u32, slots: Option<SlotState>) -> Option<f64> {
    let mut live = state.metrics_live();
    if live.pid != Some(pid) {
        *live = LiveGenState {
            pid: Some(pid),
            last_decoded: 0,
            last_at: None,
        };
    }
    let Some(slots) = slots else {
        live.last_decoded = 0;
        live.last_at = None;
        return None;
    };
    if slots.processing_slots == 0 {
        live.last_decoded = 0;
        live.last_at = None;
        return None;
    }
    let now = std::time::Instant::now();
    let speed = match live.last_at {
        Some(prev_at) => {
            let dt = now.duration_since(prev_at).as_secs_f64();
            if dt >= 0.2 && slots.live_decoded >= live.last_decoded {
                let delta = slots.live_decoded - live.last_decoded;
                if delta > 0 {
                    Some(delta as f64 / dt)
                } else {
                    None
                }
            } else {
                None
            }
        }
        None => None,
    };
    live.last_decoded = slots.live_decoded;
    live.last_at = Some(now);
    speed
}

/// Parse `GET /slots` JSON: slot occupancy plus live `next_token[].n_decoded` progress.
pub fn parse_slots(text: &str) -> Option<SlotState> {
    let value: serde_json::Value = serde_json::from_str(text).ok()?;
    let arr = value.as_array()?;
    if arr.is_empty() {
        return None;
    }
    let total = arr.len() as u32;
    let mut used = 0u32;
    let mut live_decoded = 0u64;
    for slot in arr {
        let processing = slot
            .get("is_processing")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        if !processing {
            continue;
        }
        used += 1;
        if let Some(tokens) = slot.get("next_token").and_then(|v| v.as_array()) {
            for token in tokens {
                if let Some(n) = token.get("n_decoded").and_then(|v| v.as_u64()) {
                    live_decoded = live_decoded.saturating_add(n);
                }
            }
        }
    }
    Some(SlotState {
        used,
        total,
        processing_slots: used,
        live_decoded,
    })
}

/// Delta for one monotonic counter; a drop means the server restarted, so count from 0.
pub fn counter_delta(prev: u64, cur: u64) -> u64 {
    if cur >= prev {
        cur - prev
    } else {
        cur
    }
}

/// Advance the baseline for `pid` and return `(new_baseline, prompt_delta, generated_delta)`.
/// A different process starts its counters at zero, so the previous totals are discarded.
pub fn advance_baseline(
    prev: MetricsBaseline,
    pid: u32,
    prompt_total: u64,
    generated_total: u64,
) -> (MetricsBaseline, u64, u64) {
    let base = if prev.pid == Some(pid) {
        prev
    } else {
        MetricsBaseline {
            pid: Some(pid),
            prompt_tokens_total: 0,
            generated_tokens_total: 0,
        }
    };
    let prompt_delta = counter_delta(base.prompt_tokens_total, prompt_total);
    let generated_delta = counter_delta(base.generated_tokens_total, generated_total);
    let next = MetricsBaseline {
        pid: Some(pid),
        prompt_tokens_total: prompt_total,
        generated_tokens_total: generated_total,
    };
    (next, prompt_delta, generated_delta)
}

/// Accumulate one sample into `stats.json` (differential update; safe against restarts).
pub fn apply_sample(state: &AppState, pid: u32, model_name: &str, snap: &MetricsSnapshot) -> (u64, u64) {
    let (prompt_delta, generated_delta) = {
        let mut base = state.metrics_baseline();
        let (next, dp, dg) = advance_baseline(
            *base,
            pid,
            snap.prompt_tokens_total,
            snap.generated_tokens_total,
        );
        *base = next;
        (dp, dg)
    };
    if prompt_delta > 0 || generated_delta > 0 {
        let at = now_rfc3339_local();
        {
            let mut stats = state.write_stats();
            stats.add_usage(model_name, prompt_delta, generated_delta, 0, &at);
        }
        state.mark_stats_dirty();
    }
    (prompt_delta, generated_delta)
}

/// Count one completed inference request through the proxy (requests have no `/metrics`
/// counter in b13435; tokens are attributed by the MetricsCollector).
pub fn record_request(state: &AppState, model_name: &str) {
    let at = now_rfc3339_local();
    {
        let mut stats = state.write_stats();
        stats.add_usage(model_name, 0, 0, 1, &at);
    }
    state.mark_stats_dirty();
}

fn http_client(timeout: Duration) -> reqwest::Client {
    reqwest::Client::builder()
        .no_proxy()
        .timeout(timeout)
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

async fn fetch_text(client: &reqwest::Client, url: &str) -> Result<String, String> {
    let resp = client.get(url).send().await.map_err(|e| e.to_string())?;
    let status = resp.status();
    if !status.is_success() {
        return Err(format!("HTTP {}", status.as_u16()));
    }
    resp.text().await.map_err(|e| e.to_string())
}

/// One scrape of `/metrics` + `/slots` for `info`, storing the snapshot on the active
/// instance and accumulating counter deltas. Returns `Err` when `/metrics` is unavailable
/// (degraded mode: slots are still refreshed if `/slots` responds).
async fn scrape_and_store(
    state: &Arc<AppState>,
    client: &reqwest::Client,
    info: &InstanceInfo,
) -> Result<(), String> {
    let base = format!("http://127.0.0.1:{LLAMA_SERVER_PORT}");
    let metrics_res = fetch_text(client, &format!("{base}/metrics")).await;
    let slots = fetch_text(client, &format!("{base}/slots"))
        .await
        .ok()
        .and_then(|text| parse_slots(&text));
    let live_speed = update_live_speed(state, info.pid, slots);

    match metrics_res {
        Ok(raw) => {
            let snap = snapshot_from_metrics(&raw, slots, live_speed, now_rfc3339_local());
            apply_sample(state, info.pid, &info.model_name, &snap);
            let mut active = state.write_active();
            if let Some(current) = active.as_mut() {
                if current.pid == info.pid && current.state == InstanceState::Running {
                    current.snapshot = Some(snap);
                }
            }
            Ok(())
        }
        Err(err) => {
            if let Some(slots) = slots {
                let mut active = state.write_active();
                if let Some(current) = active.as_mut() {
                    if current.pid == info.pid {
                        if let Some(snap) = current.snapshot.as_mut() {
                            snap.concurrent_slots = Some((slots.used, slots.total));
                            snap.live_generation_tps = if slots.processing_slots > 0 {
                                live_speed.filter(|v| *v > 0.0)
                            } else {
                                None
                            };
                            snap.live_generation_tokens = if slots.processing_slots > 0 {
                                Some(slots.live_decoded)
                            } else {
                                None
                            };
                        }
                    }
                }
            }
            Err(err)
        }
    }
}

/// Persist pending stats synchronously (called on app exit after the process task stops).
pub fn flush_stats_sync(state: &AppState) {
    if !state.stats_dirty() {
        return;
    }
    let snapshot = state.stats().clone();
    match state.persist_stats(&snapshot) {
        Ok(()) => state.clear_stats_dirty(),
        Err(err) => log::warn!("退出时保存 stats.json 失败: {err}"),
    }
}

/// Best-effort final scrape right before an instance is stopped/switched, so the last
/// partial second of tokens is not lost.
pub async fn capture_before_stop(state: &Arc<AppState>) {
    let Some(info) = state
        .active()
        .filter(|info| info.state == InstanceState::Running)
    else {
        return;
    };
    let client = http_client(FINAL_SCRAPE_TIMEOUT);
    let _ = scrape_and_store(state, &client, &info).await;
}

/// Spawn the collector + stats flush supervisor (one task for the app lifetime).
pub fn spawn(state: Arc<AppState>) {
    tauri::async_runtime::spawn(async move {
        let client = http_client(SCRAPE_TIMEOUT);
        let mut last_pid: Option<u32> = None;
        let mut degraded = false;
        let mut last_flush = Instant::now();

        loop {
            tokio::time::sleep(SAMPLE_INTERVAL).await;

            let running = state
                .active()
                .filter(|info| info.state == InstanceState::Running);
            match running {
                Some(info) => {
                    if last_pid != Some(info.pid) {
                        last_pid = Some(info.pid);
                        degraded = false;
                    }
                    match scrape_and_store(&state, &client, &info).await {
                        Ok(()) => degraded = false,
                        Err(err) => {
                            if !degraded {
                                log::warn!("抓取 /metrics 失败，降级为仅 /slots: {err}");
                                degraded = true;
                            }
                        }
                    }
                }
                None => {
                    last_pid = None;
                    degraded = false;
                }
            }

            // StatsManager: flush every 5s while dirty, or as soon as no instance is
            // running (instance exit / switch), keeping counters across restarts.
            let should_flush = state.stats_dirty()
                && (last_flush.elapsed() >= STATS_FLUSH_INTERVAL || last_pid.is_none());
            if should_flush {
                let snapshot = state.stats().clone();
                match state.persist_stats(&snapshot) {
                    Ok(()) => {
                        state.clear_stats_dirty();
                        last_flush = Instant::now();
                    }
                    Err(err) => log::warn!("保存 stats.json 失败: {err}"),
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_METRICS: &str = "\
# HELP llamacpp:prompt_tokens_total Number of prompt tokens processed
# TYPE llamacpp:prompt_tokens_total counter
llamacpp:prompt_tokens_total 19
llamacpp:prompt_tokens_cached_total 4
llamacpp:tokens_predicted_total 64
llamacpp:prompt_tokens_seconds 253.003
llamacpp:predicted_tokens_seconds 72.4752
llamacpp:requests_processing 0
llamacpp:requests_deferred 2
llamacpp:prompt_cache_disk_skips_total{reason=\"lora\"} 3
llamacpp:prompt_cache_disk_skips_total{reason=\"quota\"} 7
";

    #[test]
    fn parses_prometheus_lines_and_ignores_comments() {
        let map = parse_prometheus(SAMPLE_METRICS);
        assert_eq!(map["llamacpp:prompt_tokens_total"], 19.0);
        assert_eq!(map["llamacpp:tokens_predicted_total"], 64.0);
        assert_eq!(map["llamacpp:predicted_tokens_seconds"], 72.4752);
        assert_eq!(map["llamacpp:prompt_cache_disk_skips_total"], 7.0);
        assert!(!map.contains_key("# TYPE llamacpp:prompt_tokens_total counter"));
        // garbage lines are ignored
        assert!(parse_prometheus("not a metric\nfoo bar\n").is_empty());
    }

    #[test]
    fn snapshot_reads_b13435_metric_names() {
        let snap = snapshot_from_metrics(SAMPLE_METRICS, Some(SlotState { used: 1, total: 4, processing_slots: 1, live_decoded: 0 }), None, "2026-12-20T04:30:00+08:00".into());
        assert_eq!(snap.prompt_tokens_total, 19);
        assert_eq!(snap.generated_tokens_total, 64);
        assert!((snap.prompt_tokens_seconds - 253.003).abs() < 1e-6);
        assert!((snap.predicted_tokens_seconds - 72.4752).abs() < 1e-6);
        assert_eq!(snap.kv_cache_usage_ratio, None);
        assert_eq!(snap.requests_processing, 0);
        assert_eq!(snap.requests_deferred, 2);
        assert_eq!(snap.concurrent_slots, Some((1, 4)));
        assert!(snap.raw.contains("llamacpp:prompt_tokens_total 19"));
    }

    #[test]
    fn speed_falls_back_to_cumulative_average_when_gauges_are_zero() {
        let text = "\
llamacpp:prompt_tokens_total 25
llamacpp:prompt_seconds_total 0.074407
llamacpp:tokens_predicted_total 420
llamacpp:tokens_predicted_seconds_total 5.89563
llamacpp:prompt_tokens_seconds 0
llamacpp:predicted_tokens_seconds 0
";
        let snap = snapshot_from_metrics(text, None, None, "t".into());
        assert!((snap.predicted_tokens_seconds - 71.24).abs() < 0.2);
        assert!((snap.prompt_tokens_seconds - 336.0).abs() < 1.0);
    }

    #[test]
    fn snapshot_supports_optional_aliases_and_kv_ratio() {
        let alt = "\
llamacpp:prompt_tokens_total 100
llamacpp:predicted_tokens_total 50
llamacpp:prompt_tokens_seconds 12.5
llamacpp:predicted_tokens_seconds 34.5
llamacpp:kv_cache_usage_ratio 0.25
llamacpp:requests_processing 1
";
        let snap = snapshot_from_metrics(alt, None, None, "t".into());
        assert_eq!(snap.generated_tokens_total, 50);
        assert_eq!(snap.kv_cache_usage_ratio, Some(0.25));
        assert_eq!(snap.requests_processing, 1);
        assert_eq!(snap.concurrent_slots, None);
    }

    #[test]
    fn parses_slots_json_with_live_progress() {
        let idle = r#"[{"id":0,"n_ctx":4096,"is_processing":false},{"id":1,"is_processing":false}]"#;
        let s = parse_slots(idle).unwrap();
        assert_eq!((s.used, s.total, s.processing_slots, s.live_decoded), (0, 2, 0, 0));

        let busy = r#"[{"id":0,"n_ctx":4096,"is_processing":true,"next_token":[{"has_next_token":true,"n_decoded":39}]},{"id":1,"is_processing":false},{"id":2,"is_processing":true,"next_token":[{"n_decoded":5},{"n_decoded":7}]}]"#;
        let s = parse_slots(busy).unwrap();
        assert_eq!((s.used, s.total, s.processing_slots, s.live_decoded), (2, 3, 2, 51));

        assert_eq!(parse_slots("[]"), None);
        assert_eq!(parse_slots("not json"), None);
    }

    #[test]
    fn snapshot_exposes_live_speed_only_while_decoding() {
        let slot_busy = SlotState { used: 1, total: 4, processing_slots: 1, live_decoded: 39 };
        let snap = snapshot_from_metrics(SAMPLE_METRICS, Some(slot_busy), Some(42.5), "t".into());
        assert_eq!(snap.concurrent_slots, Some((1, 4)));
        assert_eq!(snap.live_generation_tps, Some(42.5));
        assert_eq!(snap.live_generation_tokens, Some(39));

        let slot_idle = SlotState { used: 0, total: 4, processing_slots: 0, live_decoded: 0 };
        let idle = snapshot_from_metrics(SAMPLE_METRICS, Some(slot_idle), Some(42.5), "t".into());
        assert_eq!(idle.live_generation_tps, None);
        assert_eq!(idle.live_generation_tokens, None);
    }

    #[test]
    fn deltas_accumulate_and_reset_with_new_process() {
        let base = MetricsBaseline::default();
        // First sample of a fresh instance counts from 0.
        let (base, dp, dg) = advance_baseline(base, 100, 19, 64);
        assert_eq!((dp, dg), (19, 64));
        // Next sample adds only the increments.
        let (base, dp, dg) = advance_baseline(base, 100, 30, 100);
        assert_eq!((dp, dg), (11, 36));
        // Idle sample adds nothing.
        let (base, dp, dg) = advance_baseline(base, 100, 30, 100);
        assert_eq!((dp, dg), (0, 0));
        // A new pid restarts counters from 0 — old totals are discarded.
        let (base, dp, dg) = advance_baseline(base, 200, 5, 7);
        assert_eq!((dp, dg), (5, 7));
        assert_eq!(base.pid, Some(200));
        // Counter going backwards on the same pid also counts from 0.
        let (base, dp, dg) = advance_baseline(base, 200, 2, 3);
        assert_eq!((dp, dg), (2, 3));
        assert_eq!(counter_delta(100, 90), 90);
        assert_eq!(counter_delta(100, 130), 30);
    }
}

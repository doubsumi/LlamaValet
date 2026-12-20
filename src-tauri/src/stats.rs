use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::util::atomic_write;

/// Global accumulated counters.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(default)]
pub struct GlobalStats {
    pub total_prompt_tokens: u64,
    pub total_generated_tokens: u64,
    pub total_requests: u64,
}

/// Per-model counters keyed by model `name` (design doc §5.3).
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(default)]
pub struct ModelStats {
    pub prompt_tokens: u64,
    pub generated_tokens: u64,
    pub requests: u64,
    pub last_used_at: Option<String>,
}

/// `stats.json` — accumulated across model switches and restarts.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(default)]
pub struct StatsFile {
    pub global: GlobalStats,
    pub per_model: BTreeMap<String, ModelStats>,
}

impl StatsFile {
    pub fn load(path: &Path) -> Self {
        match fs::read_to_string(path) {
            Ok(text) => serde_json::from_str(&text).unwrap_or_else(|err| {
                log::warn!("stats.json 解析失败，重置统计: {err}");
                StatsFile::default()
            }),
            Err(_) => StatsFile::default(),
        }
    }

    pub fn save(&self, path: &Path) -> io::Result<()> {
        let text = serde_json::to_string_pretty(self).map_err(io::Error::other)?;
        atomic_write(path, text.as_bytes())
    }

    /// Apply a batch of increments to both the global totals and the per-model record.
    pub fn add_usage(
        &mut self,
        model_name: &str,
        prompt_tokens: u64,
        generated_tokens: u64,
        requests: u64,
        at: &str,
    ) {
        self.global.total_prompt_tokens = self.global.total_prompt_tokens.saturating_add(prompt_tokens);
        self.global.total_generated_tokens = self
            .global
            .total_generated_tokens
            .saturating_add(generated_tokens);
        self.global.total_requests = self.global.total_requests.saturating_add(requests);

        let entry = self.per_model.entry(model_name.to_string()).or_default();
        entry.prompt_tokens = entry.prompt_tokens.saturating_add(prompt_tokens);
        entry.generated_tokens = entry.generated_tokens.saturating_add(generated_tokens);
        entry.requests = entry.requests.saturating_add(requests);
        if prompt_tokens > 0 || generated_tokens > 0 || requests > 0 {
            entry.last_used_at = Some(at.to_string());
        }
    }

    pub fn model_stats(&self, model_name: &str) -> ModelStats {
        self.per_model.get(model_name).cloned().unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_fields_use_defaults() {
        let s: StatsFile = serde_json::from_str(r#"{"global":{"total_requests":3}}"#).unwrap();
        assert_eq!(s.global.total_requests, 3);
        assert_eq!(s.global.total_prompt_tokens, 0);
        assert_eq!(s.model_stats("nope"), ModelStats::default());
    }

    #[test]
    fn usage_accumulates_per_model_and_global() {
        let mut s = StatsFile::default();
        s.add_usage("m1", 100, 20, 1, "2026-12-20T14:00:00+08:00");
        s.add_usage("m1", 50, 5, 0, "2026-12-20T14:01:00+08:00");
        s.add_usage("m2", 10, 2, 1, "2026-12-20T14:02:00+08:00");
        assert_eq!(s.global.total_prompt_tokens, 160);
        assert_eq!(s.global.total_generated_tokens, 27);
        assert_eq!(s.global.total_requests, 2);
        assert_eq!(s.per_model["m1"].prompt_tokens, 150);
        assert_eq!(s.per_model["m1"].generated_tokens, 25);
        assert_eq!(s.per_model["m1"].last_used_at.as_deref(), Some("2026-12-20T14:01:00+08:00"));
        assert_eq!(s.per_model["m2"].requests, 1);
        // zero-delta call keeps last_used_at
        s.add_usage("m1", 0, 0, 0, "2026-12-20T15:00:00+08:00");
        assert_eq!(s.per_model["m1"].last_used_at.as_deref(), Some("2026-12-20T14:01:00+08:00"));
    }
}

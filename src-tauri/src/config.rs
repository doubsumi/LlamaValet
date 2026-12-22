use std::fs;
use std::io;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::util::atomic_write;

/// Port that llama-server listens on. Fixed by design (llama.cpp default, never changed).
pub const LLAMA_SERVER_PORT: u16 = 8080;

fn default_proxy_port() -> u16 {
    18080
}
fn default_firewall_rule_name() -> String {
    "LlamaValet-Proxy".to_string()
}
fn default_start_timeout_sec() -> u64 {
    120
}
fn default_ctx_size() -> u32 {
    // Agent-friendly fallback; auto-context models resolve per launch from hardware.
    32768
}
fn default_n_predict() -> i64 {
    -1
}
fn default_n_gpu_layers() -> i64 {
    999
}
fn default_auto_switch_timeout_sec() -> u64 {
    180
}
fn default_queue_on_switch() -> bool {
    true
}

/// `config.json` — user settings (design doc §5.1).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Config {
    pub llama_server_path: String,
    pub model_scan_roots: Vec<String>,
    pub proxy_port: u16,
    pub lan_access_enabled: bool,
    pub firewall_rule_name: String,
    pub default_start_timeout_sec: u64,
    pub default_ctx_size: u32,
    pub default_n_predict: i64,
    pub default_n_gpu_layers: i64,
    pub auto_switch_timeout_sec: u64,
    pub queue_on_switch: bool,
}

/// Firewall rule names are interpolated into PowerShell scripts, so only allow a safe charset.
pub(crate) fn is_valid_firewall_rule_name(name: &str) -> bool {
    !name.is_empty()
        && name.chars().count() <= 64
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '-' | '_'))
}

impl Default for Config {
    fn default() -> Self {
        Self {
            llama_server_path: String::new(),
            model_scan_roots: Vec::new(),
            proxy_port: default_proxy_port(),
            lan_access_enabled: false,
            firewall_rule_name: default_firewall_rule_name(),
            default_start_timeout_sec: default_start_timeout_sec(),
            default_ctx_size: default_ctx_size(),
            default_n_predict: default_n_predict(),
            default_n_gpu_layers: default_n_gpu_layers(),
            auto_switch_timeout_sec: default_auto_switch_timeout_sec(),
            queue_on_switch: default_queue_on_switch(),
        }
    }
}

impl Config {
    /// Load config from disk. Missing file → defaults (and created); corrupt file → defaults.
    pub fn load(path: &Path) -> Self {
        match fs::read_to_string(path) {
            Ok(text) => match serde_json::from_str::<Config>(&text) {
                Ok(mut cfg) => {
                    // Legacy files stored the old 4096 factory default; move them to the new
                    // fallback (auto-context models resolve per launch regardless).
                    if cfg.default_ctx_size == 4096 {
                        cfg.default_ctx_size = default_ctx_size();
                    }
                    cfg
                }
                Err(err) => {
                    log::warn!("config.json 解析失败，使用默认配置: {err}");
                    Config::default()
                }
            },
            Err(_) => Config::default(),
        }
    }

    pub fn save(&self, path: &Path) -> io::Result<()> {
        let text = serde_json::to_string_pretty(self).map_err(io::Error::other)?;
        atomic_write(path, text.as_bytes())
    }

    /// Sanitize and validate user-supplied settings before saving.
    pub fn normalized(mut self) -> Result<Self, String> {
        self.llama_server_path = crate::util::clean_path_string(&self.llama_server_path);
        self.firewall_rule_name = self.firewall_rule_name.trim().to_string();
        if !is_valid_firewall_rule_name(&self.firewall_rule_name) {
            if !self.firewall_rule_name.is_empty() {
                log::warn!("firewall_rule_name 无效（仅允许字母/数字/空格/连字符/下划线，最多 64 字符），已重置为默认值");
            }
            self.firewall_rule_name = default_firewall_rule_name();
        }

        // Trim, drop empties, de-duplicate scan roots (case-insensitive).
        let mut roots: Vec<String> = Vec::new();
        for raw in &self.model_scan_roots {
            let unified = raw.trim().replace('/', "\\");
            let trimmed = unified.trim_end_matches('\\');
            if trimmed.is_empty() {
                continue;
            }
            let root = if trimmed.len() == 2 && trimmed.ends_with(':') {
                format!("{trimmed}\\")
            } else {
                trimmed.to_string()
            };
            if !roots.iter().any(|r| r.eq_ignore_ascii_case(&root)) {
                roots.push(root);
            }
        }
        self.model_scan_roots = roots;

        if self.proxy_port < 1024 {
            return Err("代理端口必须在 1024-65535 之间".into());
        }
        if self.proxy_port == LLAMA_SERVER_PORT {
            return Err("代理端口不能使用 8080（llama-server 专用端口）".into());
        }
        if self.default_start_timeout_sec == 0 || self.default_start_timeout_sec > 3600 {
            return Err("默认启动超时需在 1-3600 秒之间".into());
        }
        if self.auto_switch_timeout_sec == 0 || self.auto_switch_timeout_sec > 3600 {
            return Err("自动切换超时需在 1-3600 秒之间".into());
        }
        if self.default_ctx_size < 128 {
            return Err("默认上下文长度不能小于 128".into());
        }
        if self.default_n_predict < -1 {
            return Err("默认 n_predict 必须为 -1（不限制）或非负数".into());
        }
        if self.default_n_gpu_layers < -1 || self.default_n_gpu_layers > 99999 {
            return Err("默认 GPU 层数超出范围".into());
        }
        Ok(self)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_values_match_design_doc() {
        let c = Config::default();
        assert_eq!(c.proxy_port, 18080);
        assert!(!c.lan_access_enabled);
        assert_eq!(c.firewall_rule_name, "LlamaValet-Proxy");
        assert_eq!(c.default_start_timeout_sec, 120);
        assert_eq!(c.default_ctx_size, 32768);
        assert_eq!(c.default_n_predict, -1);
        assert_eq!(c.default_n_gpu_layers, 999);
        assert_eq!(c.auto_switch_timeout_sec, 180);
        assert!(c.queue_on_switch);
        assert!(c.llama_server_path.is_empty());
        assert!(c.model_scan_roots.is_empty());
    }

    #[test]
    fn rejects_port_8080_and_low_ports() {
        let mut c = Config::default();
        c.proxy_port = 8080;
        assert!(c.clone().normalized().is_err());
        c.proxy_port = 80;
        assert!(c.normalized().is_err());
    }

    #[test]
    fn normalizes_roots() {
        let mut c = Config::default();
        c.model_scan_roots = vec![
            "  D:\\Models\\ ".into(),
            "d:\\models".into(),
            "".into(),
            "E:".into(),
            "e:/LocalLLM/".into(),
        ];
        let c = c.normalized().unwrap();
        assert_eq!(c.model_scan_roots, vec!["D:\\Models", "E:\\", "e:\\LocalLLM"]);
    }

    #[test]
    fn sanitizes_firewall_rule_name() {
        let mut c = Config::default();
        c.firewall_rule_name = "  My Rule-2 ".into();
        assert_eq!(c.clone().normalized().unwrap().firewall_rule_name, "My Rule-2");

        c.firewall_rule_name = "Bad'; Remove-Item x".into();
        assert_eq!(c.clone().normalized().unwrap().firewall_rule_name, "LlamaValet-Proxy");

        c.firewall_rule_name = "   ".into();
        assert_eq!(c.normalized().unwrap().firewall_rule_name, "LlamaValet-Proxy");
    }

    #[test]
    fn missing_fields_fall_back_to_defaults() {
        let cfg: Config = serde_json::from_str(r#"{"proxy_port": 19000}"#).unwrap();
        assert_eq!(cfg.proxy_port, 19000);
        assert_eq!(cfg.default_ctx_size, 32768);
        assert!(cfg.queue_on_switch);
    }
}

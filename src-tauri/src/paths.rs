use std::path::PathBuf;

/// Application data directory layout (see design doc §4).
///
/// `%APPDATA%/llama-valet/`
/// ├── config.json
/// ├── models.json
/// ├── stats.json
/// └── logs/
#[derive(Clone, Debug)]
pub struct AppPaths {
    pub data_dir: PathBuf,
    pub logs_dir: PathBuf,
}

impl AppPaths {
    pub fn new() -> Self {
        let data_dir = std::env::var_os("LLAMAVALET_DATA_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| {
                dirs::config_dir()
                    .unwrap_or_else(|| PathBuf::from("."))
                    .join("llama-valet")
            });
        let logs_dir = data_dir.join("logs");
        Self { data_dir, logs_dir }
    }

    pub fn config_file(&self) -> PathBuf {
        self.data_dir.join("config.json")
    }

    pub fn models_file(&self) -> PathBuf {
        self.data_dir.join("models.json")
    }

    pub fn stats_file(&self) -> PathBuf {
        self.data_dir.join("stats.json")
    }

    /// Locally cached recommendation mapping table (downloaded via the explicit update action;
    /// falls back to the bundled `config/model-recommendation.json` when absent/invalid).
    pub fn recommendation_config_file(&self) -> PathBuf {
        self.data_dir.join("model-recommendation.json")
    }

    /// Create the data directory and log directory if missing.
    pub fn ensure_dirs(&self) -> std::io::Result<()> {
        std::fs::create_dir_all(&self.data_dir)?;
        std::fs::create_dir_all(&self.logs_dir)?;
        Ok(())
    }
}

impl Default for AppPaths {
    fn default() -> Self {
        Self::new()
    }
}

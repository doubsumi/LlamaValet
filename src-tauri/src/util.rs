use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// Write `bytes` to `path` atomically: write a sibling temp file, then rename over the target.
pub fn atomic_write(path: &Path, bytes: &[u8]) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = tmp_sibling(path);
    fs::write(&tmp, bytes)?;
    match fs::rename(&tmp, path) {
        Ok(()) => Ok(()),
        Err(err) => {
            let _ = fs::remove_file(&tmp);
            Err(err)
        }
    }
}

fn tmp_sibling(path: &Path) -> PathBuf {
    let mut name = path
        .file_name()
        .map(|n| n.to_os_string())
        .unwrap_or_else(|| "file".into());
    name.push(format!(".{}.tmp", std::process::id()));
    match path.parent() {
        Some(parent) => parent.join(name),
        None => PathBuf::from(name),
    }
}

/// Normalize a Windows path string for display / Explorer / spawning: unify separators to `\`
/// and strip the `\\?\` verbatim prefix (Explorer's `/select,` does not understand it).
pub fn clean_path_string(raw: &str) -> String {
    let s = raw.trim();
    let stripped = if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        s.to_string()
    };
    stripped.replace('/', "\\")
}

/// `clean_path_string` for a `Path`.
pub fn clean_path(path: &Path) -> PathBuf {
    PathBuf::from(clean_path_string(&path.to_string_lossy()))
}

/// Normalized comparison key for a filesystem path (case-insensitive on Windows).
pub fn path_key(path: &Path) -> String {
    clean_path_string(&path.to_string_lossy()).trim_end_matches('\\').to_lowercase()
}

/// Current UTC time formatted as ISO-8601 (`2026-12-20T14:30:22Z`).
pub fn now_iso8601() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0) as i64;
    format_unix_utc(secs)
}

/// Format a unix timestamp (seconds) as `YYYY-MM-DDTHH:MM:SSZ` without external date crates.
pub fn format_unix_utc(secs: i64) -> String {
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let (h, m, s) = (rem / 3600, (rem % 3600) / 60, rem % 60);
    let (y, mo, d) = civil_from_days(days);
    format!("{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z", y, mo, d, h, m, s)
}

/// Howard Hinnant's civil-from-days algorithm.
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64; // [0, 146096]
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365; // [0, 399]
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32; // [1, 31]
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32; // [1, 12]
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// Timestamp for log file names: `YYYY-MM-DD-HHmmss` in local time (falls back to UTC).
pub fn log_file_timestamp() -> String {
    let now = time::OffsetDateTime::now_local().unwrap_or_else(|_| time::OffsetDateTime::now_utc());
    format!(
        "{:04}-{:02}-{:02}-{:02}{:02}{:02}",
        now.year(),
        now.month() as u8,
        now.day(),
        now.hour(),
        now.minute(),
        now.second()
    )
}

/// ISO-8601 timestamp with local timezone offset (for `added_at` fields, e.g. `2026-12-20T14:30:22+08:00`).
pub fn now_rfc3339_local() -> String {
    let now = time::OffsetDateTime::now_local().unwrap_or_else(|_| time::OffsetDateTime::now_utc());
    let offset = now.offset();
    let sign = if offset.is_negative() { '-' } else { '+' };
    let total = offset.whole_seconds().abs();
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}{}{:02}:{:02}",
        now.year(),
        now.month() as u8,
        now.day(),
        now.hour(),
        now.minute(),
        now.second(),
        sign,
        total / 3600,
        (total % 3600) / 60
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_unix_epoch() {
        assert_eq!(format_unix_utc(0), "1970-01-01T00:00:00Z");
        assert_eq!(format_unix_utc(1_734_720_622), "2024-12-20T18:50:22Z");
    }

    #[test]
    fn path_key_is_normalized() {
        assert_eq!(path_key(Path::new(r"\\?\D:\Models\A.GGUF")), path_key(Path::new(r"d:/models/a.gguf")));
    }

    #[test]
    fn clean_path_unifies_separators() {
        assert_eq!(clean_path_string(r"E:/LocalLLM\gguf/a.gguf"), r"E:\LocalLLM\gguf\a.gguf");
        assert_eq!(clean_path_string(r"\\?\E:\Models\x.gguf"), r"E:\Models\x.gguf");
        assert_eq!(clean_path_string(r"\\?\UNC\srv\share\x.gguf"), r"\\srv\share\x.gguf");
        assert_eq!(clean_path_string("  D:\\Models\\  "), "D:\\Models\\");
        assert_eq!(path_key(Path::new(r"E:/LocalLLM\gguf\")), r"e:\localllm\gguf");
    }

    #[test]
    fn atomic_write_replaces_existing() {
        let dir = std::env::temp_dir().join(format!("llamavalet-util-{}", uuid::Uuid::new_v4()));
        let file = dir.join("nested").join("x.json");
        atomic_write(&file, b"one").unwrap();
        atomic_write(&file, b"two").unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"two");
        let _ = fs::remove_dir_all(&dir);
    }
}

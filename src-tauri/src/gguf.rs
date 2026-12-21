//! Minimal GGUF metadata reader.
//!
//! Only the key/value header is parsed (never tensor data or the tokenizer contents in full):
//! we extract `general.architecture`, `{arch}.expert_count`, `{arch}.expert_used_count` and
//! `{arch}.block_count` so MoE models can be recognized reliably instead of guessing from names.

use std::fs::File;
use std::io::{BufReader, Read};
use std::path::Path;

/// Largest key / string value we are willing to allocate while reading metadata.
const MAX_STRING_BYTES: u64 = 64 * 1024 * 1024;
/// Hard cap on key-value pairs (sanity guard against corrupt headers).
const MAX_KV_COUNT: u64 = 1_000_000;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct GgufMeta {
    pub version: u32,
    pub architecture: Option<String>,
    pub name: Option<String>,
    pub size_label: Option<String>,
    pub expert_count: Option<u32>,
    pub expert_used_count: Option<u32>,
    pub block_count: Option<u32>,
}

/// Known Mixture-of-Experts architecture identifiers (fallback when `expert_count` is absent).
pub fn is_moe_architecture(arch: &str) -> bool {
    matches!(
        arch.to_ascii_lowercase().as_str(),
        "mixtral"
            | "qwen2moe"
            | "qwen3moe"
            | "qwen35moe"
            | "qwen4exp"
            | "deepseek2"
            | "deepseek3"
            | "gpt-oss"
            | "glm4moe"
            | "phimoe"
            | "olmoe"
            | "llama4"
            | "dbrx"
            | "jamba"
            | "arctic"
            | "minimax"
            | "grok"
    )
}

impl GgufMeta {
    /// True when the model uses a Mixture-of-Experts feed-forward layout.
    /// `expert_count > 1` is the generic signal; architecture names cover files without the key.
    pub fn is_moe(&self) -> bool {
        if let Some(count) = self.expert_count {
            if count > 1 {
                return true;
            }
        }
        self.architecture
            .as_deref()
            .map(is_moe_architecture)
            .unwrap_or(false)
    }
}

fn read_exact<const N: usize>(reader: &mut BufReader<File>) -> Option<[u8; N]> {
    let mut buf = [0u8; N];
    reader.read_exact(&mut buf).ok()?;
    Some(buf)
}

fn read_u32(reader: &mut BufReader<File>) -> Option<u32> {
    Some(u32::from_le_bytes(read_exact::<4>(reader)?))
}

fn read_u64(reader: &mut BufReader<File>) -> Option<u64> {
    Some(u64::from_le_bytes(read_exact::<8>(reader)?))
}

fn read_string(reader: &mut BufReader<File>) -> Option<String> {
    let len = read_u64(reader)?;
    if len > MAX_STRING_BYTES {
        return None;
    }
    let mut buf = vec![0u8; len as usize];
    reader.read_exact(&mut buf).ok()?;
    Some(String::from_utf8_lossy(&buf).into_owned())
}

/// Skip `n` bytes forward (`BufReader::seek_relative` keeps already-buffered bytes).
fn skip_bytes(reader: &mut BufReader<File>, n: u64) -> Option<()> {
    if n == 0 {
        return Some(());
    }
    let n = i64::try_from(n).ok()?;
    reader.seek_relative(n).ok()
}

fn scalar_size(value_type: u32) -> Option<u64> {
    match value_type {
        0 | 1 | 7 => Some(1),  // u8, i8, bool
        2 | 3 => Some(2),      // u16, i16
        4 | 5 | 6 => Some(4),  // u32, i32, f32
        10 | 11 | 12 => Some(8), // u64, i64, f64
        _ => None,
    }
}

fn skip_array(reader: &mut BufReader<File>) -> Option<()> {
    let elem_type = read_u32(reader)?;
    let len = read_u64(reader)?;
    if let Some(size) = scalar_size(elem_type) {
        return skip_bytes(reader, len.checked_mul(size)?);
    }
    if elem_type == 8 {
        // Array of strings: skip length-prefixed entries one by one.
        for _ in 0..len {
            let str_len = read_u64(reader)?;
            skip_bytes(reader, str_len)?;
        }
        return Some(());
    }
    None
}

/// Read a scalar value; returns `None` for arrays and non-scalar types.
fn read_scalar(reader: &mut BufReader<File>, value_type: u32) -> Option<Scalar> {
    match value_type {
        0 => Some(Scalar::U64(u8::from_le_bytes(read_exact::<1>(reader)?) as u64)),
        1 => Some(Scalar::U64(i8::from_le_bytes(read_exact::<1>(reader)?) as i64 as u64)),
        2 => Some(Scalar::U64(u16::from_le_bytes(read_exact::<2>(reader)?) as u64)),
        3 => Some(Scalar::U64(i16::from_le_bytes(read_exact::<2>(reader)?) as i64 as u64)),
        4 => Some(Scalar::U64(read_u32(reader)? as u64)),
        5 => Some(Scalar::U64(i32::from_le_bytes(read_exact::<4>(reader)?) as i64 as u64)),
        6 => {
            let _ = read_exact::<4>(reader)?;
            Some(Scalar::Other)
        }
        7 => Some(Scalar::U64(u8::from_le_bytes(read_exact::<1>(reader)?) as u64)),
        8 => Some(Scalar::Str(read_string(reader)?)),
        10 => Some(Scalar::U64(read_u64(reader)?)),
        11 => Some(Scalar::U64(read_u64(reader)?)), // bit pattern of i64
        12 => {
            let _ = read_exact::<8>(reader)?;
            Some(Scalar::Other)
        }
        _ => None,
    }
}

enum Scalar {
    U64(u64),
    Str(String),
    Other,
}

impl Scalar {
    fn as_u32(&self) -> Option<u32> {
        match self {
            Scalar::U64(v) => u32::try_from(*v).ok(),
            _ => None,
        }
    }
    fn as_string(&self) -> Option<String> {
        match self {
            Scalar::Str(s) => Some(s.clone()),
            _ => None,
        }
    }
}

/// Parse the GGUF metadata key/value section of `path`.
/// Returns `None` when the file is not a readable GGUF v1-v3 file.
pub fn read_meta(path: &Path) -> Option<GgufMeta> {
    let file = File::open(path).ok()?;
    let mut reader = BufReader::with_capacity(64 * 1024, file);

    let mut magic = [0u8; 4];
    reader.read_exact(&mut magic).ok()?;
    if &magic != b"GGUF" {
        return None;
    }
    let version = read_u32(&mut reader)?;
    if !(1..=3).contains(&version) {
        return None;
    }
    let (tensor_count, kv_count) = if version >= 2 {
        (read_u64(&mut reader)?, read_u64(&mut reader)?)
    } else {
        (read_u32(&mut reader)? as u64, read_u32(&mut reader)? as u64)
    };
    let _ = tensor_count;
    if kv_count > MAX_KV_COUNT {
        return None;
    }

    let mut meta = GgufMeta {
        version,
        ..Default::default()
    };

    for _ in 0..kv_count {
        let key = read_string(&mut reader)?;
        let value_type = read_u32(&mut reader)?;
        if value_type == 9 {
            skip_array(&mut reader)?;
            continue;
        }
        let value = read_scalar(&mut reader, value_type)?;
        match key.as_str() {
            "general.architecture" => meta.architecture = value.as_string(),
            "general.name" => meta.name = value.as_string(),
            "general.size_label" => meta.size_label = value.as_string(),
            _ => {
                if let Some(rest) = key.strip_suffix(".expert_count") {
                    if !rest.contains('.') {
                        meta.expert_count = value.as_u32();
                    }
                } else if let Some(rest) = key.strip_suffix(".expert_used_count") {
                    if !rest.contains('.') {
                        meta.expert_used_count = value.as_u32();
                    }
                } else if let Some(rest) = key.strip_suffix(".block_count") {
                    if !rest.contains('.') {
                        meta.block_count = value.as_u32();
                    }
                }
            }
        }
    }
    Some(meta)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::io::Write;

    fn push_str(buf: &mut Vec<u8>, s: &str) {
        buf.extend_from_slice(&(s.len() as u64).to_le_bytes());
        buf.extend_from_slice(s.as_bytes());
    }

    fn kv_str(buf: &mut Vec<u8>, key: &str, value: &str) {
        push_str(buf, key);
        buf.extend_from_slice(&8u32.to_le_bytes());
        push_str(buf, value);
    }

    fn kv_u32(buf: &mut Vec<u8>, key: &str, value: u32) {
        push_str(buf, key);
        buf.extend_from_slice(&4u32.to_le_bytes());
        buf.extend_from_slice(&value.to_le_bytes());
    }

    fn kv_str_array(buf: &mut Vec<u8>, key: &str, values: &[&str]) {
        push_str(buf, key);
        buf.extend_from_slice(&9u32.to_le_bytes());
        buf.extend_from_slice(&8u32.to_le_bytes()); // element type string
        buf.extend_from_slice(&(values.len() as u64).to_le_bytes());
        for v in values {
            push_str(buf, v);
        }
    }

    fn kv_u32_array(buf: &mut Vec<u8>, key: &str, values: &[u32]) {
        push_str(buf, key);
        buf.extend_from_slice(&9u32.to_le_bytes());
        buf.extend_from_slice(&4u32.to_le_bytes()); // element type u32
        buf.extend_from_slice(&(values.len() as u64).to_le_bytes());
        for v in values {
            buf.extend_from_slice(&v.to_le_bytes());
        }
    }

    struct Builder {
        kv: Vec<u8>,
        count: u64,
    }

    impl Builder {
        fn new() -> Self {
            Self { kv: Vec::new(), count: 0 }
        }
        fn str(mut self, key: &str, value: &str) -> Self {
            kv_str(&mut self.kv, key, value);
            self.count += 1;
            self
        }
        fn u32(mut self, key: &str, value: u32) -> Self {
            kv_u32(&mut self.kv, key, value);
            self.count += 1;
            self
        }
        fn str_array(mut self, key: &str, values: &[&str]) -> Self {
            kv_str_array(&mut self.kv, key, values);
            self.count += 1;
            self
        }
        fn u32_array(mut self, key: &str, values: &[u32]) -> Self {
            kv_u32_array(&mut self.kv, key, values);
            self.count += 1;
            self
        }
        fn build(self, tag: &str) -> (std::path::PathBuf, std::path::PathBuf) {
            let dir = std::env::temp_dir().join(format!("llamavalet-gguf-{tag}-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&dir).unwrap();
            let path = dir.join("m.gguf");
            let mut buf = Vec::new();
            buf.extend_from_slice(b"GGUF");
            buf.extend_from_slice(&3u32.to_le_bytes());
            buf.extend_from_slice(&0u64.to_le_bytes());
            buf.extend_from_slice(&self.count.to_le_bytes());
            buf.extend_from_slice(&self.kv);
            let mut f = File::create(&path).unwrap();
            f.write_all(&buf).unwrap();
            (dir, path)
        }
    }

    #[test]
    fn detects_moe_by_expert_count_and_skips_arrays() {
        let (dir, path) = Builder::new()
            .str("general.architecture", "qwen4exp")
            .str("general.name", "Qwen4-35B-A3B")
            .str_array("tokenizer.ggml.tokens", &["<s>", "</s>", "hello", "world"])
            .u32_array("tokenizer.ggml.token_type", &[1, 1, 1, 1])
            .u32("qwen4exp.block_count", 41)
            .u32("qwen4exp.expert_count", 256)
            .u32("qwen4exp.expert_used_count", 8)
            .build("moe");
        let meta = read_meta(&path).unwrap();
        assert_eq!(meta.architecture.as_deref(), Some("qwen4exp"));
        assert_eq!(meta.name.as_deref(), Some("Qwen4-35B-A3B"));
        assert_eq!(meta.block_count, Some(41));
        assert_eq!(meta.expert_count, Some(256));
        assert_eq!(meta.expert_used_count, Some(8));
        assert!(meta.is_moe());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn dense_model_is_not_moe() {
        let (dir, path) = Builder::new()
            .str("general.architecture", "qwen2")
            .u32("qwen2.block_count", 48)
            .build("dense");
        let meta = read_meta(&path).unwrap();
        assert!(!meta.is_moe());
        assert_eq!(meta.block_count, Some(48));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn arch_name_fallback_and_bad_files() {
        assert!(is_moe_architecture("Qwen35MoE"));
        assert!(is_moe_architecture("gpt-oss"));
        assert!(!is_moe_architecture("qwen2"));

        let mut fallback = GgufMeta::default();
        fallback.architecture = Some("qwen35moe".into());
        assert!(fallback.is_moe());
        fallback.architecture = Some("qwen2".into());
        fallback.expert_count = Some(1);
        assert!(!fallback.is_moe());

        let dir = std::env::temp_dir().join(format!("llamavalet-gguf-bad-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let bad = dir.join("bad.gguf");
        fs::write(&bad, b"NOTGGUF12345678").unwrap();
        assert!(read_meta(&bad).is_none());
        assert!(read_meta(&dir.join("missing.gguf")).is_none());
        let _ = fs::remove_dir_all(dir);
    }
}

//! Developer probe for the scanner and llama-server finder.
//!
//! Usage:
//!   cargo run --example probe -- scan <root> [<root> ...]
//!   cargo run --example probe -- find

use std::path::PathBuf;
use std::time::Instant;

use llamavalet_lib::{finder, scanner};

#[tokio::main]
async fn main() {
    let mut args = std::env::args().skip(1);
    match args.next().as_deref() {
        Some("scan") => {
            let roots: Vec<PathBuf> = args.map(PathBuf::from).collect();
            let roots = if roots.is_empty() {
                scanner::list_drive_roots()
            } else {
                roots
            };
            println!("scanning roots: {roots:?}");
            let started = Instant::now();
            let outcome = scanner::scan_roots(&roots, &|p| {
                if p.scanned_files % 20_000 < 150 {
                    println!(
                        "  progress: files={} gguf={} dir={}",
                        p.scanned_files, p.found_ggufs, p.current_dir
                    );
                }
            });
            println!(
                "done in {:.2}s: scanned_files={} found_ggufs={} models={}",
                started.elapsed().as_secs_f64(),
                outcome.scanned_files,
                outcome.found_ggufs,
                outcome.models.len()
            );
            for m in &outcome.models {
                println!(
                    "  - {:<45} files={} size={:.2}GB quant={:?}",
                    m.name_hint,
                    m.shard_count,
                    m.size_bytes as f64 / 1024.0 / 1024.0 / 1024.0,
                    m.quantization
                );
            }
        }
        Some("find") => {
            let started = Instant::now();
            let found = finder::find_servers(&[]).await;
            println!("find finished in {:.2}s", started.elapsed().as_secs_f64());
            for path in found {
                println!("  - {}", path.display());
            }
        }
        _ => {
            eprintln!("usage: probe scan [roots...] | probe find");
            std::process::exit(2);
        }
    }
}

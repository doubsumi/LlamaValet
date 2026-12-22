//! Global download job registry for llama-server bundles and GGUF model downloads.
//!
//! Every downloaded file runs as a tracked job (`tokio::spawn`) implementing
//! `llama_env::DownloadCtx`, so the UI can render live progress, copy the source link, pause /
//! resume (kill + `-C -` resume on the same `.part`) and the app can stop all downloads when
//! the window is closing. Progress snapshots are pushed through the `download-job-updated`
//! event with the same shape as `list_download_jobs`.

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tokio::task::{AbortHandle, JoinHandle};

use crate::llama_env::{self, DownloadCtx, DownloadKind, DownloadPhase};

pub const JOB_EVENT: &str = "download-job-updated";

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Serializable snapshot of one download job (sent in events and returned by list commands).
#[derive(Debug, Clone, Serialize)]
pub struct DownloadJobSnapshot {
    pub id: String,
    pub group_id: String,
    /// `llama` (llama-server bundle) or `gguf` (model weights).
    pub kind: String,
    /// llama variant key (`cuda13`...) or catalog model key.
    pub target: String,
    /// Human-readable title, e.g. `llama-server · CUDA 13.5` or `Qwen3 8B`.
    pub title: String,
    /// `main` | `dlls` for llama; `model` for GGUF.
    pub role: String,
    pub index: usize,
    pub file_name: String,
    pub dest_path: String,
    pub urls: Vec<String>,
    /// `probing` | `downloading` | `paused` | `done` | `error` | `cancelled`.
    pub status: String,
    pub downloaded: u64,
    pub total: Option<u64>,
    pub speed_bps: f64,
    /// Current mirror URL actually serving the transfer (empty while probing / already present).
    pub source: String,
    pub error: Option<String>,
    pub created_at: u64,
    pub updated_at: u64,
}

/// Static description used to create one job.
pub struct JobSpec {
    pub group_id: String,
    pub kind: &'static str,
    pub target: String,
    pub title: String,
    pub role: &'static str,
    pub index: usize,
    pub file_name: String,
    pub dest_path: PathBuf,
    pub urls: Vec<String>,
}

pub struct JobRuntime {
    app: AppHandle,
    id: String,
    snapshot: Mutex<DownloadJobSnapshot>,
    pause: AtomicBool,
    cancel: AtomicBool,
    delete_partial: AtomicBool,
    abort: Mutex<Option<AbortHandle>>,
}

impl JobRuntime {
    fn new(app: AppHandle, spec: JobSpec) -> Self {
        let now = now_ms();
        let id = format!("{}-{}", spec.group_id, spec.role);
        Self {
            app,
            id: id.clone(),
            snapshot: Mutex::new(DownloadJobSnapshot {
                id,
                group_id: spec.group_id,
                kind: spec.kind.to_string(),
                target: spec.target,
                title: spec.title,
                role: spec.role.to_string(),
                index: spec.index,
                file_name: spec.file_name,
                dest_path: spec.dest_path.to_string_lossy().to_string(),
                urls: spec.urls,
                status: "probing".to_string(),
                downloaded: 0,
                total: None,
                speed_bps: 0.0,
                source: String::new(),
                error: None,
                created_at: now,
                updated_at: now,
            }),
            pause: AtomicBool::new(false),
            cancel: AtomicBool::new(false),
            delete_partial: AtomicBool::new(false),
            abort: Mutex::new(None),
        }
    }

    pub fn id(&self) -> &str {
        &self.id
    }

    fn snapshot(&self) -> DownloadJobSnapshot {
        lock(&self.snapshot).clone()
    }

    fn emit(&self) {
        let snapshot = self.snapshot();
        let _ = self.app.emit(JOB_EVENT, snapshot);
    }

    fn mutate<F: FnOnce(&mut DownloadJobSnapshot)>(&self, f: F) {
        {
            let mut guard = lock(&self.snapshot);
            f(&mut guard);
            guard.updated_at = now_ms();
        }
        self.emit();
    }

    pub fn status(&self) -> String {
        lock(&self.snapshot).status.clone()
    }

    pub fn is_active(&self) -> bool {
        matches!(self.status().as_str(), "probing" | "downloading" | "paused")
    }

    fn set_abort(&self, handle: AbortHandle) {
        *lock(&self.abort) = Some(handle);
    }

    fn remove_partial(&self) {
        let snap = self.snapshot();
        let part = PathBuf::from(&snap.dest_path)
            .with_file_name(format!("{}.part", snap.file_name));
        let _ = fs::remove_file(part);
    }

    fn mark_stopped(&self) {
        self.mutate(|s| {
            s.status = "cancelled".to_string();
            s.speed_bps = 0.0;
            s.error = None;
        });
    }
}

impl DownloadCtx for JobRuntime {
    fn pause_requested(&self) -> bool {
        self.pause.load(Ordering::SeqCst)
    }

    fn cancel_requested(&self) -> bool {
        self.cancel.load(Ordering::SeqCst)
    }

    fn delete_partial_on_cancel(&self) -> bool {
        self.delete_partial.load(Ordering::SeqCst)
    }

    fn progress(&self, downloaded: u64, total: Option<u64>, speed_bps: f64, source: &str) {
        self.mutate(|s| {
            s.downloaded = downloaded;
            if let Some(total) = total {
                if total > 0 {
                    s.total = Some(total);
                }
            }
            s.speed_bps = speed_bps;
            if !source.is_empty() {
                s.source = source.to_string();
            }
        });
    }

    fn phase(&self, phase: DownloadPhase) {
        self.mutate(|s| {
            s.status = phase.as_str().to_string();
            s.speed_bps = 0.0;
            if phase == DownloadPhase::Done {
                s.error = None;
                if s.total.is_none() && s.downloaded > 0 {
                    s.total = Some(s.downloaded);
                }
            }
        });
    }
}

fn registry() -> &'static Mutex<Vec<Arc<JobRuntime>>> {
    static REGISTRY: OnceLock<Mutex<Vec<Arc<JobRuntime>>>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(Vec::new()))
}

fn register(runtime: Arc<JobRuntime>) {
    lock(registry()).push(runtime);
}

/// Snapshot of every job created in this session (most recent last).
pub fn list_jobs() -> Vec<DownloadJobSnapshot> {
    let runtimes = { lock(registry()).clone() };
    let mut snapshots: Vec<DownloadJobSnapshot> = runtimes.iter().map(|rt| rt.snapshot()).collect();
    snapshots.sort_by(|a, b| a.created_at.cmp(&b.created_at).then(a.index.cmp(&b.index)));
    snapshots
}

/// A spawned job: its runtime (for registry-based control) and the awaitable join handle.
pub struct SpawnedJob {
    pub runtime: Arc<JobRuntime>,
    pub join: JoinHandle<Result<(u64, String), String>>,
}

async fn run_job(
    runtime: Arc<JobRuntime>,
    urls: Vec<String>,
    dest: PathBuf,
    label: String,
    kind: DownloadKind,
) -> Result<(u64, String), String> {
    let ctx: Arc<dyn DownloadCtx> = runtime.clone();
    let result = llama_env::download_file(&urls, &dest, &label, kind, Some(ctx)).await;
    if let Err(err) = &result {
        if runtime.cancel_requested() {
            runtime.mark_stopped();
            return Err("已取消下载".to_string());
        }
        let message = err.clone();
        runtime.mutate(|s| {
            s.status = "error".to_string();
            s.speed_bps = 0.0;
            s.error = Some(message);
        });
    }
    result
}

/// Register and spawn one download job.
pub fn spawn_job(
    app: AppHandle,
    spec: JobSpec,
    kind: DownloadKind,
    label: String,
) -> SpawnedJob {
    let dest = spec.dest_path.clone();
    let urls = spec.urls.clone();
    let runtime = Arc::new(JobRuntime::new(app, spec));
    register(runtime.clone());
    runtime.emit();
    let task_runtime = runtime.clone();
    let join = tokio::spawn(async move { run_job(task_runtime, urls, dest, label, kind).await });
    runtime.set_abort(join.abort_handle());
    SpawnedJob { runtime, join }
}

/// Pause or resume the given active jobs (kills/re-spawns curl while keeping `.part`).
/// Returns how many jobs matched.
pub fn set_paused(ids: &[String], paused: bool) -> Result<usize, String> {
    if ids.is_empty() {
        return Err("没有指定下载任务".to_string());
    }
    let runtimes = { lock(registry()).clone() };
    let mut changed = 0usize;
    for runtime in runtimes {
        if !ids.iter().any(|id| id == runtime.id()) {
            continue;
        }
        let status = runtime.status();
        if !matches!(status.as_str(), "probing" | "downloading" | "paused") {
            continue;
        }
        runtime.pause.store(paused, Ordering::SeqCst);
        if paused && status != "paused" {
            runtime.mutate(|s| {
                s.status = "paused".to_string();
                s.speed_bps = 0.0;
                s.error = None;
            });
        } else if !paused && status == "paused" {
            runtime.mutate(|s| {
                s.status = "downloading".to_string();
                s.speed_bps = 0.0;
            });
        }
        changed += 1;
    }
    Ok(changed)
}

/// Stop every active download job. With `delete_partials = true` the incomplete `.part` files
/// are removed; otherwise they are kept so a later download can resume. Waits briefly for tasks
/// to kill their curl child and clean up, then aborts anything still stuck and marks it stopped.
pub async fn stop_all(delete_partials: bool) -> usize {
    let active: Vec<Arc<JobRuntime>> = { lock(registry()).clone() }
        .into_iter()
        .filter(|rt| rt.is_active())
        .collect();
    if active.is_empty() {
        return 0;
    }
    for runtime in &active {
        runtime.delete_partial.store(delete_partials, Ordering::SeqCst);
        runtime.pause.store(false, Ordering::SeqCst);
        runtime.cancel.store(true, Ordering::SeqCst);
    }
    let deadline = Instant::now() + Duration::from_millis(1600);
    loop {
        if active.iter().all(|rt| !rt.is_active()) {
            break;
        }
        if Instant::now() >= deadline {
            for runtime in &active {
                if runtime.is_active() {
                    if let Some(handle) = lock(&runtime.abort).take() {
                        handle.abort();
                    }
                    if delete_partials {
                        runtime.remove_partial();
                    }
                    runtime.mark_stopped();
                }
            }
            break;
        }
        tokio::time::sleep(Duration::from_millis(80)).await;
    }
    // Any job still reporting active (rare snapshot race) is force-marked.
    for runtime in &active {
        if runtime.is_active() {
            if delete_partials {
                runtime.remove_partial();
            }
            runtime.mark_stopped();
        }
    }
    active.len()
}

/// Synchronous last-resort abort used from the app exit cleanup: kills any remaining curl
/// children (kill-on-drop) without blocking the event loop. Partial files are kept unless
/// `delete_partials` is set.
pub fn abort_all_sync(delete_partials: bool) {
    let runtimes = { lock(registry()).clone() };
    for runtime in runtimes {
        if !runtime.is_active() {
            continue;
        }
        runtime.delete_partial.store(delete_partials, Ordering::SeqCst);
        runtime.pause.store(false, Ordering::SeqCst);
        runtime.cancel.store(true, Ordering::SeqCst);
        if let Some(handle) = lock(&runtime.abort).take() {
            handle.abort();
        }
        if delete_partials {
            runtime.remove_partial();
        }
        runtime.mark_stopped();
    }
}

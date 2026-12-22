//! llama-server process management (single active instance).
//!
//! M2 scope: state machine (Starting / Running / Stopping / Failed), health polling,
//! log file tee with a 200-line in-memory ring buffer for live tailing, graceful stop,
//! timeout + crash detection and structured failure feedback. Runtime metrics belong to M4.

use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::ops::{Deref, DerefMut};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use crate::config::LLAMA_SERVER_PORT;
use crate::metrics::MetricsSnapshot;
use crate::models::ModelEntry;
use crate::state::AppState;
use crate::util::{clean_path_string, log_file_timestamp, now_rfc3339_local};

/// Event emitted whenever the tracked instance changes (payload: `InstanceInfo | null`).
pub const INSTANCE_EVENT: &str = "instance-changed";

const HEALTH_POLL_INTERVAL: Duration = Duration::from_millis(400);
const FAILURE_LOG_TAIL_LINES: usize = 30;
const MAX_ALIAS_CHARS: usize = 120;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum InstanceState {
    Starting,
    Running,
    Stopping,
    Failed,
}

/// Runtime description of the currently tracked llama-server instance.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstanceInfo {
    pub model_id: String,
    pub model_name: String,
    /// `--alias` passed to llama-server (the name API clients use for this instance).
    pub alias: String,
    pub quantization: Option<String>,
    pub pid: u32,
    pub port: u16,
    pub state: InstanceState,
    /// Local ISO-8601 timestamp with offset, e.g. `2026-12-20T14:30:22+08:00`.
    pub started_at: String,
    pub log_file: String,
    pub ctx_size: u32,
    pub n_predict: i64,
    pub n_gpu_layers: i64,
    pub extra_args: Vec<String>,
    pub error: Option<String>,
    /// Latest live `/metrics` + `/slots` sample (M4; `None` before the first scrape).
    pub snapshot: Option<MetricsSnapshot>,
}

/// Per-launch overrides sent by the start-config modal (missing fields fall back to the model defaults).
#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default)]
pub struct StartParams {
    pub alias: Option<String>,
    pub ctx_size: Option<u32>,
    pub n_predict: Option<i64>,
    pub n_gpu_layers: Option<i64>,
    pub extra_args: Option<Vec<String>>,
    pub timeout_sec: Option<u64>,
}

/// Structured startup failure returned to the UI (shows message, log path and log tail).
#[derive(Debug, Clone, Serialize)]
pub struct StartFailure {
    pub code: String,
    pub message: String,
    pub log_path: Option<String>,
    pub log_tail: Vec<String>,
}

impl StartFailure {
    fn plain(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
            log_path: None,
            log_tail: Vec::new(),
        }
    }
}

#[cfg(windows)]
fn hide_console(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn hide_console(_cmd: &mut Command) {}

/// Whether the user already supplied an embedding-mode flag in custom arguments.
fn extra_args_enable_embedding(args: &[String]) -> bool {
    args.iter().any(|raw| {
        let arg = raw.trim().to_ascii_lowercase();
        arg == "--embedding" || arg == "--embeddings" || arg.starts_with("--embedding=") || arg.starts_with("--embeddings=")
    })
}

/// Build the llama-server command line (pure so launch flags can be unit-tested).
fn build_server_args(
    model_file: &str,
    alias: &str,
    ctx_size: u32,
    n_predict: i64,
    n_gpu_layers: i64,
    extra_args: &[String],
    supports_embeddings: bool,
) -> Vec<String> {
    let mut args = vec![
        "--model".to_string(),
        model_file.to_string(),
        "--alias".to_string(),
        alias.to_string(),
        "--host".to_string(),
        "127.0.0.1".to_string(),
        "--port".to_string(),
        LLAMA_SERVER_PORT.to_string(),
        "--ctx-size".to_string(),
        ctx_size.to_string(),
        "--n-predict".to_string(),
        n_predict.to_string(),
    ];
    // `-1` means "let llama.cpp decide" and is expressed by omitting the flag entirely
    // (`--gpu-layers` defaults to `auto`); passing a literal `-1` is not portable across builds.
    if n_gpu_layers >= 0 {
        args.push("--n-gpu-layers".to_string());
        args.push(n_gpu_layers.to_string());
    }
    args.push("--metrics".to_string());
    // `--embedding` switches llama-server into embedding mode; without it the embeddings
    // endpoint is rejected even though the proxy allows the model. Avoid duplicating a flag
    // the user already put in custom arguments.
    if supports_embeddings && !extra_args_enable_embedding(extra_args) {
        args.push("--embedding".to_string());
    }
    args.extend(extra_args.iter().cloned());
    args
}

fn emit_instance(app: &AppHandle, info: &Option<InstanceInfo>) {
    if let Err(err) = app.emit(INSTANCE_EVENT, info) {
        log::warn!("发送实例状态事件失败: {err}");
    }
}

/// Keep file-name-safe characters only (for `{timestamp}-{name}.log`).
fn sanitize_component(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') {
                c
            } else if c.is_whitespace() {
                '_'
            } else if c.is_alphanumeric() {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('_').to_string();
    let limited: String = trimmed.chars().take(64).collect();
    if limited.is_empty() {
        "model".to_string()
    } else {
        limited
    }
}

/// Read the last `max_lines` lines of a log file (best effort, reads at most the last 64 KiB).
pub fn tail_lines(path: &Path, max_lines: usize) -> Vec<String> {
    let mut file = match File::open(path) {
        Ok(f) => f,
        Err(_) => return Vec::new(),
    };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let start = len.saturating_sub(64 * 1024);
    if start > 0 {
        let _ = file.seek(SeekFrom::Start(start));
    }
    let mut buf = Vec::new();
    if file.read_to_end(&mut buf).is_err() {
        return Vec::new();
    }
    let text = String::from_utf8_lossy(&buf);
    let mut lines: Vec<String> = text.lines().map(|l| l.trim_end_matches('\r').to_string()).collect();
    if start > 0 && lines.len() > 1 {
        // The first line is probably cut in the middle.
        lines.remove(0);
    }
    if lines.len() > max_lines {
        lines = lines.split_off(lines.len() - max_lines);
    }
    lines
}

/// Windows job handle that ties the llama-server process tree to this app process:
/// `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` terminates the job (including any descendants) as
/// soon as the handle is dropped or the app process exits — even on a crash / force-kill.
struct ChildJob {
    #[cfg(windows)]
    handle: usize,
}

#[cfg(windows)]
impl Drop for ChildJob {
    fn drop(&mut self) {
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(self.handle as _);
        }
    }
}

/// Tracked llama-server process + its auto-kill job.
pub struct ManagedChild {
    child: Child,
    _job: Option<ChildJob>,
}

impl ManagedChild {
    fn new(child: Child) -> Self {
        let job = attach_kill_on_close_job(&child);
        Self { child, _job: job }
    }
}

impl Deref for ManagedChild {
    type Target = Child;

    fn deref(&self) -> &Child {
        &self.child
    }
}

impl DerefMut for ManagedChild {
    fn deref_mut(&mut self) -> &mut Child {
        &mut self.child
    }
}

#[cfg(windows)]
fn attach_kill_on_close_job(child: &Child) -> Option<ChildJob> {
    use std::mem::size_of;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    unsafe {
        let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if handle.is_null() {
            log::warn!("创建 Job Object 失败，无法启用 llama-server 进程树自动清理");
            return None;
        }
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let configured = SetInformationJobObject(
            handle,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const std::ffi::c_void,
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        if configured == 0 {
            log::warn!(
                "配置 Job Object 失败: {}",
                std::io::Error::last_os_error()
            );
            CloseHandle(handle);
            return None;
        }
        if AssignProcessToJobObject(handle, child.as_raw_handle() as _) == 0 {
            log::warn!(
                "将 llama-server 加入 Job Object 失败: {}",
                std::io::Error::last_os_error()
            );
            CloseHandle(handle);
            return None;
        }
        Some(ChildJob {
            handle: handle as usize,
        })
    }
}

#[cfg(not(windows))]
fn attach_kill_on_close_job(_child: &Child) -> Option<ChildJob> {
    None
}

fn kill_child(state: &AppState) {
    let taken = {
        let mut guard = state.child();
        guard.take()
    };
    if let Some(mut child) = taken {
        // Terminate llama-server, then close the job handle so any descendants still alive
        // inside the job are killed as well.
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// Kill the tracked process without touching the recorded instance info.
fn stop_locked(state: &Arc<AppState>, app: &AppHandle) {
    let stopping = {
        let mut active = state.write_active();
        active.as_mut().map(|info| {
            info.state = InstanceState::Stopping;
            info.clone()
        })
    };
    if let Some(info) = stopping {
        emit_instance(app, &Some(info));
    }
    kill_child(state);
    if state.active().is_some() {
        *state.write_active() = None;
        emit_instance(app, &None);
    }
    state.clear_log_lines();
}

fn mark_failed(
    app: &AppHandle,
    state: &Arc<AppState>,
    info: &InstanceInfo,
    code: &str,
    message: String,
    log_path: &Path,
) -> StartFailure {
    let mut failed = info.clone();
    failed.state = InstanceState::Failed;
    failed.error = Some(message.clone());
    let snapshot = Some(failed.clone());
    *state.write_active() = Some(failed);
    emit_instance(app, &snapshot);
    let log_display = clean_path_string(&log_path.to_string_lossy());
    let mut log_tail = state.log_lines(FAILURE_LOG_TAIL_LINES);
    if log_tail.is_empty() {
        log_tail = tail_lines(log_path, FAILURE_LOG_TAIL_LINES);
    }
    StartFailure {
        code: code.to_string(),
        message,
        log_path: Some(log_display),
        log_tail,
    }
}

/// Start `model` as the single active llama-server instance (stops any running instance first).
pub async fn start_model(
    app: AppHandle,
    state: Arc<AppState>,
    mut model: ModelEntry,
    params: StartParams,
) -> Result<InstanceInfo, StartFailure> {
    let _guard = state.process_lock.lock().await;
    let config = state.config().clone();

    // Large MoE models (weights bigger than VRAM) default to `--n-cpu-moe 999` with an automatic
    // `--n-gpu-layers` instead of `--n-gpu-layers 999`; explicit per-launch params still win.
    if model.is_moe {
        let vram = crate::gpu::vram_total_bytes();
        crate::models::apply_moe_defaults(&mut model, vram);
    }

    // ---- Validate per-launch parameters before touching the current instance ----
    let n_predict = params.n_predict.unwrap_or(model.n_predict);
    let n_gpu_layers = params.n_gpu_layers.unwrap_or(model.n_gpu_layers);
    let raw_extra_args: Vec<String> = params
        .extra_args
        .unwrap_or_else(|| model.extra_args.clone());
    let mut extra_args = crate::models::validate_extra_args(&raw_extra_args)
        .map_err(|msg| StartFailure::plain("invalid_params", msg))?;
    let auto_ctx = params.ctx_size.is_none() && model.ctx_size_auto_enabled();
    let mut ctx_size = params.ctx_size.unwrap_or(model.ctx_size);
    let timeout_sec = params.timeout_sec.unwrap_or(config.default_start_timeout_sec).clamp(1, 3600);
    let alias = params
        .alias
        .as_deref()
        .map(str::trim)
        .filter(|a| !a.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| model.name.trim().to_string());

    if alias.chars().count() > MAX_ALIAS_CHARS {
        return Err(StartFailure::plain(
            "invalid_params",
            format!("别名不能超过 {MAX_ALIAS_CHARS} 个字符"),
        ));
    }
    if alias.chars().any(|c| c.is_control()) {
        return Err(StartFailure::plain("invalid_params", "别名不能包含控制字符"));
    }
    if !auto_ctx && !(128..=4_194_304).contains(&ctx_size) {
        return Err(StartFailure::plain("invalid_params", "上下文长度需在 128-4194304 之间"));
    }
    if n_predict < -1 {
        return Err(StartFailure::plain("invalid_params", "n_predict 必须为 -1（不限制）或非负数"));
    }
    if !(-1..=99_999).contains(&n_gpu_layers) {
        return Err(StartFailure::plain(
            "invalid_params",
            "GPU 层数需在 -1-99999 之间（-1 表示不传 --n-gpu-layers，由 llama.cpp 自动决定）",
        ));
    }
    // ---- Locate binaries / model files ----
    let binary = clean_path_string(&config.llama_server_path);
    if binary.trim().is_empty() {
        return Err(StartFailure::plain(
            "no_binary",
            "尚未配置 llama-server.exe 路径，请先在「设置」页配置或自动查找",
        ));
    }
    let binary_path = PathBuf::from(&binary);
    if !binary_path.is_file() {
        return Err(StartFailure::plain(
            "no_binary",
            format!("llama-server.exe 不存在：{binary}"),
        ));
    }
    let model_file = clean_path_string(&model.primary_file);
    if !Path::new(&model_file).is_file() {
        return Err(StartFailure::plain(
            "model_missing",
            format!("模型文件不存在：{model_file}"),
        ));
    }

    // ---- Stop the previous instance (single active model) ----
    // Take one last /metrics sample so the final partial second is not lost.
    crate::metrics::capture_before_stop(&state).await;
    stop_locked(&state, &app);

    // Auto context is resolved only after the previous instance is stopped and memory usage is
    // re-sampled, so switching models sees the VRAM/RAM the old process just released.
    if auto_ctx {
        let mut prev_cpu = None;
        let hw = crate::hardware::sample_once(&state, &mut prev_cpu).await;
        let mem = crate::context::MemorySnapshot::from_hardware(&hw);
        let plan = crate::context::plan_for_launch(&model, n_gpu_layers, &extra_args, mem, None);
        ctx_size = plan.ctx_size;
        if plan.kv_offload_cpu {
            let has_flag = extra_args.iter().any(|raw| {
                let head = raw.trim().split('=').next().unwrap_or("").to_ascii_lowercase();
                head == "--no-kv-offload" || head == "-nkvo"
            });
            if !has_flag {
                extra_args.push("--no-kv-offload".to_string());
            }
        }
        log::info!(
            "自动上下文: model={} ctx={} route={} kv_offload_cpu={} fits={}",
            model.name,
            ctx_size,
            plan.route,
            plan.kv_offload_cpu,
            plan.fits_budget
        );
        if !(128..=4_194_304).contains(&ctx_size) {
            return Err(StartFailure::plain("invalid_params", "上下文长度需在 128-4194304 之间"));
        }
    }

    // ---- Prepare log file ----
    let logs_dir = &state.paths.logs_dir;
    if let Err(err) = fs::create_dir_all(logs_dir) {
        return Err(StartFailure::plain("log_failed", format!("无法创建日志目录: {err}")));
    }
    let log_name = format!("{}-{}.log", log_file_timestamp(), sanitize_component(&model.name));
    let log_path = logs_dir.join(log_name);
    let log_display = clean_path_string(&log_path.to_string_lossy());
    let log_file = match OpenOptions::new().create(true).append(true).open(&log_path) {
        Ok(f) => f,
        Err(err) => return Err(StartFailure::plain("log_failed", format!("无法写入日志文件: {err}"))),
    };
    let log_writer = Arc::new(Mutex::new(log_file));
    state.clear_log_lines();

    // ---- Build command line ----
    let mut cmd = Command::new(&binary_path);
    for arg in build_server_args(
        &model_file,
        &alias,
        ctx_size,
        n_predict,
        n_gpu_layers,
        &extra_args,
        model.supports_embeddings,
    ) {
        cmd.arg(arg);
    }
    cmd.stdin(Stdio::null());
    hide_console(&mut cmd);

    let started_at = now_rfc3339_local();
    let header_line = format!(
        "==== LlamaValet 启动 llama-server | {started_at} | model={} | alias={alias} | log={log_display} ====",
        model.name
    );
    {
        let mut writer = log_writer.lock().unwrap_or_else(|p| p.into_inner());
        let _ = writer.write_all(header_line.as_bytes());
        let _ = writer.write_all(b"\n");
        let _ = writer.flush();
    }
    state.push_log_line(header_line);

    // stdout/stderr are piped into tee threads: every line is appended to the log file and
    // mirrored into the in-memory ring buffer (last 200 lines) for live UI tailing.
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());

    let mut child = match cmd.spawn() {
        Ok(c) => ManagedChild::new(c),
        Err(err) => {
            let message = format!("无法启动 llama-server 进程: {err}");
            let failure = StartFailure {
                code: "spawn_failed".into(),
                message,
                log_path: Some(log_display),
                log_tail: state.log_lines(FAILURE_LOG_TAIL_LINES),
            };
            return Err(failure);
        }
    };
    let pid = child.id();
    if let Some(stdout) = child.stdout.take() {
        spawn_log_tee(stdout, log_writer.clone(), state.clone());
    }
    if let Some(stderr) = child.stderr.take() {
        spawn_log_tee(stderr, log_writer.clone(), state.clone());
    }
    log::info!("已启动 llama-server: pid={pid} model={} alias={alias} log={log_display}", model.name);

    let info = InstanceInfo {
        model_id: model.id.clone(),
        model_name: model.name.clone(),
        alias,
        quantization: model.quantization.clone(),
        pid,
        port: LLAMA_SERVER_PORT,
        state: InstanceState::Starting,
        started_at,
        log_file: log_display.clone(),
        ctx_size,
        n_predict,
        n_gpu_layers,
        extra_args,
        error: None,
        snapshot: None,
    };
    {
        let mut guard = state.child();
        *guard = Some(child);
    }
    *state.write_active() = Some(info.clone());
    emit_instance(&app, &Some(info.clone()));

    // ---- Poll /health until ready, timeout or early exit ----
    let client = match reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(3))
        .build()
    {
        Ok(c) => c,
        Err(err) => {
            kill_child(&state);
            return Err(mark_failed(
                &app,
                &state,
                &info,
                "internal",
                format!("无法创建 HTTP 客户端: {err}"),
                &log_path,
            ));
        }
    };
    let health_url = format!("http://127.0.0.1:{LLAMA_SERVER_PORT}/health");
    let deadline = tokio::time::Instant::now() + Duration::from_secs(timeout_sec);
    let mut last_probe: Option<String> = None;

    loop {
        // Process still alive?
        {
            let mut guard = state.child();
            match guard.as_mut() {
                Some(child) if child.id() == pid => match child.try_wait() {
                    Ok(Some(status)) => {
                        *guard = None;
                        let message = match status.code() {
                            Some(code) => format!("llama-server 进程提前退出（退出码 {code}）"),
                            None => "llama-server 进程提前退出".to_string(),
                        };
                        return Err(mark_failed(&app, &state, &info, "exited", message, &log_path));
                    }
                    Ok(None) => {}
                    Err(err) => {
                        log::warn!("检查 llama-server 进程状态失败: {err}");
                    }
                },
                Some(_) => return Err(StartFailure::plain("stopped", "启动已被新的操作取代")),
                None => return Err(StartFailure::plain("stopped", "启动已取消")),
            }
        }

        if tokio::time::Instant::now() >= deadline {
            kill_child(&state);
            let probe = last_probe
                .as_deref()
                .map(|p| format!("（最后一次探测：{p}）"))
                .unwrap_or_default();
            let message = format!("启动超时：{timeout_sec} 秒内 /health 未就绪{probe}");
            return Err(mark_failed(&app, &state, &info, "timeout", message, &log_path));
        }

        match client.get(&health_url).send().await {
            Ok(resp) if resp.status().is_success() => {
                let mut running = info.clone();
                running.state = InstanceState::Running;
                *state.write_active() = Some(running.clone());
                emit_instance(&app, &Some(running.clone()));
                if auto_ctx {
                    let mut models = state.write_models();
                    if let Some(entry) = models.iter_mut().find(|m| m.id == model.id) {
                        if entry.ctx_size != ctx_size {
                            entry.ctx_size = ctx_size;
                            if let Err(err) = state.persist_models(&models) {
                                log::warn!("保存自动上下文失败: {err}");
                            }
                        }
                    }
                }
                let app_mon = app.clone();
                let state_mon = state.clone();
                tokio::spawn(async move { monitor(app_mon, state_mon, pid).await });
                return Ok(running);
            }
            Ok(resp) => {
                last_probe = Some(format!("HTTP {}", resp.status().as_u16()));
            }
            Err(err) => {
                last_probe = Some(err.to_string());
            }
        }
        tokio::time::sleep(HEALTH_POLL_INTERVAL).await;
    }
}

/// Tee one child pipe into the log file and the in-memory ring buffer.
fn spawn_log_tee<R: Read + Send + 'static>(reader: R, log_file: Arc<Mutex<File>>, state: Arc<AppState>) {
    std::thread::spawn(move || {
        let mut reader = BufReader::new(reader);
        let mut buf: Vec<u8> = Vec::new();
        loop {
            buf.clear();
            match reader.read_until(b'\n', &mut buf) {
                Ok(0) => break,
                Ok(_) => {
                    {
                        let mut writer = log_file.lock().unwrap_or_else(|p| p.into_inner());
                        let _ = writer.write_all(&buf);
                        let _ = writer.flush();
                    }
                    let text = String::from_utf8_lossy(&buf);
                    let line = text.trim_end_matches(['\r', '\n']);
                    if !line.is_empty() {
                        state.push_log_line(line.to_string());
                    }
                }
                Err(_) => break,
            }
        }
    });
}

async fn monitor(app: AppHandle, state: Arc<AppState>, pid: u32) {
    loop {
        tokio::time::sleep(Duration::from_secs(1)).await;
        let exited = {
            let mut guard = state.child();
            match guard.as_mut() {
                Some(child) if child.id() == pid => match child.try_wait() {
                    Ok(Some(status)) => {
                        *guard = None;
                        Some(status)
                    }
                    _ => None,
                },
                // Stopped intentionally, or a newer instance took over.
                _ => return,
            }
        };
        if let Some(status) = exited {
            log::warn!("llama-server 意外退出: pid={pid} status={status:?}");
            let snapshot = {
                let mut active = state.write_active();
                match active.as_mut() {
                    Some(info) if info.pid == pid && info.state == InstanceState::Running => {
                        info.state = InstanceState::Failed;
                        info.error = Some(match status.code() {
                            Some(code) => format!("llama-server 意外退出（退出码 {code}）"),
                            None => "llama-server 意外退出".to_string(),
                        });
                        Some(info.clone())
                    }
                    _ => None,
                }
            };
            if let Some(info) = snapshot {
                emit_instance(&app, &Some(info));
            }
            return;
        }
    }
}

/// Stop the active instance (if any). Safe to call when idle.
pub async fn stop_active(app: &AppHandle, state: &Arc<AppState>) -> Result<(), String> {
    let _guard = state.process_lock.lock().await;
    crate::metrics::capture_before_stop(state).await;
    stop_locked(state, app);
    Ok(())
}

/// Best-effort synchronous cleanup used when the app exits: stops the active llama-server
/// (and its process tree via the job object). Safe to call multiple times.
pub fn shutdown(state: &Arc<AppState>) {
    kill_child(state);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_log_component() {
        assert_eq!(sanitize_component("Qwen2.5-7B-Instruct (Q4_K_M)"), "Qwen2.5-7B-Instruct__Q4_K_M");
        assert_eq!(sanitize_component("a/b\\c:d*e?f"), "a_b_c_d_e_f");
        assert_eq!(sanitize_component("中文模型"), "中文模型");
        assert_eq!(sanitize_component("   "), "model");
    }

    #[test]
    fn tail_lines_reads_last_lines() {
        let dir = std::env::temp_dir().join(format!("llamavalet-process-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.log");
        fs::write(&path, "l1\nl2\r\nl3\nl4\n").unwrap();
        assert_eq!(tail_lines(&path, 2), vec!["l3", "l4"]);
        assert_eq!(tail_lines(&path, 10), vec!["l1", "l2", "l3", "l4"]);
        assert!(tail_lines(&dir.join("missing.log"), 3).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn build_server_args_adds_embedding_flag_when_enabled() {
        let base = build_server_args("m.gguf", "alias", 4096, -1, -1, &[], false);
        assert!(base.contains(&"--metrics".to_string()));
        assert!(!base.contains(&"--embedding".to_string()));
        assert!(!base.contains(&"--n-gpu-layers".to_string()));

        let emb = build_server_args("m.gguf", "alias", 4096, -1, 20, &[], true);
        assert!(emb.contains(&"--embedding".to_string()));
        assert_eq!(emb.windows(2).find(|w| w[0] == "--n-gpu-layers").map(|w| w[1].as_str()), Some("20"));
        // Placed before custom args so user arguments still come last.
        let pos = emb.iter().position(|a| a == "--embedding").unwrap();
        assert!(emb[..pos].iter().any(|a| a == "--metrics"));

        // An explicit user-supplied embedding flag is not duplicated.
        let explicit = build_server_args("m.gguf", "a", 512, 8, -1, &["--embeddings".into()], true);
        assert_eq!(explicit.iter().filter(|a| a.starts_with("--embedding")).count(), 1);
        assert!(explicit.contains(&"--embeddings".to_string()));
        assert!(!explicit.contains(&"--embedding".to_string()));
    }

    #[test]
    fn plain_failure_serializes() {
        let f = StartFailure::plain("no_binary", "未配置");
        let v = serde_json::to_value(&f).unwrap();
        assert_eq!(v["code"], "no_binary");
        assert_eq!(v["log_tail"].as_array().unwrap().len(), 0);
    }
}

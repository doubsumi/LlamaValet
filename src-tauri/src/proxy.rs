//! RoutingProxy (M3): OpenAI-compatible proxy on the configured proxy port (default 18080).
//!
//! Responsibilities (design doc §6.4, §7.1, §7.2):
//! - `GET  /v1/models`                → every registered model (`id = name`)
//! - `POST /v1/chat/completions` etc. → route by `model`; switch the single active llama-server if
//!                                      needed (queue for in-flight requests or interrupt them), then
//!                                      forward and stream the upstream response (SSE pass-through)
//! - `GET  /health`                   → proxy + active-model health
//! - `GET  /api/agent/config`         → agent discovery/config document
//! - other `/v1/*`                    → pass-through using the same routing
//!
//! All requests go to `llama-server` on `127.0.0.1:8080`. The proxy binds `127.0.0.1` by
//! default and only switches to `0.0.0.0` while `lan_access_enabled` is on (M5), so the app
//! never exposes a LAN listener (or triggers a firewall prompt) at startup.

use std::net::{Ipv4Addr, SocketAddr};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use axum::body::{to_bytes, Body, Bytes};
use axum::extract::{ConnectInfo, Request, State};
use axum::http::{header, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Router;
use futures_util::stream::{self, Stream, StreamExt};
use serde_json::{json, Value};
use tauri::AppHandle;
use tokio::sync::{watch, OwnedRwLockReadGuard, RwLock};

use crate::config::{Config, LLAMA_SERVER_PORT};
use crate::models::{moe_exceeds_vram, ModelEntry};
use crate::process::{self, InstanceInfo, InstanceState, StartParams};
use crate::state::AppState;

const MAX_BODY_BYTES: usize = 128 * 1024 * 1024;
const MAX_SWITCH_ATTEMPTS: usize = 4;
const AGENT_CONFIG_SCHEMA_VERSION: &str = "1.0";

// ---------------------------------------------------------------------------
// Shared runtime / control
// ---------------------------------------------------------------------------

/// Coordination primitives shared across proxy server restarts.
pub struct ProxyRuntime {
    /// Queue mode gate: forwarded requests hold a read guard for the whole response
    /// (including SSE streaming); a model switch takes the write guard, which waits for
    /// all in-flight requests to finish and blocks new ones until the switch completes.
    pub gate: Arc<RwLock<()>>,
    /// Serializes interrupt-mode switches (when `queue_on_switch = false`).
    pub switch_lock: tokio::sync::Mutex<()>,
    /// Number of forwarded requests currently in flight (observability + docs §6.4).
    pub in_flight: AtomicUsize,
}

impl ProxyRuntime {
    fn new() -> Self {
        Self {
            gate: Arc::new(RwLock::new(())),
            switch_lock: tokio::sync::Mutex::new(()),
            in_flight: AtomicUsize::new(0),
        }
    }
}

/// Control block stored in `AppState` and shared with the supervisor task.
pub struct ProxyControl {
    pub runtime: Arc<ProxyRuntime>,
    pub bound_port: Option<u16>,
    pub last_error: Option<String>,
    rerun_tx: watch::Sender<u64>,
}

impl ProxyControl {
    pub fn new() -> Self {
        let (rerun_tx, _rx) = watch::channel(0u64);
        Self {
            runtime: Arc::new(ProxyRuntime::new()),
            bound_port: None,
            last_error: None,
            rerun_tx,
        }
    }

    fn subscribe(&self) -> watch::Receiver<u64> {
        self.rerun_tx.subscribe()
    }

    fn request_rebind(&self) {
        let next = self.rerun_tx.borrow().wrapping_add(1);
        let _ = self.rerun_tx.send(next);
    }
}

#[derive(Clone)]
struct ProxyCtx {
    app: AppHandle,
    state: Arc<AppState>,
    port: u16,
    runtime: Arc<ProxyRuntime>,
    client: reqwest::Client,
}

/// Ask the supervisor to rebind the listener (called after `proxy_port` changes in config).
pub fn rebind(state: &AppState) {
    state.proxy().request_rebind();
}

/// Snapshot of the proxy state for the UI.
#[derive(Debug, Clone, serde::Serialize)]
pub struct ProxyStatus {
    pub configured_port: u16,
    pub bound_port: Option<u16>,
    pub running: bool,
    pub error: Option<String>,
    pub local_base_url: String,
    pub agent_config_url: String,
    pub in_flight: usize,
    pub lan_access_enabled: bool,
    /// `http://{lan_ip}:{port}/v1` when LAN access is enabled and a LAN IP is known.
    pub lan_base_url: Option<String>,
    /// `http://{lan_ip}:{port}/api/agent/config` when LAN access is enabled and a LAN IP is known.
    pub lan_agent_config_url: Option<String>,
}

pub fn status(state: &AppState) -> ProxyStatus {
    let config = state.config();
    let port = config.proxy_port;
    let control = state.proxy();
    let lan_ip = if config.lan_access_enabled {
        lan_ip()
    } else {
        None
    };
    ProxyStatus {
        configured_port: port,
        bound_port: control.bound_port,
        running: control.bound_port == Some(port),
        error: control.last_error.clone(),
        local_base_url: format!("http://127.0.0.1:{port}/v1"),
        agent_config_url: format!("http://127.0.0.1:{port}/api/agent/config"),
        in_flight: control.runtime.in_flight.load(Ordering::Relaxed),
        lan_access_enabled: config.lan_access_enabled,
        lan_base_url: lan_ip.as_ref().map(|ip| format!("http://{ip}:{port}/v1")),
        lan_agent_config_url: lan_ip.as_ref().map(|ip| format!("http://{ip}:{port}/api/agent/config")),
    }
}

/// Listen address for the proxy: loopback only unless LAN access is explicitly enabled.
pub fn bind_addr(port: u16, lan_enabled: bool) -> SocketAddr {
    if lan_enabled {
        SocketAddr::from((Ipv4Addr::UNSPECIFIED, port))
    } else {
        SocketAddr::from((Ipv4Addr::LOCALHOST, port))
    }
}

/// Spawn the proxy supervisor (loopback-only by default, rebinding when config changes).
pub fn spawn(app: AppHandle, state: Arc<AppState>) {
    let mut rerun_rx = state.proxy().subscribe();
    log::info!("代理监督任务已启动");
    tauri::async_runtime::spawn(async move {
        loop {
            // Mark the current generation as seen before reading the config, so a rebind request
            // arriving during bind/serve is never lost.
            let _ = *rerun_rx.borrow_and_update();
            let (port, lan_enabled) = {
                let config = state.config();
                (config.proxy_port, config.lan_access_enabled)
            };
            let addr = bind_addr(port, lan_enabled);
            let listener = match tokio::net::TcpListener::bind(addr).await {
                Ok(l) => l,
                Err(err) => {
                    let message = format!("代理端口 {port} 监听失败：{err}（请检查端口是否被占用）");
                    log::error!("{message}");
                    {
                        let mut control = state.proxy();
                        control.bound_port = None;
                        control.last_error = Some(message);
                    }
                    tokio::select! {
                        _ = rerun_rx.changed() => {}
                        _ = tokio::time::sleep(Duration::from_secs(3)) => {}
                    }
                    continue;
                }
            };

            {
                let mut control = state.proxy();
                control.bound_port = Some(port);
                control.last_error = None;
            }
            if lan_enabled {
                log::info!("代理服务已监听 0.0.0.0:{port}（局域网访问已开启；本机地址 http://127.0.0.1:{port}/v1）");
            } else {
                log::info!("代理服务已监听 127.0.0.1:{port}（仅本机）");
            }

            let client = reqwest::Client::builder()
                .no_proxy()
                .connect_timeout(Duration::from_secs(5))
                .build()
                .unwrap_or_else(|_| reqwest::Client::new());
            let ctx = ProxyCtx {
                app: app.clone(),
                state: state.clone(),
                port,
                runtime: state.proxy().runtime.clone(),
                client,
            };
            let router = Router::new().fallback(dispatch).with_state(ctx);

            let mut shutdown_rx = rerun_rx.clone();
            let shutdown = async move {
                // Returns on the next config change (port change) or when the sender is dropped.
                let _ = shutdown_rx.changed().await;
            };
            let result = axum::serve(
                listener,
                router.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .with_graceful_shutdown(shutdown)
            .await;

            {
                let mut control = state.proxy();
                control.bound_port = None;
                if let Err(err) = result {
                    let message = format!("代理服务异常退出：{err}");
                    log::error!("{message}");
                    control.last_error = Some(message);
                }
            }
        }
    });
}

// ---------------------------------------------------------------------------
// Errors & small helpers
// ---------------------------------------------------------------------------

struct ApiError {
    status: StatusCode,
    payload: Value,
}

impl ApiError {
    fn new(status: StatusCode, code: &str, message: impl Into<String>) -> Self {
        let kind = match status.as_u16() {
            400..=499 if status == StatusCode::FORBIDDEN => "permission_error",
            400..=499 => "invalid_request_error",
            500..=599 => "server_error",
            _ => "api_error",
        };
        Self {
            status,
            payload: json!({
                "error": {
                    "message": message.into(),
                    "type": kind,
                    "param": Value::Null,
                    "code": code,
                }
            }),
        }
    }

    fn with_extra(mut self, key: &str, value: Value) -> Self {
        if let Some(obj) = self.payload.get_mut("error").and_then(|v| v.as_object_mut()) {
            obj.insert(key.to_string(), value);
        }
        self
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, axum::Json(self.payload)).into_response()
    }
}

fn add_cors(mut response: Response) -> Response {
    let headers = response.headers_mut();
    headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static("*"));
    headers.insert(header::ACCESS_CONTROL_ALLOW_HEADERS, HeaderValue::from_static("*"));
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET, POST, OPTIONS"),
    );
    headers.insert(header::ACCESS_CONTROL_MAX_AGE, HeaderValue::from_static("600"));
    response
}

fn unix_now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn rfc3339_to_unix(ts: &str) -> i64 {
    time::OffsetDateTime::parse(ts, &time::format_description::well_known::Rfc3339)
        .map(|t| t.unix_timestamp())
        .unwrap_or_else(|_| unix_now())
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok();
            if let Some(v) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Local LAN IPv4 address (best effort; `None` when offline). Uses the Windows adapter table
/// only — never opens a socket or contacts an external address.
pub(crate) fn lan_ip() -> Option<String> {
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::NetworkManagement::IpHelper::{
            GetAdaptersAddresses, GAA_FLAG_INCLUDE_GATEWAYS, GAA_FLAG_SKIP_ANYCAST,
            GAA_FLAG_SKIP_DNS_SERVER, GAA_FLAG_SKIP_MULTICAST, IP_ADAPTER_ADDRESSES_LH,
        };
        use windows_sys::Win32::NetworkManagement::Ndis::IfOperStatusUp;
        use windows_sys::Win32::Networking::WinSock::{AF_INET, AF_UNSPEC, SOCKADDR_IN};

        const ERROR_BUFFER_OVERFLOW: u32 = 111;
        const IF_TYPE_SOFTWARE_LOOPBACK: u32 = 24;
        const IF_TYPE_TUNNEL: u32 = 131;

        fn usable(ip: Ipv4Addr) -> bool {
            !ip.is_loopback()
                && !ip.is_unspecified()
                && !ip.is_link_local()
                && !ip.is_broadcast()
                && !ip.is_multicast()
        }

        unsafe fn first_ipv4(adapter: &IP_ADAPTER_ADDRESSES_LH) -> Option<Ipv4Addr> {
            let mut unicast = adapter.FirstUnicastAddress;
            while !unicast.is_null() {
                let entry = &*unicast;
                let sockaddr = entry.Address.lpSockaddr;
                if !sockaddr.is_null() && (*sockaddr).sa_family == AF_INET as u16 {
                    let sin = &*(sockaddr as *const SOCKADDR_IN);
                    // `S_addr` keeps network byte order in memory; `to_ne_bytes` recovers the
                    // four address octets directly.
                    let octets = sin.sin_addr.S_un.S_addr.to_ne_bytes();
                    let ip = Ipv4Addr::new(octets[0], octets[1], octets[2], octets[3]);
                    if usable(ip) {
                        return Some(ip);
                    }
                }
                unicast = entry.Next;
            }
            None
        }

        let flags = GAA_FLAG_SKIP_ANYCAST
            | GAA_FLAG_SKIP_MULTICAST
            | GAA_FLAG_SKIP_DNS_SERVER
            | GAA_FLAG_INCLUDE_GATEWAYS;
        let mut size: u32 = 32 * 1024;
        let mut buf: Vec<u8> = Vec::new();
        let mut attempts = 0u8;
        loop {
            buf.resize(size as usize, 0);
            let ret = GetAdaptersAddresses(
                AF_UNSPEC as u32,
                flags,
                std::ptr::null(),
                buf.as_mut_ptr() as *mut IP_ADAPTER_ADDRESSES_LH,
                &mut size,
            );
            if ret == 0 {
                break;
            }
            if ret == ERROR_BUFFER_OVERFLOW && attempts < 4 {
                attempts += 1;
                continue;
            }
            return None;
        }

        // Prefer an up adapter that has a gateway (the real LAN route); fall back to any up
        // non-loopback / non-tunnel adapter with a usable IPv4 address.
        let mut fallback: Option<Ipv4Addr> = None;
        let mut adapter = buf.as_ptr() as *const IP_ADAPTER_ADDRESSES_LH;
        while !adapter.is_null() {
            let current = &*adapter;
            if current.OperStatus == IfOperStatusUp
                && current.IfType != IF_TYPE_SOFTWARE_LOOPBACK
                && current.IfType != IF_TYPE_TUNNEL
            {
                if let Some(ip) = first_ipv4(current) {
                    if !current.FirstGatewayAddress.is_null() {
                        return Some(ip.to_string());
                    }
                    if fallback.is_none() {
                        fallback = Some(ip);
                    }
                }
            }
            adapter = current.Next;
        }
        fallback.map(|ip| ip.to_string())
    }
    #[cfg(not(windows))]
    {
        None
    }
}

// ---------------------------------------------------------------------------
// Model resolution
// ---------------------------------------------------------------------------

/// Resolve a client-supplied `model` value: exact name, id, case-insensitive name,
/// display name, primary file name or its stem (design doc §6.4 step 1).
pub fn resolve_model<'a>(models: &'a [ModelEntry], requested: &str) -> Option<&'a ModelEntry> {
    let query = requested.trim();
    if query.is_empty() {
        return None;
    }
    if let Some(m) = models.iter().find(|m| m.name == query) {
        return Some(m);
    }
    if let Some(m) = models.iter().find(|m| m.id == query) {
        return Some(m);
    }
    if let Some(m) = models.iter().find(|m| m.name.eq_ignore_ascii_case(query)) {
        return Some(m);
    }
    if let Some(m) = models
        .iter()
        .find(|m| m.effective_display_name().eq_ignore_ascii_case(query))
    {
        return Some(m);
    }
    models.iter().find(|m| {
        let path = std::path::Path::new(&m.primary_file);
        let file_name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        let stem = path.file_stem().and_then(|n| n.to_str()).unwrap_or("");
        (!file_name.is_empty() && file_name.eq_ignore_ascii_case(query))
            || (!stem.is_empty() && stem.eq_ignore_ascii_case(query))
    })
}

fn unknown_model_response(models: &[ModelEntry], requested: &str) -> Response {
    let available: Vec<String> = models.iter().map(|m| m.name.clone()).collect();
    let message = format!(
        "未知模型「{requested}」。可用模型：{}",
        if available.is_empty() {
            "（无）".to_string()
        } else {
            available.join("、")
        }
    );
    ApiError::new(StatusCode::BAD_REQUEST, "unknown_model", message)
        .with_extra("available", json!(available))
        .into_response()
}

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

async fn dispatch(State(ctx): State<ProxyCtx>, req: Request) -> Response {
    add_cors(dispatch_inner(ctx, req).await)
}

async fn dispatch_inner(ctx: ProxyCtx, req: Request) -> Response {
    let method = req.method().clone();
    let raw_path = req.uri().path().to_string();
    let path = if raw_path.len() > 1 {
        raw_path.trim_end_matches('/').to_string()
    } else {
        raw_path.clone()
    };
    let query = req.uri().query().map(|q| q.to_string());

    // CORS preflight
    if method == Method::OPTIONS {
        return StatusCode::NO_CONTENT.into_response();
    }

    // Defense in depth: the listener is loopback-only unless LAN access is enabled, and even
    // if a non-loopback client reaches it (stale listener during rebind) reject it.
    if !ctx.state.config().lan_access_enabled {
        if let Some(ConnectInfo(addr)) = req.extensions().get::<ConnectInfo<SocketAddr>>() {
            if !addr.ip().is_loopback() {
                return ApiError::new(
                    StatusCode::FORBIDDEN,
                    "lan_access_disabled",
                    "局域网访问未开启：请在 LlamaValet 中开启「局域网访问」后重试",
                )
                .into_response();
            }
        }
    }

    match (method, path.as_str()) {
        (Method::GET, "/health") => handle_health(&ctx).await,
        (Method::GET, "/api/agent/config") => handle_agent_config(&ctx),
        (Method::GET, "/v1/models") => handle_models(&ctx),
        (Method::GET, p) if p.starts_with("/v1/models/") => {
            let raw_id = &p["/v1/models/".len()..];
            let id = percent_decode(raw_id);
            handle_model_get(&ctx, &id)
        }
        (Method::POST, "/v1/chat/completions") => handle_v1(&ctx, req, query.as_deref(), RouteKind::Chat).await,
        (Method::POST, "/v1/completions") => handle_v1(&ctx, req, query.as_deref(), RouteKind::Completion).await,
        (Method::POST, "/v1/embeddings") => handle_v1(&ctx, req, query.as_deref(), RouteKind::Embeddings).await,
        (_, p) if p.starts_with("/v1/") => handle_v1(&ctx, req, query.as_deref(), RouteKind::Other).await,
        (m, p) => ApiError::new(
            StatusCode::NOT_FOUND,
            "not_found",
            format!("未找到路由：{m} {p}"),
        )
        .into_response(),
    }
}

// ---------------------------------------------------------------------------
// Introspection endpoints
// ---------------------------------------------------------------------------

fn model_json(m: &ModelEntry) -> Value {
    json!({
        "id": m.name,
        "object": "model",
        "created": rfc3339_to_unix(&m.added_at),
        "owned_by": "local",
    })
}

fn handle_models(ctx: &ProxyCtx) -> Response {
    let models = ctx.state.models();
    let data: Vec<Value> = models.iter().map(model_json).collect();
    axum::Json(json!({ "object": "list", "data": data })).into_response()
}

fn handle_model_get(ctx: &ProxyCtx, id: &str) -> Response {
    let models = ctx.state.models();
    match resolve_model(&models, id) {
        Some(m) => axum::Json(model_json(m)).into_response(),
        None => ApiError::new(StatusCode::NOT_FOUND, "model_not_found", format!("模型不存在：{id}")).into_response(),
    }
}

async fn handle_health(ctx: &ProxyCtx) -> Response {
    let active = ctx.state.active();
    let running = active
        .as_ref()
        .filter(|info| info.state == InstanceState::Running)
        .cloned();
    let llama_healthy = match running {
        Some(_) => {
            let url = format!("http://127.0.0.1:{LLAMA_SERVER_PORT}/health");
            match ctx
                .client
                .get(&url)
                .timeout(Duration::from_millis(1500))
                .send()
                .await
            {
                Ok(resp) => resp.status().is_success(),
                Err(_) => false,
            }
        }
        None => false,
    };
    let config = ctx.state.config().clone();
    let models_count = ctx.state.models().len();
    axum::Json(json!({
        "status": "ok",
        "active_model": running.map(|i| i.model_name),
        "llama_healthy": llama_healthy,
        "proxy_port": ctx.port,
        "lan_access_enabled": config.lan_access_enabled,
        "models_count": models_count,
    }))
    .into_response()
}

fn agent_config_document(ctx: &ProxyCtx) -> Value {
    let state = &ctx.state;
    let config = state.config().clone();
    let raw_models = state.models().clone();
    let active = state
        .active()
        .filter(|i| i.state == InstanceState::Running || i.state == InstanceState::Starting);
    let active_name = active.as_ref().map(|i| i.model_name.clone());
    let active_ctx = active.as_ref().map(|i| (i.model_id.clone(), i.ctx_size));
    let mem = crate::context::MemorySnapshot::current(state);
    let models = crate::context::enrich_for_display(
        &raw_models,
        mem,
        active_ctx.as_ref().map(|(id, ctx)| (id.as_str(), *ctx)),
    );
    let lan_base_url = if config.lan_access_enabled {
        lan_ip().map(|ip| format!("http://{ip}:{}/v1", ctx.port))
    } else {
        None
    };
    build_agent_config(
        &config,
        &models,
        active_name,
        ctx.port,
        lan_base_url,
        crate::gpu::vram_total_bytes(),
    )
}

/// Pure builder for `GET /api/agent/config` (design doc §7.2) — kept separate from `ProxyCtx`
/// so the full response contract can be unit-tested without a running app.
fn build_agent_config(
    config: &Config,
    models: &[ModelEntry],
    active_name: Option<String>,
    port: u16,
    lan_base_url: Option<String>,
    vram_total_bytes: Option<u64>,
) -> Value {
    let model_items: Vec<Value> = models
        .iter()
        .map(|m| {
            let max_output_tokens = if m.n_predict >= 0 {
                m.n_predict
            } else {
                m.ctx_size as i64
            };
            let is_active = active_name.as_deref() == Some(m.name.as_str());
            json!({
                "id": m.name,
                "display_name": m.effective_display_name(),
                "context_window": m.ctx_size,
                "max_output_tokens": max_output_tokens,
                "supports_chat": m.supports_chat,
                "supports_completion": m.supports_completion,
                "supports_embeddings": m.supports_embeddings,
                "supports_tools": m.supports_tools,
                "quantization": m.quantization,
                "parameter_count": m.parameter_count(),
                "file_size_bytes": m.size_bytes,
                "recommended": m.recommended,
                "is_active": is_active,
                "is_moe": m.is_moe,
                "moe_cpu_offload": moe_exceeds_vram(m, vram_total_bytes),
            })
        })
        .collect();

    let note = if config.queue_on_switch {
        format!(
            "切换模型会等待当前进行中的请求结束，然后停止旧实例并启动目标模型（最长等待 {} 秒，冷启动约 10-60 秒）。指定任一模型的 id 作为请求的 model 字段即可自动切换。",
            config.auto_switch_timeout_sec
        )
    } else {
        format!(
            "切换模型会立即中断当前进行中的请求，停止旧实例并启动目标模型（最长等待 {} 秒，冷启动约 10-60 秒）。指定任一模型的 id 作为请求的 model 字段即可自动切换。",
            config.auto_switch_timeout_sec
        )
    };

    json!({
        "schema_version": AGENT_CONFIG_SCHEMA_VERSION,
        "proxy": {
            "local_base_url": format!("http://127.0.0.1:{port}/v1"),
            "lan_base_url": lan_base_url,
            "api_key": Value::Null,
            "openai_compatible": true,
            "streaming": true,
            "endpoints": {
                "chat_completions": "/v1/chat/completions",
                "completions": "/v1/completions",
                "embeddings": "/v1/embeddings",
                "models": "/v1/models",
            },
        },
        "active_model": active_name,
        "models": model_items,
        "switch_behavior": {
            "mode": if config.queue_on_switch { "queue" } else { "interrupt" },
            "max_switch_wait_sec": config.auto_switch_timeout_sec,
            "note": note,
        },
    })
}

fn handle_agent_config(ctx: &ProxyCtx) -> Response {
    axum::Json(agent_config_document(ctx)).into_response()
}

// ---------------------------------------------------------------------------
// /v1 proxy + model routing
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RouteKind {
    Chat,
    Completion,
    Embeddings,
    /// Any other `/v1/*` endpoint: passed through to the routed model.
    Other,
}

/// Holds the queue gate read guard plus the in-flight counter for the lifetime of one forwarded
/// response (until the response body stream finishes or is dropped).
struct RequestGuard {
    runtime: Arc<ProxyRuntime>,
    _read: OwnedRwLockReadGuard<()>,
}

impl RequestGuard {
    fn new(runtime: Arc<ProxyRuntime>, read: OwnedRwLockReadGuard<()>) -> Self {
        runtime.in_flight.fetch_add(1, Ordering::AcqRel);
        Self { runtime, _read: read }
    }
}

impl Drop for RequestGuard {
    fn drop(&mut self) {
        self.runtime.in_flight.fetch_sub(1, Ordering::AcqRel);
    }
}

fn running_instance(ctx: &ProxyCtx, model: &ModelEntry) -> Option<InstanceInfo> {
    let active = ctx.state.active()?;
    if active.state == InstanceState::Running
        && (active.model_id == model.id || active.model_name == model.name)
    {
        Some(active)
    } else {
        None
    }
}

fn active_running(ctx: &ProxyCtx) -> Option<InstanceInfo> {
    ctx.state
        .active()
        .filter(|i| i.state == InstanceState::Running)
}

async fn start_and_wait(ctx: &ProxyCtx, model: &ModelEntry, timeout_sec: u64) -> Result<InstanceInfo, ApiError> {
    log::info!(
        "代理触发的模型切换: {} → {} (timeout={}s)",
        active_running(ctx).map(|i| i.model_name).unwrap_or_else(|| "none".into()),
        model.name,
        timeout_sec
    );
    let params = StartParams {
        timeout_sec: Some(timeout_sec),
        ..Default::default()
    };
    match process::start_model(ctx.app.clone(), ctx.state.clone(), model.clone(), params).await {
        Ok(info) => {
            log::info!("代理切换完成: {} 已就绪 (pid={})", info.model_name, info.pid);
            Ok(info)
        }
        Err(failure) => {
            log::warn!("代理切换失败: {} → {}: {}", model.name, failure.code, failure.message);
            let mut err = ApiError::new(
                StatusCode::BAD_GATEWAY,
                "model_start_failed",
                format!("切换到模型「{}」失败：{}", model.name, failure.message),
            )
            .with_extra("detail_code", Value::String(failure.code.clone()))
            .with_extra(
                "log_path",
                failure.log_path.clone().map(Value::String).unwrap_or(Value::Null),
            )
            .with_extra("log_tail", json!(failure.log_tail));
            if failure.code == "stopped" {
                err = ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "switch_interrupted", format!("模型「{}」的切换被新的操作取代，请重试", model.name));
            }
            Err(err)
        }
    }
}

/// Ensure `model` is the running active instance and return it together with the request guard
/// (gate read lock + in-flight count) that must be held while forwarding the request.
async fn ensure_model_ready(ctx: &ProxyCtx, model: &ModelEntry) -> Result<(InstanceInfo, RequestGuard), ApiError> {
    let config = ctx.state.config().clone();
    let queue = config.queue_on_switch;
    let timeout_sec = config.auto_switch_timeout_sec.max(1);

    for _ in 0..MAX_SWITCH_ATTEMPTS {
        if queue {
            // Fast path: active model matches → hold read guard for the forwarding duration.
            let read = ctx.runtime.gate.clone().read_owned().await;
            if let Some(info) = running_instance(ctx, model) {
                let guard = RequestGuard::new(ctx.runtime.clone(), read);
                return Ok((info, guard));
            }
            drop(read);

            // Switch path: write guard waits for all in-flight responses to finish and blocks
            // new requests (write-preferring), so no new request can keep the old model busy.
            let write = match tokio::time::timeout(
                Duration::from_secs(timeout_sec),
                ctx.runtime.gate.clone().write_owned(),
            )
            .await
            {
                Ok(guard) => guard,
                Err(_) => {
                    return Err(ApiError::new(
                        StatusCode::SERVICE_UNAVAILABLE,
                        "switch_timeout",
                        format!("等待当前进行中的请求结束超时（{timeout_sec} 秒），模型未切换"),
                    ));
                }
            };
            // Someone may have switched to the target while we were waiting for the write lock.
            if running_instance(ctx, model).is_some() {
                drop(write);
                continue;
            }
            let result = start_and_wait(ctx, model, timeout_sec).await;
            drop(write);
            result?;
        } else {
            // Interrupt mode: do not wait for in-flight requests.
            let read = ctx.runtime.gate.clone().read_owned().await;
            if let Some(info) = running_instance(ctx, model) {
                let guard = RequestGuard::new(ctx.runtime.clone(), read);
                return Ok((info, guard));
            }
            drop(read);

            let switch_guard = ctx.runtime.switch_lock.lock().await;
            if running_instance(ctx, model).is_some() {
                drop(switch_guard);
                continue;
            }
            let result = start_and_wait(ctx, model, timeout_sec).await;
            drop(switch_guard);
            result?;
        }
    }

    Err(ApiError::new(
        StatusCode::SERVICE_UNAVAILABLE,
        "switch_contention",
        "模型切换竞争过于频繁，请重试",
    ))
}

fn rewrite_model_field(parsed: Option<Value>, alias: &str, raw_body: &[u8]) -> Bytes {
    match parsed {
        Some(mut value) => {
            if let Some(obj) = value.as_object_mut() {
                obj.insert("model".to_string(), Value::String(alias.to_string()));
            }
            match serde_json::to_vec(&value) {
                Ok(bytes) => Bytes::from(bytes),
                Err(_) => Bytes::copy_from_slice(raw_body),
            }
        }
        None => Bytes::copy_from_slice(raw_body),
    }
}

async fn forward_and_stream(
    ctx: &ProxyCtx,
    guard: RequestGuard,
    method: &Method,
    path: &str,
    query: Option<&str>,
    accept: Option<&str>,
    body: Bytes,
    stats_model: &str,
) -> Result<Response, ApiError> {
    let url = match query {
        Some(q) if !q.is_empty() => format!("http://127.0.0.1:{LLAMA_SERVER_PORT}{path}?{q}"),
        _ => format!("http://127.0.0.1:{LLAMA_SERVER_PORT}{path}"),
    };
    let request = ctx
        .client
        .request(method.clone(), &url)
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::ACCEPT, accept.unwrap_or("*/*"))
        .body(body);
    let upstream = match request.send().await {
        Ok(resp) => resp,
        Err(err) => {
            // Surface the tracked failure reason when the child crashed / exited.
            let failed_reason = ctx.state.active().and_then(|info| {
                if info.state == InstanceState::Failed {
                    info.error
                } else {
                    None
                }
            });
            let message = match failed_reason {
                Some(reason) => format!("llama-server 不可用：{reason}"),
                None => format!("无法连接 llama-server（127.0.0.1:{LLAMA_SERVER_PORT}）：{err}"),
            };
            return Err(ApiError::new(StatusCode::BAD_GATEWAY, "upstream_unavailable", message));
        }
    };

    let status = StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    // Count completed inference requests for stats.json (`/metrics` has no request counter).
    if status.is_success() {
        crate::metrics::record_request(&ctx.state, stats_model);
    }
    let content_type = upstream.headers().get(header::CONTENT_TYPE).cloned();
    let cache_control = upstream.headers().get(header::CACHE_CONTROL).cloned();

    // Keep the guard alive until the stream ends (client disconnect drops the body → guard drop).
    let byte_stream: std::pin::Pin<Box<dyn Stream<Item = reqwest::Result<Bytes>> + Send>> =
        Box::pin(upstream.bytes_stream());
    let guarded_stream = stream::unfold((byte_stream, guard), |(mut inner, guard)| async move {
        let item = inner.next().await?;
        Some((item, (inner, guard)))
    });
    let body = Body::from_stream(guarded_stream);

    let mut builder = Response::builder().status(status);
    if let Some(ct) = content_type {
        builder = builder.header(header::CONTENT_TYPE, ct);
    }
    if let Some(cc) = cache_control {
        builder = builder.header(header::CACHE_CONTROL, cc);
    }
    // SSE responses must never be buffered by intermediaries.
    if status == StatusCode::OK {
        builder = builder.header("X-Accel-Buffering", "no");
    }
    builder
        .body(body)
        .map_err(|err| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "response_build_failed", err.to_string()))
}

async fn handle_v1(ctx: &ProxyCtx, req: Request, query: Option<&str>, kind: RouteKind) -> Response {
    let method = req.method().clone();
    let path = req.uri().path().to_string();
    let accept = req
        .headers()
        .get(header::ACCEPT)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());

    let body = match to_bytes(req.into_body(), MAX_BODY_BYTES).await {
        Ok(bytes) => bytes,
        Err(err) => {
            return ApiError::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                "body_too_large",
                format!("读取请求体失败或超过上限：{err}"),
            )
            .into_response();
        }
    };
    let parsed: Option<Value> = if body.is_empty() {
        None
    } else {
        serde_json::from_slice::<Value>(&body).ok()
    };
    if !body.is_empty() && parsed.is_none() && kind != RouteKind::Other {
        return ApiError::new(StatusCode::BAD_REQUEST, "invalid_json", "请求体不是有效的 JSON").into_response();
    }

    let requested = parsed
        .as_ref()
        .and_then(|v| v.get("model"))
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let models = ctx.state.models().clone();
    let running = active_running(ctx);
    let target: Option<ModelEntry> = match requested.as_deref() {
        Some(raw) => match resolve_model(&models, raw) {
            Some(m) => Some(m.clone()),
            None => return unknown_model_response(&models, raw),
        },
        None => running.as_ref().and_then(|info| {
            models
                .iter()
                .find(|m| m.id == info.model_id || m.name == info.model_name)
                .cloned()
        }),
    };

    let Some(target) = target else {
        // Pass-through without a resolvable model: only possible when an instance is already running.
        if kind == RouteKind::Other {
            let Some(info) = running else {
                return ApiError::new(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "no_active_model",
                    "当前没有运行中的模型；请在请求体中指定 model 为已登记的模型名称",
                )
                .into_response();
            };
            let read = ctx.runtime.gate.clone().read_owned().await;
            let guard = RequestGuard::new(ctx.runtime.clone(), read);
            let out_body = rewrite_model_field(parsed, &info.alias, &body);
            return match forward_and_stream(
                ctx,
                guard,
                &method,
                &path,
                query,
                accept.as_deref(),
                out_body,
                &info.model_name,
            )
            .await
            {
                Ok(resp) => resp,
                Err(err) => err.into_response(),
            };
        }
        return ApiError::new(
            StatusCode::BAD_REQUEST,
            "missing_model",
            "请求体缺少 model 字段；当前没有运行中的模型，请将 model 指定为已登记模型的名称",
        )
        .into_response();
    };

    // Capability gates (design doc §6.4).
    match kind {
        RouteKind::Chat if !target.supports_chat => {
            return ApiError::new(
                StatusCode::BAD_REQUEST,
                "chat_not_supported",
                format!("模型「{}」未开启 supports_chat（可在模型编辑弹窗中开启）", target.name),
            )
            .into_response();
        }
        RouteKind::Completion if !target.supports_completion => {
            return ApiError::new(
                StatusCode::BAD_REQUEST,
                "completion_not_supported",
                format!("模型「{}」未开启 supports_completion（可在模型编辑弹窗中开启）", target.name),
            )
            .into_response();
        }
        RouteKind::Embeddings if !target.supports_embeddings => {
            return ApiError::new(
                StatusCode::NOT_FOUND,
                "embeddings_not_supported",
                format!("模型「{}」未开启 supports_embeddings（可在模型编辑弹窗中开启）", target.name),
            )
            .into_response();
        }
        _ => {}
    }

    let (info, guard) = match ensure_model_ready(ctx, &target).await {
        Ok(value) => value,
        Err(err) => return err.into_response(),
    };
    let out_body = rewrite_model_field(parsed, &info.alias, &body);
    match forward_and_stream(
        ctx,
        guard,
        &method,
        &path,
        query,
        accept.as_deref(),
        out_body,
        &info.model_name,
    )
    .await
    {
        Ok(resp) => resp,
        Err(err) => err.into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Config;
    use std::net::IpAddr;

    fn sample_model(name: &str, id: &str, primary: &str) -> ModelEntry {
        let cfg = Config::default();
        let mut m = ModelEntry::from_files(
            name.to_string(),
            primary.to_string(),
            vec![primary.to_string()],
            1024,
            &cfg,
        );
        m.id = id.to_string();
        m
    }

    #[test]
    fn lan_ip_is_a_usable_ipv4_when_available() {
        if let Some(ip) = lan_ip() {
            eprintln!("lan_ip = {ip}");
            let addr: Ipv4Addr = ip.parse().expect("lan_ip must be an IPv4 address");
            assert!(!addr.is_loopback() && !addr.is_unspecified() && !addr.is_link_local());
        }
    }

    #[test]
    fn bind_address_is_loopback_unless_lan_access_enabled() {
        let local = bind_addr(18080, false);
        assert_eq!(local.ip(), IpAddr::V4(Ipv4Addr::LOCALHOST));
        assert_eq!(local.port(), 18080);
        let lan = bind_addr(18081, true);
        assert_eq!(lan.ip(), IpAddr::V4(Ipv4Addr::UNSPECIFIED));
        assert_eq!(lan.port(), 18081);
    }

    #[test]
    fn agent_config_matches_design_contract() {
        let cfg = Config::default();
        let mut model = sample_model(
            "Qwen2.5-7B-Instruct-Q4_K_M",
            "id-1",
            r"D:\Models\Qwen2.5-7B-Instruct-Q4_K_M.gguf",
        );
        model.ctx_size = 8192;
        model.n_predict = 4096;
        model.size_bytes = 4_682_412_032;
        let models = vec![model];
        let doc = build_agent_config(
            &cfg,
            &models,
            Some("Qwen2.5-7B-Instruct-Q4_K_M".into()),
            18080,
            Some("http://192.168.1.10:18080/v1".into()),
            None,
        );
        assert_eq!(doc["schema_version"], "1.0");
        assert_eq!(doc["proxy"]["local_base_url"], "http://127.0.0.1:18080/v1");
        assert_eq!(doc["proxy"]["lan_base_url"], "http://192.168.1.10:18080/v1");
        assert!(doc["proxy"]["api_key"].is_null());
        assert_eq!(doc["proxy"]["openai_compatible"], true);
        assert_eq!(doc["proxy"]["streaming"], true);
        assert_eq!(doc["proxy"]["endpoints"]["chat_completions"], "/v1/chat/completions");
        assert_eq!(doc["proxy"]["endpoints"]["completions"], "/v1/completions");
        assert_eq!(doc["proxy"]["endpoints"]["embeddings"], "/v1/embeddings");
        assert_eq!(doc["proxy"]["endpoints"]["models"], "/v1/models");
        assert_eq!(doc["active_model"], "Qwen2.5-7B-Instruct-Q4_K_M");
        assert_eq!(doc["switch_behavior"]["mode"], "queue");
        assert_eq!(doc["switch_behavior"]["max_switch_wait_sec"], 180);
        assert!(doc["switch_behavior"]["note"].as_str().unwrap().contains("等待"));

        let m = &doc["models"][0];
        assert_eq!(m["id"], "Qwen2.5-7B-Instruct-Q4_K_M");
        assert_eq!(m["display_name"], "Qwen2.5-7B-Instruct (Q4_K_M)");
        assert_eq!(m["context_window"], 8192);
        assert_eq!(m["max_output_tokens"], 4096);
        assert_eq!(m["supports_chat"], true);
        assert_eq!(m["supports_completion"], true);
        assert_eq!(m["supports_embeddings"], false);
        assert_eq!(m["supports_tools"], true);
        assert_eq!(m["quantization"], "Q4_K_M");
        assert_eq!(m["parameter_count"], "7B");
        assert_eq!(m["file_size_bytes"], 4_682_412_032u64);
        assert_eq!(m["recommended"], true);
        assert_eq!(m["is_active"], true);

        // Interrupt mode + LAN off: `mode` flips and `lan_base_url` is null.
        let mut cfg2 = Config::default();
        cfg2.queue_on_switch = false;
        let doc2 = build_agent_config(&cfg2, &[], None, 18081, None, None);
        assert_eq!(doc2["switch_behavior"]["mode"], "interrupt");
        assert!(doc2["proxy"]["lan_base_url"].is_null());
        assert!(doc2["active_model"].is_null());
        assert_eq!(doc2["proxy"]["local_base_url"], "http://127.0.0.1:18081/v1");
        assert_eq!(doc2["models"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn resolves_models_by_name_id_display_and_file() {
        let models = vec![
            sample_model("Qwen2.5-7B-Instruct-Q4_K_M", "id-1", r"D:\Models\Qwen2.5-7B-Instruct-Q4_K_M.gguf"),
            sample_model("Custom Name", "id-2", r"E:\LocalLLM\gguf\Qwen4-35B-A3B-00001-of-00002.gguf"),
        ];
        assert_eq!(resolve_model(&models, "Qwen2.5-7B-Instruct-Q4_K_M").unwrap().id, "id-1");
        assert_eq!(resolve_model(&models, "qwen2.5-7b-instruct-q4_k_m").unwrap().id, "id-1");
        assert_eq!(resolve_model(&models, "id-1").unwrap().id, "id-1");
        // display name derived from "(Q4_K_M)" suffix
        assert_eq!(resolve_model(&models, "Qwen2.5-7B-Instruct (Q4_K_M)").unwrap().id, "id-1");
        // primary file name and stem
        assert_eq!(resolve_model(&models, "Qwen4-35B-A3B-00001-of-00002.gguf").unwrap().id, "id-2");
        assert_eq!(resolve_model(&models, "Qwen4-35B-A3B-00001-of-00002").unwrap().id, "id-2");
        assert!(resolve_model(&models, "missing-model").is_none());
        assert!(resolve_model(&models, "  ").is_none());
    }

    #[test]
    fn percent_decoding_handles_model_ids() {
        assert_eq!(percent_decode("Qwen%202.5%2B"), "Qwen 2.5+");
        assert_eq!(percent_decode("plain-name_1"), "plain-name_1");
        assert_eq!(percent_decode("bad%ZZ"), "bad%ZZ");
    }

    #[test]
    fn api_error_shape_is_openai_compatible() {
        let err = ApiError::new(StatusCode::BAD_REQUEST, "unknown_model", "nope").with_extra("available", json!(["a"]));
        assert_eq!(err.payload["error"]["code"], "unknown_model");
        assert_eq!(err.payload["error"]["type"], "invalid_request_error");
        assert_eq!(err.payload["error"]["available"][0], "a");
        assert!(err.payload["error"].get("param").is_some());

        let forbidden = ApiError::new(StatusCode::FORBIDDEN, "lan_access_disabled", "x");
        assert_eq!(forbidden.payload["error"]["type"], "permission_error");
        let gateway = ApiError::new(StatusCode::BAD_GATEWAY, "model_start_failed", "x");
        assert_eq!(gateway.payload["error"]["type"], "server_error");
    }
}

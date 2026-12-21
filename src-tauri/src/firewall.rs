//! FirewallManager (M5): Windows Firewall inbound rule for LAN access to the proxy port
//! (design doc §6.7).
//!
//! - The proxy binds `127.0.0.1` by default and switches to `0.0.0.0` only while LAN access
//!   is enabled (non-loopback clients are also rejected by `proxy.rs` when disabled). This
//!   module manages the OS firewall rule that lets LAN devices reach the port.
//! - Creating / removing the rule requires administrator rights. To avoid a UAC prompt on
//!   every toggle, the first firewall operation in one app run starts a hidden elevated
//!   PowerShell worker via `Start-Process -Verb RunAs` (exactly one UAC prompt) over a private
//!   local named pipe; later operations in the same run reuse it silently. The worker exits on
//!   `QUIT` or when the app closes the pipe (EOF / app exit), so nothing elevated outlives the
//!   app session and a new app run asks for UAC once again.
//! - Rule queries (`Get-NetFirewallRule`) do not require elevation; results are cached briefly
//!   so polling the UI does not spawn a PowerShell process on every tick.

use std::time::{Duration, Instant};

use serde::Serialize;

use crate::config::Config;
use crate::state::{AppState, CachedLanRule};

const QUERY_TIMEOUT: Duration = Duration::from_secs(20);
/// How long the user has to approve / cancel the UAC prompt (or type admin credentials).
const ELEVATE_TIMEOUT: Duration = Duration::from_secs(180);
/// Per-command timeout once the helper session is established (firewall cmdlets normally < 2s).
const REQUEST_TIMEOUT: Duration = Duration::from_secs(60);
/// Cached firewall query result; keeps PowerShell queries rare while the UI watches status.
const CACHE_TTL: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct FirewallRuleInfo {
    pub exists: bool,
    pub enabled: bool,
    pub action: Option<String>,
    pub local_port: Option<String>,
    pub profile: Option<String>,
    pub protocol: Option<String>,
}

impl FirewallRuleInfo {
    /// Inbound rule allows TCP on `port` (port list may be comma separated).
    pub fn matches_port(&self, port: u16) -> bool {
        let port_str = port.to_string();
        let port_ok = self
            .local_port
            .as_deref()
            .map(|lp| lp.split(',').any(|p| p.trim() == port_str))
            .unwrap_or(false);
        let proto_ok = self
            .protocol
            .as_deref()
            .map(|p| p.eq_ignore_ascii_case("TCP"))
            .unwrap_or(false);
        port_ok && proto_ok
    }

    /// Rule exists, is enabled, allows inbound TCP on `port` for the Private profile.
    pub fn is_ok_for(&self, port: u16) -> bool {
        self.exists
            && self.enabled
            && self
                .action
                .as_deref()
                .map(|a| a.eq_ignore_ascii_case("Allow"))
                .unwrap_or(false)
            && self
                .profile
                .as_deref()
                .map(|p| p.split(',').any(|x| x.trim().eq_ignore_ascii_case("Private")))
                .unwrap_or(false)
            && self.matches_port(port)
    }
}

/// LAN access snapshot for the UI (design doc §6.7 / §8).
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct LanAccessStatus {
    /// Config flag: whether non-loopback clients are accepted by the proxy.
    pub enabled: bool,
    /// Best-effort local LAN IPv4 address (`None` when offline / loopback only).
    pub lan_ip: Option<String>,
    /// `http://{lan_ip}:{proxy_port}/v1` when access is enabled and a LAN IP is known.
    pub lan_base_url: Option<String>,
    /// `http://{lan_ip}:{proxy_port}/api/agent/config` when enabled and a LAN IP is known.
    pub lan_agent_config_url: Option<String>,
    pub firewall_rule_name: String,
    pub firewall_rule: FirewallRuleInfo,
    pub port_matches: bool,
    /// True when the firewall rule is present, enabled, Allow / Private / TCP on the proxy port.
    pub rule_ok: bool,
    /// True when the elevated helper for this app run is already established (no more UAC).
    pub elevated_session_active: bool,
}

// ---------------------------------------------------------------------------
// PowerShell script builders (pure, unit-tested)
// ---------------------------------------------------------------------------

/// Escape for a PowerShell single-quoted string literal.
fn ps_quote(value: &str) -> String {
    value.replace('\'', "''")
}

fn base64_encode(data: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((n >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(n & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

/// Encode a script as a UTF-16LE base64 `-EncodedCommand` payload (avoids cmd/PS quoting issues).
fn encode_ps_command(script: &str) -> String {
    let utf16: Vec<u8> = script.encode_utf16().flat_map(|unit| unit.to_le_bytes()).collect();
    base64_encode(&utf16)
}

/// Non-elevated query: prints `NONE` or `RULE|enabled|action|local_port|profile|protocol`.
pub fn query_script(rule_name: &str) -> String {
    let name = ps_quote(rule_name);
    format!(
        "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n\
$ErrorActionPreference = 'SilentlyContinue'\n\
$r = Get-NetFirewallRule -DisplayName '{name}' | Select-Object -First 1\n\
if ($null -eq $r) {{ Write-Output 'NONE'; exit 0 }}\n\
$pf = $r | Get-NetFirewallPortFilter | Select-Object -First 1\n\
Write-Output ('RULE|' + [string]$r.Enabled + '|' + [string]$r.Action + '|' + [string]$pf.LocalPort + '|' + [string]$r.Profile + '|' + [string]$pf.Protocol)\n\
exit 0"
    )
}

/// Elevated worker template: connects back over the private named pipe and stays alive for
/// the whole app run, executing fixed firewall commands (APPLY / REMOVE / PING / QUIT).
/// It exits when the app closes the pipe (EOF) or sends QUIT.
const WORKER_SCRIPT_TEMPLATE: &str = r#"[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'
$pipe = $null
for ($i = 0; $i -lt 3; $i++) {
  try {
    $pipe = New-Object System.IO.Pipes.NamedPipeClientStream('.', '__PIPE__', [System.IO.Pipes.PipeDirection]::InOut)
    $pipe.Connect(5000)
    break
  } catch { Start-Sleep -Milliseconds 300 }
}
if ($null -eq $pipe -or -not $pipe.IsConnected) { exit 2 }
$utf8 = New-Object System.Text.UTF8Encoding($false)
$reader = New-Object System.IO.StreamReader($pipe, $utf8)
$writer = New-Object System.IO.StreamWriter($pipe, $utf8)
$writer.AutoFlush = $true
$namePattern = '^[A-Za-z0-9 _-]{1,64}$'
try {
  while ($true) {
    $line = $reader.ReadLine()
    if ($null -eq $line) { break }
    try {
      $parts = $line.Split('|')
      switch ($parts[0]) {
        'PING' { $writer.WriteLine('PONG') }
        'QUIT' { $writer.WriteLine('BYE'); exit 0 }
        'APPLY' {
          $rule = [string]$parts[1]
          $portText = [string]$parts[2]
          $old = ''
          if ($parts.Length -gt 3) { $old = [string]$parts[3] }
          if ($rule -notmatch $namePattern) { throw 'invalid rule name' }
          if ($old -and ($old -notmatch $namePattern)) { throw 'invalid old rule name' }
          if ($portText -notmatch '^\d{1,5}$') { throw 'invalid port' }
          $port = [int]$portText
          if ($port -lt 1 -or $port -gt 65535) { throw 'invalid port' }
          if ($old -and $old -ne $rule) { Remove-NetFirewallRule -DisplayName $old -ErrorAction SilentlyContinue }
          Remove-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue
          New-NetFirewallRule -DisplayName $rule -Direction Inbound -Protocol TCP -LocalPort $port -Action Allow -Profile Private -Group 'LlamaValet' -Description 'LlamaValet OpenAI-compatible routing proxy' | Out-Null
          $writer.WriteLine('OK')
        }
        'REMOVE' {
          $rule = [string]$parts[1]
          if ($rule -notmatch $namePattern) { throw 'invalid rule name' }
          Remove-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue
          $writer.WriteLine('OK')
        }
        default { $writer.WriteLine('ERR:unknown command') }
      }
    } catch {
      $writer.WriteLine('ERR:' + $_.Exception.Message)
    }
  }
} catch { }
$pipe.Close()
exit 0"#;

/// Build the elevated worker script for `pipe_name` (short pipe name without `\\.\pipe\`).
pub fn worker_script(pipe_name: &str) -> String {
    WORKER_SCRIPT_TEMPLATE.replace("__PIPE__", &ps_quote(pipe_name))
}

/// Non-elevated launcher: triggers the single UAC prompt and starts the hidden worker.
/// Prints `SPAWNED` once UAC was approved, or `ERR:...` when the user cancels / elevation fails.
fn launcher_script(worker_encoded: &str) -> String {
    format!(
        "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n\
$ErrorActionPreference = 'Stop'\n\
try {{\n\
  Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-WindowStyle','Hidden','-EncodedCommand','{worker_encoded}') -Verb RunAs | Out-Null\n\
  Write-Output 'SPAWNED'\n\
  exit 0\n\
}} catch {{\n\
  Write-Output ('ERR:' + $_.Exception.Message)\n\
  exit 1\n\
}}"
    )
}

fn nonempty(value: Option<&str>) -> Option<String> {
    value
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && s != "$null")
}

pub fn parse_rule_output(text: &str) -> FirewallRuleInfo {
    let line = text
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("");
    let mut parts = line.split('|');
    if parts.next() != Some("RULE") {
        return FirewallRuleInfo::default();
    }
    let enabled = parts
        .next()
        .map(|v| v.eq_ignore_ascii_case("true"))
        .unwrap_or(false);
    FirewallRuleInfo {
        exists: true,
        enabled,
        action: nonempty(parts.next()),
        local_port: nonempty(parts.next()),
        profile: nonempty(parts.next()),
        protocol: nonempty(parts.next()),
    }
}

// ---------------------------------------------------------------------------
// Pipe protocol (pure helpers)
// ---------------------------------------------------------------------------

/// Build the `APPLY` command sent to the elevated worker (validated on both sides).
pub fn apply_command(
    rule_name: &str,
    port: u16,
    old_rule_name: Option<&str>,
) -> Result<String, String> {
    if !crate::config::is_valid_firewall_rule_name(rule_name) {
        return Err("防火墙规则名无效（仅允许字母 / 数字 / 空格 / 连字符 / 下划线，最多 64 字符）".into());
    }
    if port == 0 {
        return Err("代理端口无效，无法创建防火墙规则".into());
    }
    let old = old_rule_name.unwrap_or("");
    if !old.is_empty() && !crate::config::is_valid_firewall_rule_name(old) {
        return Err("旧防火墙规则名无效，无法同步防火墙规则".into());
    }
    Ok(format!("APPLY|{rule_name}|{port}|{old}"))
}

/// Build the `REMOVE` command sent to the elevated worker.
pub fn remove_command(rule_name: &str) -> Result<String, String> {
    if !crate::config::is_valid_firewall_rule_name(rule_name) {
        return Err("防火墙规则名无效（仅允许字母 / 数字 / 空格 / 连字符 / 下划线，最多 64 字符）".into());
    }
    Ok(format!("REMOVE|{rule_name}"))
}

/// Parse one protocol line returned by the worker.
pub fn parse_response(line: &str) -> Result<(), String> {
    let text = line.trim().trim_start_matches('\u{feff}');
    if matches!(text, "OK" | "PONG" | "BYE") {
        return Ok(());
    }
    if text.is_empty() {
        return Err("防火墙提权助手返回空响应".into());
    }
    if text.starts_with("ERR:") {
        return Err(map_elevate_error(text));
    }
    Err(format!("防火墙提权助手返回异常响应：{text}"))
}

fn map_elevate_error(output: &str) -> String {
    let raw = output.trim();
    let lower = raw.to_ascii_lowercase();
    if lower.contains("canceled")
        || lower.contains("cancelled")
        || raw.contains("取消")
        || raw.contains("已拒绝")
    {
        return "已取消管理员授权（UAC），防火墙规则未更改".into();
    }
    let detail = raw.strip_prefix("ERR:").unwrap_or(raw).trim();
    if let Some(code) = detail.strip_prefix("exit=") {
        return format!("提权脚本执行失败（退出码 {code}），防火墙规则未更改");
    }
    if detail.is_empty() {
        "防火墙操作失败，防火墙规则未更改".into()
    } else {
        format!("防火墙操作失败，防火墙规则未更改：{detail}")
    }
}

// ---------------------------------------------------------------------------
// Process execution (non-elevated query)
// ---------------------------------------------------------------------------

async fn run_powershell(script: &str, timeout: Duration) -> Result<(bool, String), String> {
    #[cfg(windows)]
    {
        use std::process::Stdio;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        let mut cmd = tokio::process::Command::new("powershell.exe");
        cmd.args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-EncodedCommand",
            &encode_ps_command(script),
        ]);
        cmd.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd.kill_on_drop(true);
        let child = cmd
            .spawn()
            .map_err(|err| format!("无法启动 PowerShell：{err}"))?;
        let output = tokio::time::timeout(timeout, child.wait_with_output())
            .await
            .map_err(|_| "等待管理员授权或防火墙操作超时，已取消".to_string())?
            .map_err(|err| format!("读取 PowerShell 输出失败：{err}"))?;
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        Ok((
            output.status.success(),
            if stdout.is_empty() { stderr } else { stdout },
        ))
    }
    #[cfg(not(windows))]
    {
        let _ = (script, timeout);
        Err("当前系统不支持 Windows 防火墙规则".into())
    }
}

// ---------------------------------------------------------------------------
// Session-scoped elevated helper (one UAC prompt per app run)
// ---------------------------------------------------------------------------

#[derive(Debug)]
enum SessionError {
    /// The elevated worker rejected the command or the firewall cmdlet failed.
    Remote(String),
    /// Pipe / process failure; the session is no longer usable.
    Transport(String),
}

#[cfg(windows)]
use std::process::Stdio;
#[cfg(windows)]
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
#[cfg(windows)]
use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};
#[cfg(windows)]
use tokio::process::Child;

/// An established connection to the hidden elevated PowerShell worker of this app run.
#[cfg(windows)]
pub struct ElevatedSession {
    reader: BufReader<NamedPipeServer>,
}

#[cfg(not(windows))]
pub struct ElevatedSession {
    _unsupported: (),
}

#[cfg(windows)]
impl ElevatedSession {
    async fn request_with_timeout(
        &mut self,
        command: &str,
        timeout: Duration,
    ) -> Result<(), SessionError> {
        let exchange = async {
            {
                let stream = self.reader.get_mut();
                stream
                    .write_all(command.as_bytes())
                    .await
                    .map_err(|err| SessionError::Transport(err.to_string()))?;
                stream
                    .write_all(b"\n")
                    .await
                    .map_err(|err| SessionError::Transport(err.to_string()))?;
                stream
                    .flush()
                    .await
                    .map_err(|err| SessionError::Transport(err.to_string()))?;
            }
            let mut line = String::new();
            match self.reader.read_line(&mut line).await {
                Ok(0) => Err(SessionError::Transport("提权助手已退出".into())),
                Ok(_) => parse_response(&line).map_err(SessionError::Remote),
                Err(err) => Err(SessionError::Transport(err.to_string())),
            }
        };
        match tokio::time::timeout(timeout, exchange).await {
            Ok(result) => result,
            Err(_) => Err(SessionError::Transport("等待防火墙助手响应超时".into())),
        }
    }

    async fn request(&mut self, command: &str) -> Result<(), SessionError> {
        self.request_with_timeout(command, REQUEST_TIMEOUT).await
    }
}

#[cfg(windows)]
fn spawn_launcher(worker_encoded: &str) -> Result<Child, String> {
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let mut cmd = tokio::process::Command::new("powershell.exe");
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        &encode_ps_command(&launcher_script(worker_encoded)),
    ]);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd.kill_on_drop(true);
    cmd.spawn()
        .map_err(|err| format!("无法启动 PowerShell：{err}"))
}

/// Start the elevated helper: create a private named pipe, trigger one UAC prompt and wait for
/// the worker to connect back and answer a `PING` handshake.
#[cfg(windows)]
async fn open_session() -> Result<ElevatedSession, String> {
    let pipe_short = format!(
        "llamavalet-elev-{}-{}",
        std::process::id(),
        uuid::Uuid::new_v4().simple()
    );
    let pipe_path = format!(r"\\.\pipe\{pipe_short}");
    // `first_pipe_instance(true)` prevents another process from squatting on the pipe name.
    let server = ServerOptions::new()
        .first_pipe_instance(true)
        .create(&pipe_path)
        .map_err(|err| format!("无法创建提权通信管道：{err}"))?;

    let worker_encoded = encode_ps_command(&worker_script(&pipe_short));
    let launcher = spawn_launcher(&worker_encoded)?;
    log::info!("请求管理员授权（UAC）以启动本次运行的防火墙提权助手");

    let connect = async {
        tokio::select! {
            result = server.connect() => {
                result.map_err(|err| format!("连接提权助手失败：{err}"))
            }
            output = launcher.wait_with_output() => {
                let output = output.map_err(|err| format!("启动提权流程失败：{err}"))?;
                let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
                let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
                let text = if stdout.is_empty() { stderr } else { stdout };
                if text.lines().any(|line| line.trim() == "SPAWNED") {
                    // UAC approved; wait for the elevated worker to connect back.
                    server
                        .connect()
                        .await
                        .map_err(|err| format!("连接提权助手失败：{err}"))
                } else {
                    log::warn!("提权启动失败: {text}");
                    Err(map_elevate_error(&text))
                }
            }
        }
    };

    match tokio::time::timeout(ELEVATE_TIMEOUT, connect).await {
        Ok(Ok(())) => {}
        Ok(Err(message)) => return Err(message),
        Err(_) => return Err("等待管理员授权或防火墙操作超时，已取消".to_string()),
    }

    let mut session = ElevatedSession {
        reader: BufReader::new(server),
    };
    match session
        .request_with_timeout("PING", Duration::from_secs(10))
        .await
    {
        Ok(()) => Ok(session),
        Err(SessionError::Remote(message)) | Err(SessionError::Transport(message)) => {
            Err(format!("防火墙提权助手握手失败：{message}"))
        }
    }
}

/// Run one firewall command through the session helper. The first call in an app run opens the
/// session (one UAC prompt); later calls reuse it. If the helper died, the stale session is
/// dropped and re-established once.
async fn exec_session(state: &AppState, command: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        let mut guard = state.elevated().lock().await;
        for attempt in 0..2 {
            if guard.is_none() {
                let session = open_session().await?;
                *guard = Some(session);
                state.set_elevated_ready(true);
            }
            let outcome = match guard.as_mut() {
                Some(session) => session.request(command).await,
                None => Err(SessionError::Transport("提权助手会话不存在".into())),
            };
            match outcome {
                Ok(()) => return Ok(()),
                Err(SessionError::Remote(message)) => return Err(message),
                Err(SessionError::Transport(message)) => {
                    log::warn!("防火墙提权助手连接中断（{message}），丢弃会话");
                    *guard = None;
                    state.set_elevated_ready(false);
                    if attempt == 1 {
                        return Err(format!("防火墙提权助手连接中断：{message}"));
                    }
                }
            }
        }
        Err("防火墙提权助手执行失败".into())
    }
    #[cfg(not(windows))]
    {
        let _ = (state, command);
        Err("当前系统不支持 Windows 防火墙规则".into())
    }
}

/// Create/replace the inbound rule through the session helper (UAC only once per app run).
pub async fn apply_rule(
    state: &AppState,
    rule_name: &str,
    port: u16,
    old_rule_name: Option<&str>,
) -> Result<(), String> {
    let command = apply_command(rule_name, port, old_rule_name)?;
    exec_session(state, &command).await
}

/// Remove the inbound rule through the session helper (UAC only once per app run).
pub async fn remove_rule(state: &AppState, rule_name: &str) -> Result<(), String> {
    let command = remove_command(rule_name)?;
    exec_session(state, &command).await
}

/// Best-effort cleanup on app exit: dropping the connection makes the elevated worker exit on
/// pipe EOF, so no elevated process outlives the app session.
pub fn shutdown(state: &AppState) {
    if let Ok(mut guard) = state.elevated().try_lock() {
        if guard.take().is_some() {
            log::info!("关闭本次运行的防火墙提权助手会话");
        }
        state.set_elevated_ready(false);
    }
}

// ---------------------------------------------------------------------------
// Cached status + high-level toggle
// ---------------------------------------------------------------------------

/// Query the firewall rule (non-elevated, ~0.3-1s).
pub async fn query_rule(rule_name: &str) -> FirewallRuleInfo {
    match run_powershell(&query_script(rule_name), QUERY_TIMEOUT).await {
        Ok((true, output)) => parse_rule_output(&output),
        Ok((false, output)) => {
            log::warn!("查询防火墙规则失败: {output}");
            FirewallRuleInfo::default()
        }
        Err(err) => {
            log::warn!("查询防火墙规则失败: {err}");
            FirewallRuleInfo::default()
        }
    }
}

pub async fn cached_rule(state: &AppState, force: bool) -> FirewallRuleInfo {
    if !force {
        let cached = state.lan_cache().clone();
        if let Some(entry) = cached {
            if entry.checked_at.elapsed() < CACHE_TTL {
                return entry.info;
            }
        }
    }
    let name = state.config().firewall_rule_name.clone();
    let info = query_rule(&name).await;
    *state.lan_cache() = Some(CachedLanRule {
        checked_at: Instant::now(),
        info: info.clone(),
    });
    info
}

pub fn status_from(config: &Config, rule: FirewallRuleInfo) -> LanAccessStatus {
    let port = config.proxy_port;
    let lan_ip = crate::proxy::lan_ip();
    let port_matches = rule.matches_port(port);
    let rule_ok = rule.is_ok_for(port);
    let (lan_base_url, lan_agent_config_url) = if config.lan_access_enabled {
        match &lan_ip {
            Some(ip) => (
                Some(format!("http://{ip}:{port}/v1")),
                Some(format!("http://{ip}:{port}/api/agent/config")),
            ),
            None => (None, None),
        }
    } else {
        (None, None)
    };
    LanAccessStatus {
        enabled: config.lan_access_enabled,
        lan_ip,
        lan_base_url,
        lan_agent_config_url,
        firewall_rule_name: config.firewall_rule_name.clone(),
        firewall_rule: rule,
        port_matches,
        rule_ok,
        elevated_session_active: false,
    }
}

pub async fn status(state: &AppState) -> LanAccessStatus {
    let config = state.config().clone();
    let rule = cached_rule(state, false).await;
    let mut snapshot = status_from(&config, rule);
    snapshot.elevated_session_active = state.elevated_ready();
    snapshot
}

/// Enable / disable LAN access: manages the firewall rule (UAC at most once per app run) and
/// persists `lan_access_enabled`. Config is only changed after the firewall operation succeeds.
pub async fn set_lan_access(state: &AppState, enabled: bool) -> Result<Config, String> {
    let current = state.config().clone();
    let rule_name = current.firewall_rule_name.clone();
    let port = current.proxy_port;
    let rule = cached_rule(state, true).await;

    if enabled {
        if !rule.is_ok_for(port) {
            log::info!("创建局域网防火墙规则: {rule_name} TCP {port}");
            apply_rule(state, &rule_name, port, None).await?;
        }
    } else if rule.exists {
        log::info!("移除局域网防火墙规则: {rule_name}");
        remove_rule(state, &rule_name).await?;
    }

    let mut next = current;
    next.lan_access_enabled = enabled;
    state.persist_config(&next)?;
    *state.write_config() = next.clone();
    *state.lan_cache() = None;
    // Loopback-only listener by default; bind 0.0.0.0 only while LAN access is enabled.
    crate::proxy::rebind(state);
    Ok(next)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_matches_reference_vectors() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn utf16_command_encoding_roundtrip() {
        // "A" UTF-16LE is 41 00 → base64 "QQA="
        assert_eq!(encode_ps_command("A"), "QQA=");
        for ch in encode_ps_command("echo 你好 'x'").chars() {
            assert!(ch.is_ascii_alphanumeric() || matches!(ch, '+' | '/' | '='));
        }
    }

    #[test]
    fn parses_query_outputs() {
        let none = parse_rule_output("NONE\n");
        assert!(!none.exists);

        let ok = parse_rule_output("RULE|True|Allow|18080|Private|TCP");
        assert!(ok.exists && ok.enabled);
        assert_eq!(ok.action.as_deref(), Some("Allow"));
        assert_eq!(ok.local_port.as_deref(), Some("18080"));
        assert_eq!(ok.profile.as_deref(), Some("Private"));
        assert_eq!(ok.protocol.as_deref(), Some("TCP"));
        assert!(ok.matches_port(18080));
        assert!(!ok.matches_port(18081));
        assert!(ok.is_ok_for(18080));

        // Public-only rule or wrong port must not count as OK.
        let wrong = parse_rule_output("RULE|True|Allow|18080|Public|TCP");
        assert!(!wrong.is_ok_for(18080));
        assert!(!parse_rule_output("RULE|True|Allow|9000|Private|TCP").is_ok_for(18080));
        assert!(!parse_rule_output("RULE|False|Allow|18080|Private|TCP").is_ok_for(18080));
        assert!(!parse_rule_output("RULE|True|Block|18080|Private|TCP").is_ok_for(18080));
        assert!(parse_rule_output("RULE|True|Allow|18080|Private|TCP").matches_port(18080));
        assert!(parse_rule_output("RULE|True|Allow|18080, 19000|Private|TCP").matches_port(19000));
        // Missing / null filter values degrade cleanly.
        let sparse = parse_rule_output("RULE|True|Allow||Private|TCP");
        assert!(sparse.exists);
        assert!(!sparse.matches_port(18080));
    }

    #[test]
    fn query_script_quotes_rule_name() {
        let query = query_script("A'B");
        assert!(query.contains("Get-NetFirewallRule -DisplayName 'A''B'"));
        assert!(query.contains("Get-NetFirewallPortFilter"));
    }

    #[test]
    fn worker_script_connects_pipe_and_handles_commands() {
        let worker = worker_script("llamavalet-elev-1-abc");
        assert!(worker.contains("NamedPipeClientStream('.', 'llamavalet-elev-1-abc'"));
        assert!(worker.contains("$namePattern = '^[A-Za-z0-9 _-]{1,64}$'"));
        assert!(worker.contains("New-NetFirewallRule -DisplayName $rule"));
        assert!(worker.contains("-Direction Inbound -Protocol TCP -LocalPort $port -Action Allow -Profile Private"));
        assert!(worker.contains("Remove-NetFirewallRule -DisplayName $rule"));
        assert!(worker.contains("'PING'"));
        assert!(worker.contains("'APPLY'"));
        assert!(worker.contains("'REMOVE'"));
        assert!(worker.contains("'QUIT'"));
        // Script must have valid PowerShell braces (odd count would mean a template escape bug).
        assert_eq!(worker.matches('{').count(), worker.matches('}').count());

        let quoted = worker_script("A'B");
        assert!(quoted.contains("'A''B'"));
    }

    #[test]
    fn launcher_script_triggers_single_runas_without_hidden_conflict() {
        let outer = launcher_script("QUJD");
        // `-Verb RunAs` must not be combined with `-WindowStyle` on Start-Process (Windows rejects it);
        // the hidden window flag belongs to the elevated powershell args.
        assert!(outer.contains("-Verb RunAs"));
        assert!(outer.contains("'-WindowStyle','Hidden'"));
        assert!(outer.contains("'-EncodedCommand','QUJD'"));
        assert!(!outer.contains("-WindowStyle Hidden"));
        assert!(outer.contains("Write-Output 'SPAWNED'"));
        assert!(outer.contains("Write-Output ('ERR:'"));
    }

    #[test]
    fn protocol_commands_validate_inputs() {
        assert_eq!(
            apply_command("LlamaValet-Proxy", 18080, None).unwrap(),
            "APPLY|LlamaValet-Proxy|18080|"
        );
        assert_eq!(
            apply_command("New Rule", 18081, Some("Old Rule")).unwrap(),
            "APPLY|New Rule|18081|Old Rule"
        );
        assert_eq!(remove_command("LlamaValet-Proxy").unwrap(), "REMOVE|LlamaValet-Proxy");

        assert!(apply_command("", 18080, None).is_err());
        assert!(apply_command("Bad'Name", 18080, None).is_err());
        assert!(apply_command("A|B", 18080, None).is_err());
        assert!(apply_command(&"x".repeat(65), 18080, None).is_err());
        assert!(apply_command("Ok", 0, None).is_err());
        assert!(apply_command("Ok", 18080, Some("Bad'Old")).is_err());
        assert!(remove_command("Bad;Name").is_err());
    }

    #[test]
    fn parses_worker_responses() {
        assert!(parse_response("OK\r\n").is_ok());
        assert!(parse_response("PONG").is_ok());
        assert!(parse_response("BYE").is_ok());
        assert!(parse_response("\u{feff}OK").is_ok());
        let err = parse_response("ERR:invalid port\n").unwrap_err();
        assert!(err.contains("invalid port"));
        assert!(err.contains("防火墙规则未更改"));
        assert!(parse_response("weird").unwrap_err().contains("异常响应"));
        assert!(parse_response("   ").unwrap_err().contains("空响应"));
    }

    #[test]
    fn maps_elevation_errors() {
        assert!(map_elevate_error("ERR:The operation was canceled by the user.").contains("已取消管理员授权"));
        assert!(map_elevate_error("ERR:操作已被用户取消。").contains("已取消管理员授权"));
        assert!(map_elevate_error("ERR:exit=1").contains("退出码 1"));
        assert!(map_elevate_error("").contains("防火墙规则未更改"));
    }

    #[test]
    fn status_reports_elevated_session_flag() {
        let cfg = Config::default();
        let status = status_from(&cfg, FirewallRuleInfo::default());
        assert!(!status.elevated_session_active);
        assert!(!status.rule_ok);
    }
}

//! SSH 会话管理（russh）
//!
//! 数据流：
//!   远程主机 ←→ russh channel ←→ Tauri event `ssh://{session_id}/data|exit` ←→ 前端 ghostty-web

use std::collections::HashMap;
use std::io::ErrorKind;
use std::net::{IpAddr, SocketAddr};
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use russh::keys::{load_secret_key, HashAlg, PrivateKeyWithHashAlg};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::AsyncReadExt;
use tokio::sync::Mutex;

pub(crate) const SSH_CONNECT_TIMEOUT: Duration = Duration::from_secs(12);
pub(crate) const SSH_AUTH_TIMEOUT: Duration = Duration::from_secs(12);

/// 服务器连接参数（与前端 ServerEntry 对应）
#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectParams {
    pub host: String,
    pub port: u16,
    pub username: String,
    /// 认证方式：password / publicKey
    pub auth_method: String,
    /// password 模式为密码；publicKey 模式为私钥路径
    pub secret: Option<String>,
    /// 私钥 passphrase（可选）
    pub passphrase: Option<String>,
    /// 关联的服务器条目 id：secret/passphrase 为空时自动从 keyring 取
    pub server_id: Option<String>,
    pub cols: u32,
    pub rows: u32,
    #[serde(default)]
    pub tmux: Option<crate::tmux::Target>,
    #[serde(default)]
    pub tmux_workdir: Option<String>,
}

pub(crate) type ClientHandle = russh::client::Handle<SshHandler>;
type WriteHalf = russh::ChannelWriteHalf<russh::client::Msg>;

/// 供 sftp/forward/monitor 等模块共享的连接句柄
pub type SharedHandle = Arc<ClientHandle>;

/// 会话的连接元数据（remote 转发重建辅助连接时用）
#[derive(Debug, Clone)]
pub struct SessionMeta {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth_method: String,
    /// publicKey 模式的私钥路径（密码在 keyring，不落这里）
    pub key_path: Option<String>,
    pub server_id: Option<String>,
}

pub struct Session {
    write_half: WriteHalf,
    handle: SharedHandle,
    meta: SessionMeta,
    startup: Option<String>,
    tmux: Option<crate::tmux::Target>,
    tmux_workdir: Option<String>,
}

/// Only routing metadata; never expose credentials or private key paths.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveConnection {
    session_id: String,
    server_id: Option<String>,
    host: String,
    port: u16,
    username: String,
    tmux: Option<crate::tmux::Target>,
    tmux_workdir: Option<String>,
}

#[tauri::command]
pub async fn ssh_live_connections(state: State<'_, SshState>) -> Result<Vec<LiveConnection>, String> {
    Ok(state.sessions.lock().await.iter().filter(|(_, s)| !s.handle.is_closed())
        .map(|(id, s)| LiveConnection {
            session_id: id.clone(), server_id: s.meta.server_id.clone(),
            host: s.meta.host.clone(), port: s.meta.port, username: s.meta.username.clone(),
            tmux: s.tmux.clone(), tmux_workdir: s.tmux_workdir.clone(),
        }).collect())
}

#[derive(Default)]
pub struct SshState {
    sessions: Arc<Mutex<HashMap<String, Session>>>,
}

impl SshState {
    /// 取会话的共享连接句柄（russh Handle 的 channel 打开/转发等方法是 &self）
    pub async fn get_handle(&self, session_id: &str) -> Option<SharedHandle> {
        self.sessions
            .lock()
            .await
            .get(session_id)
            .map(|s| s.handle.clone())
    }

    /// 取会话的连接元数据
    pub async fn get_meta(&self, session_id: &str) -> Option<SessionMeta> {
        self.sessions
            .lock()
            .await
            .get(session_id)
            .map(|s| s.meta.clone())
    }

    /// 当前存活会话数
    #[allow(dead_code)] // 后续会话管理 UI 用
    pub async fn session_count(&self) -> usize {
        self.sessions.lock().await.len()
    }
}

#[derive(Debug, thiserror::Error)]
pub enum SshError {
    #[error("会话不存在: {0}（可能已断开）")]
    NotFound(String),
    #[error("{0}")]
    Other(String),
}

impl serde::Serialize for SshError {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

impl From<russh::Error> for SshError {
    fn from(e: russh::Error) -> Self {
        SshError::Other(e.to_string())
    }
}

impl From<russh::keys::Error> for SshError {
    fn from(e: russh::keys::Error) -> Self {
        SshError::Other(format!("私钥加载失败: {e}"))
    }
}

/// 主机密钥校验：MVP 阶段全部接受（个人自用场景）
// TODO(M2): known_hosts 持久化校验 + 首次连接指纹确认弹窗
pub(crate) struct SshHandler;

impl russh::client::Handler for SshHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        _key: &russh::keys::PublicKey,
    ) -> Result<bool, Self::Error> {
        Ok(true)
    }
}

/// 增量 UTF-8 解码：避免跨 chunk 的多字节字符被 from_utf8_lossy 切碎
#[derive(Default)]
struct Utf8Decoder {
    pending: Vec<u8>,
}

impl Utf8Decoder {
    fn push(&mut self, bytes: &[u8]) -> String {
        self.pending.extend_from_slice(bytes);
        match std::str::from_utf8(&self.pending) {
            Ok(s) => {
                let out = s.to_owned();
                self.pending.clear();
                out
            }
            Err(e) => {
                let valid = e.valid_up_to();
                let out = String::from_utf8_lossy(&self.pending[..valid]).into_owned();
                let rest = &self.pending[valid..];
                match e.error_len() {
                    // 不完整的多字节尾部：留到下一次
                    None => self.pending = rest.to_vec(),
                    // 非法字节：跳过并继续（lossy 已输出替换符）
                    Some(len) => self.pending = rest[len..].to_vec(),
                }
                out
            }
        }
    }

    fn finish(&mut self) -> String {
        String::from_utf8_lossy(&std::mem::take(&mut self.pending)).into_owned()
    }
}

trait TerminalOutputSource {
    fn next_message(&mut self) -> impl std::future::Future<Output = Option<russh::ChannelMsg>> + Send;
}

impl TerminalOutputSource for russh::ChannelReadHalf {
    async fn next_message(&mut self) -> Option<russh::ChannelMsg> {
        self.wait().await
    }
}

#[derive(Debug, PartialEq)]
enum TerminalOutputEvent {
    Data(String),
    Exit(i64),
}

// A broken peer may leave an EOF channel open while its SSH keepalives still
// succeed. Bound the idle wait only after an exit signal or EOF, never while an
// ordinary terminal is quiet. Incoming tail data gets a fresh drain interval.
const TERMINAL_DRAIN_IDLE_TIMEOUT: Duration = Duration::from_secs(5);

async fn read_terminal_output(
    source: &mut impl TerminalOutputSource,
    mut emit: impl FnMut(TerminalOutputEvent),
    drain_idle_timeout: Duration,
) {
    let mut decoder = Utf8Decoder::default();
    let mut exit_code = -1;
    let mut draining = false;
    loop {
        let message = if draining {
            match tokio::time::timeout(drain_idle_timeout, source.next_message()).await {
                Ok(message) => message,
                Err(_) => {
                    tracing::warn!("SSH terminal did not close after EOF/exit; finishing drained output");
                    break;
                }
            }
        } else {
            source.next_message().await
        };
        match message {
            Some(russh::ChannelMsg::Data { data })
            | Some(russh::ChannelMsg::ExtendedData { data, .. }) => {
                let text = decoder.push(&data);
                if !text.is_empty() {
                    emit(TerminalOutputEvent::Data(text));
                }
            }
            Some(russh::ChannelMsg::ExitStatus { exit_status }) => {
                // ExitStatus can precede the final Data, including OSC 7501
                // done/error. Publishing exit here would detach the frontend.
                exit_code = exit_status as i64;
                draining = true;
            }
            Some(russh::ChannelMsg::Eof | russh::ChannelMsg::ExitSignal { .. }) => {
                // EOF ends data, not channel requests: exit-status may follow.
                draining = true;
            }
            // russh 0.54 removes the channel sender on CHANNEL_CLOSE, so wait()
            // normally yields None after queued messages have been consumed.
            Some(russh::ChannelMsg::Close) | None => break,
            _ => {}
        }
    }
    let tail = decoder.finish();
    if !tail.is_empty() {
        emit(TerminalOutputEvent::Data(tail));
    }
    emit(TerminalOutputEvent::Exit(exit_code));
}

pub(crate) fn classify_io_error(io_err: &std::io::Error) -> String {
    if io_err.kind() == ErrorKind::PermissionDenied || matches!(io_err.raw_os_error(), Some(1 | 13)) {
        return format!(
            "网络被本机系统拦截（权限拒绝）：请检查系统设置中 dssh 的 WLAN / 移动数据联网权限 ({io_err})"
        );
    }
    if io_err.kind() == ErrorKind::ConnectionRefused {
        return format!("目标拒绝连接：主机可达但端口未监听 SSH ({io_err})");
    }
    if io_err.kind() == ErrorKind::TimedOut {
        return format!("网络连接超时：目标不可达或被防火墙/代理丢包 ({io_err})");
    }
    if matches!(io_err.raw_os_error(), Some(101 | 113)) {
        return format!("网络或主机不可达：请检查当前网络或隧道/VPN 路由 ({io_err})");
    }
    let msg = io_err.to_string();
    if msg.contains("failed to lookup address")
        || msg.contains("Name or service not known")
        || msg.contains("Temporary failure in name resolution")
        || msg.contains("No address associated")
        || msg.contains("nodename nor servname")
    {
        return format!("域名解析失败：无法解析主机地址 ({io_err})");
    }
    format!("网络连接失败: {io_err}")
}

pub(crate) fn classify_connect_error(err: &russh::Error) -> String {
    match err {
        russh::Error::IO(io_err) => classify_io_error(io_err),
        other => format!(
            "SSH 握手失败（TCP 已通但协议协商中断，可能非 SSH 端口或被代理拦截）: {other}"
        ),
    }
}

pub(crate) async fn connect_client_with_timeout<H>(
    config: Arc<russh::client::Config>,
    host: &str,
    port: u16,
    handler: H,
    timeout: Duration,
) -> Result<russh::client::Handle<H>, SshError>
where
    H: russh::client::Handler<Error = russh::Error> + Send + 'static,
{
    match tokio::time::timeout(timeout, russh::client::connect(config, (host, port), handler)).await {
        Ok(Ok(handle)) => Ok(handle),
        Ok(Err(err)) => Err(SshError::Other(classify_connect_error(&err))),
        Err(_) => Err(SshError::Other(format!(
            "连接超时（{}s 未完成 TCP/SSH 握手）：请检查地址端口、系统联网权限或代理/VPN 是否拦截了 SSH 端口",
            timeout.as_secs()
        ))),
    }
}

fn format_auth_methods(methods: &russh::MethodSet) -> String {
    let items: Vec<&str> = methods.iter().map(<&str>::from).collect();
    if items.is_empty() {
        "无（服务端未返回可用方式）".to_string()
    } else {
        items.join(", ")
    }
}

fn resolve_secret_from_store(
    explicit: &Option<String>,
    server_id: Option<&str>,
    kind: &str,
) -> Option<String> {
    match explicit {
        Some(s) if !s.is_empty() => Some(s.clone()),
        _ => server_id.and_then(|id| crate::servers::get_secret(id, kind)),
    }
}

fn expand_key_path_with_home(raw: &str, home: Option<&std::ffi::OsStr>) -> std::path::PathBuf {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed
        .strip_prefix("~/")
        .or_else(|| trimmed.strip_prefix("~\\"))
    {
        if let Some(home) = home.filter(|v| !v.is_empty()) {
            return std::path::PathBuf::from(home).join(rest);
        }
    }
    std::path::PathBuf::from(trimmed)
}

pub(crate) fn expand_key_path(raw: &str) -> std::path::PathBuf {
    let home = std::env::var_os("HOME")
        .filter(|v| !v.is_empty())
        .or_else(|| std::env::var_os("USERPROFILE").filter(|v| !v.is_empty()));
    expand_key_path_with_home(raw, home.as_deref())
}

fn describe_key_source(path: &str) -> String {
    let normalized = path.replace('\\', "/");
    if normalized.contains("/imported-keys/") || normalized.starts_with("imported-keys/") {
        "应用导入私钥".to_string()
    } else if normalized.contains("/sync-keys/") || normalized.starts_with("sync-keys/") {
        "同步私钥".to_string()
    } else if let Some(name) = Path::new(path).file_name().and_then(|n| n.to_str()) {
        format!("私钥文件 {name}")
    } else {
        "本地私钥".to_string()
    }
}

fn format_local_addr(addr: SocketAddr) -> String {
    if let IpAddr::V4(v4) = addr.ip() {
        let octets = v4.octets();
        if octets[0] == 198 && (octets[1] == 18 || octets[1] == 19) {
            return format!("{addr}（常见代理 TUN 虚拟网段）");
        }
    }
    addr.to_string()
}

/// 建立 SSH 会话，返回 session_id；输出通过事件推送
#[tauri::command]
pub async fn ssh_connect(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: State<'_, SshState>,
    params: ConnectParams,
) -> Result<String, SshError> {
    let target_summary = format!(
        "{}@{}:{} ({})",
        params.username, params.host, params.port, params.auth_method
    );
    tracing::info!("ssh_connect {target_summary}");

    let handle = match connect_handle(&params).await {
        Ok(handle) => handle,
        Err(err) => {
            let _ = crate::diagnostics::record(
                &app,
                "ssh_connect_failed",
                &format!("{target_summary} -> {err}"),
                "",
            );
            return Err(err);
        }
    };
    let owner = window.label().to_string();
    let id = match open_terminal(app.clone(), state.clone(), params, handle, owner.clone()).await {
        Ok(id) => id,
        Err(err) => {
            let _ = crate::diagnostics::record(
                &app,
                "ssh_connect_failed",
                &format!("{target_summary} -> {err}"),
                "",
            );
            return Err(err);
        }
    };
    #[cfg(not(target_os = "android"))]
    if let Err(error) = crate::tab_windows::register(&app, &owner, &id) {
        let _ = ssh_disconnect(app, state, id).await; return Err(SshError::Other(error));
    }
    Ok(id)
}

enum PreparedAuth {
    Password {
        password: String,
        empty_pw: bool,
    },
    PublicKey {
        key: Arc<russh::keys::PrivateKey>,
        fingerprint: String,
    },
}

fn prepare_connect_auth(
    auth_method: &str,
    secret: &Option<String>,
    passphrase: &Option<String>,
    server_id: Option<&str>,
) -> Result<PreparedAuth, SshError> {
    match auth_method {
        "password" => {
            let resolved_secret = resolve_secret_from_store(secret, server_id, "password");
            let empty_pw = resolved_secret.as_deref().unwrap_or("").is_empty();
            Ok(PreparedAuth::Password {
                password: resolved_secret.unwrap_or_default(),
                empty_pw,
            })
        }
        "publicKey" => {
            let key_path = secret
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .ok_or_else(|| {
                    SshError::Other("缺少私钥路径：请重新编辑连接或重新同步私钥".into())
                })?;
            let expanded_path = expand_key_path(key_path);
            if !expanded_path.exists() {
                return Err(SshError::Other(
                    "本机找不到私钥文件（升级或跨设备后文件不存在，请编辑连接重新导入或同步拉取）".into(),
                ));
            }
            let resolved_passphrase =
                resolve_secret_from_store(passphrase, server_id, "passphrase");
            let key = load_secret_key(&expanded_path, resolved_passphrase.as_deref())?;
            let fingerprint = key
                .public_key()
                .fingerprint(HashAlg::Sha256)
                .to_string();
            Ok(PreparedAuth::PublicKey {
                key: Arc::new(key),
                fingerprint,
            })
        }
        other => Err(SshError::Other(format!("不支持的认证方式: {other}"))),
    }
}

/// Authenticate without opening a PTY or starting/attaching a shell.
pub(crate) async fn connect_handle(params: &ConnectParams) -> Result<ClientHandle, SshError> {
    let prepared = prepare_connect_auth(
        &params.auth_method,
        &params.secret,
        &params.passphrase,
        params.server_id.as_deref(),
    )?;

    let config = Arc::new(russh::client::Config {
        // 不主动断连；每 15s 发 keepalive 防 NAT/防火墙断线
        inactivity_timeout: None,
        keepalive_interval: Some(Duration::from_secs(15)),
        nodelay: true,
        ..Default::default()
    });

    let mut handle = connect_client_with_timeout(
        config,
        params.host.as_str(),
        params.port,
        SshHandler,
        SSH_CONNECT_TIMEOUT,
    )
    .await?;

    match prepared {
        PreparedAuth::Password { password, empty_pw } => {
            match tokio::time::timeout(
                SSH_AUTH_TIMEOUT,
                handle.authenticate_password(params.username.clone(), password),
            )
            .await
            {
                Ok(Ok(russh::client::AuthResult::Success)) => {}
                Ok(Ok(russh::client::AuthResult::Failure {
                    remaining_methods, ..
                })) => {
                    let _ = handle
                        .disconnect(russh::Disconnect::ByApplication, "auth failed", "en")
                        .await;
                    let allowed = format_auth_methods(&remaining_methods);
                    let msg = if empty_pw {
                        format!("密码认证被服务器拒绝（本机未读取到已保存密码；服务器允许方式: {allowed}）")
                    } else {
                        format!("密码认证被服务器拒绝（用户名或密码不正确；服务器允许方式: {allowed}）")
                    };
                    return Err(SshError::Other(msg));
                }
                Ok(Err(e)) => {
                    let _ = handle
                        .disconnect(russh::Disconnect::ByApplication, "auth error", "en")
                        .await;
                    return Err(SshError::from(e));
                }
                Err(_) => {
                    let _ = handle
                        .disconnect(russh::Disconnect::ByApplication, "auth timeout", "en")
                        .await;
                    return Err(SshError::Other("SSH 密码认证超时".into()));
                }
            }
        }
        PreparedAuth::PublicKey { key, fingerprint } => {
            match tokio::time::timeout(
                SSH_AUTH_TIMEOUT,
                handle.authenticate_publickey(
                    params.username.clone(),
                    PrivateKeyWithHashAlg::new(key, None),
                ),
            )
            .await
            {
                Ok(Ok(russh::client::AuthResult::Success)) => {}
                Ok(Ok(russh::client::AuthResult::Failure {
                    remaining_methods, ..
                })) => {
                    let _ = handle
                        .disconnect(russh::Disconnect::ByApplication, "auth failed", "en")
                        .await;
                    return Err(SshError::Other(format!(
                        "私钥认证被服务器拒绝（本机公钥指纹: {fingerprint}；服务器允许方式: {}）",
                        format_auth_methods(&remaining_methods)
                    )));
                }
                Ok(Err(e)) => {
                    let _ = handle
                        .disconnect(russh::Disconnect::ByApplication, "auth error", "en")
                        .await;
                    return Err(SshError::from(e));
                }
                Err(_) => {
                    let _ = handle
                        .disconnect(russh::Disconnect::ByApplication, "auth timeout", "en")
                        .await;
                    return Err(SshError::Other("SSH 私钥认证超时".into()));
                }
            }
        }
    }

    Ok(handle)
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnoseParams {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth_method: String,
    pub secret: Option<String>,
    pub passphrase: Option<String>,
    pub server_id: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnoseStep {
    pub key: String,
    pub title: String,
    pub status: String,
    pub duration_ms: u64,
    pub detail: String,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnoseReport {
    pub target: String,
    pub auth_method: String,
    pub app_version: String,
    pub os: String,
    pub ok: bool,
    pub summary: String,
    pub steps: Vec<DiagnoseStep>,
}

struct DiagSshHandler {
    server_key: Arc<std::sync::Mutex<Option<String>>>,
}

impl russh::client::Handler for DiagSshHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        key: &russh::keys::PublicKey,
    ) -> Result<bool, Self::Error> {
        let fp = key.fingerprint(HashAlg::Sha256).to_string();
        let info = format!("{} {fp}", key.algorithm());
        *self.server_key.lock().unwrap_or_else(|e| e.into_inner()) = Some(info);
        Ok(true)
    }
}

fn summarize_report(steps: &[DiagnoseStep]) -> (bool, String) {
    let ok = steps.iter().all(|s| s.status != "error")
        && steps.last().is_some_and(|s| s.status == "ok");
    if ok {
        return (true, "连接各阶段检测通过，可正常建立 SSH 会话".to_string());
    }
    let failed: Vec<&DiagnoseStep> = steps.iter().filter(|s| s.status == "error").collect();
    if failed.len() > 1 {
        let titles: Vec<&str> = failed.iter().map(|s| s.title.as_str()).collect();
        return (
            false,
            format!("{} 项检测失败（{}）", failed.len(), titles.join("、")),
        );
    }
    if let Some(first) = failed.first() {
        return (false, format!("卡在「{}」：{}", first.title, first.detail));
    }
    (false, "诊断未完成".to_string())
}

pub(crate) async fn diagnose_connection(params: &DiagnoseParams) -> DiagnoseReport {
    let host = params.host.trim();
    let username = params.username.trim();
    let target = format!("{username}@{host}:{}", params.port);
    let app_version = env!("CARGO_PKG_VERSION").to_string();
    let os = format!("{}/{}", std::env::consts::OS, std::env::consts::ARCH);
    let mut steps = Vec::with_capacity(4);

    // Step 1: 本机凭据（即使失败也继续测 DNS 与 TCP，一次性暴露凭据和网络问题）
    let step1_start = Instant::now();
    let mut diag_auth: Option<PreparedAuth> = None;
    let step1 = match params.auth_method.as_str() {
        "publicKey" => {
            let key_path = params.secret.as_deref().filter(|s| !s.trim().is_empty());
            match key_path {
                None => DiagnoseStep {
                    key: "credentials".into(),
                    title: "本机凭据".into(),
                    status: "error".into(),
                    duration_ms: step1_start.elapsed().as_millis() as u64,
                    detail: "缺少私钥路径：请重新编辑连接或重新同步私钥".into(),
                },
                Some(path) => {
                    let source = describe_key_source(path);
                    let expanded_path = expand_key_path(path);
                    if !expanded_path.exists() {
                        DiagnoseStep {
                            key: "credentials".into(),
                            title: "本机凭据".into(),
                            status: "error".into(),
                            duration_ms: step1_start.elapsed().as_millis() as u64,
                            detail: format!(
                                "本机找不到私钥文件（{source}，升级或跨设备后文件不存在，请编辑连接重新导入或同步拉取）"
                            ),
                        }
                    } else {
                        let passphrase = resolve_secret_from_store(
                            &params.passphrase,
                            params.server_id.as_deref(),
                            "passphrase",
                        );
                        let used_passphrase = passphrase.as_deref().is_some_and(|s| !s.is_empty());
                        match load_secret_key(&expanded_path, passphrase.as_deref()) {
                            Ok(key) => {
                                let alg = key.algorithm().to_string();
                                let fp = key.public_key().fingerprint(HashAlg::Sha256).to_string();
                                diag_auth = Some(PreparedAuth::PublicKey {
                                    key: Arc::new(key),
                                    fingerprint: fp.clone(),
                                });
                                let pw_note = if used_passphrase {
                                    "已使用私钥口令"
                                } else {
                                    "未使用私钥口令"
                                };
                                DiagnoseStep {
                                    key: "credentials".into(),
                                    title: "本机凭据".into(),
                                    status: "ok".into(),
                                    duration_ms: step1_start.elapsed().as_millis() as u64,
                                    detail: format!(
                                        "{source}，算法 {alg}，公钥指纹 {fp}（{pw_note}）"
                                    ),
                                }
                            }
                            Err(err) => DiagnoseStep {
                                key: "credentials".into(),
                                title: "本机凭据".into(),
                                status: "error".into(),
                                duration_ms: step1_start.elapsed().as_millis() as u64,
                                detail: format!("{source} 解析失败：{err}"),
                            },
                        }
                    }
                }
            }
        }
        "password" => {
            let pw = resolve_secret_from_store(
                &params.secret,
                params.server_id.as_deref(),
                "password",
            );
            let empty_pw = pw.as_deref().unwrap_or("").is_empty();
            diag_auth = Some(PreparedAuth::Password {
                password: pw.unwrap_or_default(),
                empty_pw,
            });
            if empty_pw {
                DiagnoseStep {
                    key: "credentials".into(),
                    title: "本机凭据".into(),
                    status: "warn".into(),
                    duration_ms: step1_start.elapsed().as_millis() as u64,
                    detail: "本机未读取到已保存密码（未保存或安全存储为空），将以空密码尝试".into(),
                }
            } else {
                DiagnoseStep {
                    key: "credentials".into(),
                    title: "本机凭据".into(),
                    status: "ok".into(),
                    duration_ms: step1_start.elapsed().as_millis() as u64,
                    detail: "已从本机安全存储读取到已保存密码".into(),
                }
            }
        }
        other => DiagnoseStep {
            key: "credentials".into(),
            title: "本机凭据".into(),
            status: "error".into(),
            duration_ms: step1_start.elapsed().as_millis() as u64,
            detail: format!("不支持的认证方式: {other}"),
        },
    };
    let creds_failed = step1.status == "error";
    steps.push(step1);

    // Step 2: 地址解析
    let step2_start = Instant::now();
    let mut resolved_addrs: Vec<SocketAddr> = Vec::new();
    let step2 = if host.is_empty() {
        DiagnoseStep {
            key: "dns".into(),
            title: "地址解析".into(),
            status: "error".into(),
            duration_ms: step2_start.elapsed().as_millis() as u64,
            detail: "主机地址为空，无法解析".into(),
        }
    } else {
        match tokio::time::timeout(
            Duration::from_secs(5),
            tokio::net::lookup_host((host, params.port)),
        )
        .await
        {
            Ok(Ok(addrs)) => {
                for addr in addrs {
                    if !resolved_addrs.contains(&addr) {
                        resolved_addrs.push(addr);
                    }
                }
                if resolved_addrs.is_empty() {
                    DiagnoseStep {
                        key: "dns".into(),
                        title: "地址解析".into(),
                        status: "error".into(),
                        duration_ms: step2_start.elapsed().as_millis() as u64,
                        detail: "域名解析未返回可用地址".into(),
                    }
                } else {
                    let preview: Vec<String> =
                        resolved_addrs.iter().take(4).map(|a| a.to_string()).collect();
                    let extra = if resolved_addrs.len() > 4 {
                        format!(" 等共 {} 个地址", resolved_addrs.len())
                    } else {
                        String::new()
                    };
                    DiagnoseStep {
                        key: "dns".into(),
                        title: "地址解析".into(),
                        status: "ok".into(),
                        duration_ms: step2_start.elapsed().as_millis() as u64,
                        detail: format!("解析结果：{}{}", preview.join(", "), extra),
                    }
                }
            }
            Ok(Err(io_err)) => DiagnoseStep {
                key: "dns".into(),
                title: "地址解析".into(),
                status: "error".into(),
                duration_ms: step2_start.elapsed().as_millis() as u64,
                detail: classify_io_error(&io_err),
            },
            Err(_) => DiagnoseStep {
                key: "dns".into(),
                title: "地址解析".into(),
                status: "error".into(),
                duration_ms: step2_start.elapsed().as_millis() as u64,
                detail: "地址解析超时（5s 内未收到 DNS 响应）".into(),
            },
        }
    };
    let dns_ok = step2.status == "ok";
    steps.push(step2);

    if !dns_ok {
        steps.push(DiagnoseStep {
            key: "tcp_banner".into(),
            title: "TCP 与握手标识".into(),
            status: "skipped".into(),
            duration_ms: 0,
            detail: "地址解析未通过，跳过 TCP 探测".into(),
        });
        steps.push(DiagnoseStep {
            key: "ssh_auth".into(),
            title: "SSH 认证与会话".into(),
            status: "skipped".into(),
            duration_ms: 0,
            detail: "地址解析未通过，跳过 SSH 认证".into(),
        });
        let (ok, summary) = summarize_report(&steps);
        return DiagnoseReport {
            target,
            auth_method: params.auth_method.clone(),
            app_version,
            os,
            ok,
            summary,
            steps,
        };
    }

    // Step 3: TCP 与握手标识
    let step3_start = Instant::now();
    let connect_deadline = tokio::time::Instant::now() + Duration::from_secs(6);
    let mut connected_stream = None;
    let mut last_connect_err: Option<std::io::Error> = None;
    let mut connect_timed_out = false;
    for addr in &resolved_addrs {
        let remaining = connect_deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            connect_timed_out = true;
            break;
        }
        match tokio::time::timeout(remaining, tokio::net::TcpStream::connect(*addr)).await {
            Ok(Ok(stream)) => {
                connected_stream = Some(stream);
                break;
            }
            Ok(Err(err)) => {
                last_connect_err = Some(err);
            }
            Err(_) => {
                connect_timed_out = true;
                break;
            }
        }
    }

    let step3 = match connected_stream {
        None => {
            let detail = if connect_timed_out {
                "TCP 连接超时（6s 内未完成握手）：请检查地址端口、系统联网权限或防火墙/代理".to_string()
            } else if let Some(err) = last_connect_err {
                classify_io_error(&err)
            } else {
                "TCP 连接失败：无可用目标地址".to_string()
            };
            DiagnoseStep {
                key: "tcp_banner".into(),
                title: "TCP 与握手标识".into(),
                status: "error".into(),
                duration_ms: step3_start.elapsed().as_millis() as u64,
                detail,
            }
        }
        Some(mut stream) => {
            let local_desc = stream
                .local_addr()
                .map(format_local_addr)
                .unwrap_or_else(|_| "未知出口".to_string());
            let peer_desc = stream
                .peer_addr()
                .map(|a| a.to_string())
                .unwrap_or_else(|_| target.clone());

            let mut buf = Vec::with_capacity(256);
            let mut tmp = [0u8; 256];
            let read_deadline = tokio::time::Instant::now() + Duration::from_secs(4);
            let mut read_timed_out = false;
            let mut read_error: Option<std::io::Error> = None;
            while buf.len() < 256 {
                let remaining = read_deadline.saturating_duration_since(tokio::time::Instant::now());
                if remaining.is_zero() {
                    read_timed_out = true;
                    break;
                }
                let max_read = (256 - buf.len()).min(tmp.len());
                match tokio::time::timeout(remaining, stream.read(&mut tmp[..max_read])).await {
                    Ok(Ok(0)) => break,
                    Ok(Ok(n)) => {
                        buf.extend_from_slice(&tmp[..n]);
                        if buf.contains(&b'\n') {
                            break;
                        }
                    }
                    Ok(Err(err)) => {
                        read_error = Some(err);
                        break;
                    }
                    Err(_) => {
                        read_timed_out = true;
                        break;
                    }
                }
            }
            drop(stream);

            if buf.is_empty() {
                let detail = if let Some(err) = read_error {
                    format!(
                        "TCP 已连通（本地出口 {local_desc} → {peer_desc}），但读取握手数据失败：{}",
                        classify_io_error(&err)
                    )
                } else if read_timed_out {
                    format!(
                        "TCP 已连通（本地出口 {local_desc} → {peer_desc}），但 4s 内未收到 SSH 握手标识（常见于代理 TUN 假连接或隧道无回包）"
                    )
                } else {
                    format!(
                        "TCP 已连通（本地出口 {local_desc} → {peer_desc}），但对端立即关闭连接且未发握手数据（0 字节 EOF：常见于代理拦截、隧道断流或服务端限流）"
                    )
                };
                DiagnoseStep {
                    key: "tcp_banner".into(),
                    title: "TCP 与握手标识".into(),
                    status: "error".into(),
                    duration_ms: step3_start.elapsed().as_millis() as u64,
                    detail,
                }
            } else {
                let text = String::from_utf8_lossy(&buf);
                if let Some(ssh_line) = text.lines().find(|line| line.contains("SSH-")) {
                    let banner: String = ssh_line
                        .chars()
                        .filter(|c| c.is_ascii() && !c.is_ascii_control())
                        .take(80)
                        .collect();
                    DiagnoseStep {
                        key: "tcp_banner".into(),
                        title: "TCP 与握手标识".into(),
                        status: "ok".into(),
                        duration_ms: step3_start.elapsed().as_millis() as u64,
                        detail: format!(
                            "TCP 已连通（本地出口 {local_desc} → {peer_desc}），服务端标识：{banner}"
                        ),
                    }
                } else {
                    let preview: String = text
                        .chars()
                        .map(|c| if c.is_control() { ' ' } else { c })
                        .take(60)
                        .collect::<String>()
                        .trim()
                        .to_string();
                    let preview = if preview.is_empty() {
                        "<非可打印数据>".to_string()
                    } else {
                        preview
                    };
                    DiagnoseStep {
                        key: "tcp_banner".into(),
                        title: "TCP 与握手标识".into(),
                        status: "error".into(),
                        duration_ms: step3_start.elapsed().as_millis() as u64,
                        detail: format!(
                            "TCP 已连通（本地出口 {local_desc} → {peer_desc}），但对端返回非 SSH 响应：{preview}"
                        ),
                    }
                }
            }
        }
    };
    let tcp_ok = step3.status == "ok";
    steps.push(step3);

    // Step 4: SSH 认证与会话
    let step4 = if !tcp_ok || creds_failed {
        let reason = match (!tcp_ok, creds_failed) {
            (true, true) => "本机凭据与 TCP 握手检测未通过，跳过 SSH 认证",
            (true, false) => "TCP 与握手标识未通过，跳过 SSH 认证",
            (false, true) => "本机凭据校验未通过，跳过 SSH 认证",
            (false, false) => unreachable!(),
        };
        DiagnoseStep {
            key: "ssh_auth".into(),
            title: "SSH 认证与会话".into(),
            status: "skipped".into(),
            duration_ms: 0,
            detail: reason.into(),
        }
    } else {
        let step4_start = Instant::now();
        let server_key = Arc::new(std::sync::Mutex::new(None));
        let config = Arc::new(russh::client::Config {
            inactivity_timeout: Some(Duration::from_secs(10)),
            nodelay: true,
            ..Default::default()
        });
        match connect_client_with_timeout(
            config,
            host,
            params.port,
            DiagSshHandler {
                server_key: server_key.clone(),
            },
            Duration::from_secs(8),
        )
        .await
        {
            Err(err) => DiagnoseStep {
                key: "ssh_auth".into(),
                title: "SSH 认证与会话".into(),
                status: "error".into(),
                duration_ms: step4_start.elapsed().as_millis() as u64,
                detail: format!("SSH 握手建连失败：{err}"),
            },
            Ok(mut handle) => {
                let host_fp = server_key
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .clone()
                    .unwrap_or_else(|| "未知".to_string());
                let (auth_res, empty_pw, key_fp) = match diag_auth.expect("prepared auth") {
                    PreparedAuth::Password { password, empty_pw } => (
                        tokio::time::timeout(
                            Duration::from_secs(8),
                            handle.authenticate_password(username.to_string(), password),
                        )
                        .await,
                        empty_pw,
                        None,
                    ),
                    PreparedAuth::PublicKey { key, fingerprint } => (
                        tokio::time::timeout(
                            Duration::from_secs(8),
                            handle.authenticate_publickey(
                                username.to_string(),
                                PrivateKeyWithHashAlg::new(key, None),
                            ),
                        )
                        .await,
                        false,
                        Some(fingerprint),
                    ),
                };

                match auth_res {
                    Ok(Ok(russh::client::AuthResult::Success)) => {
                        let ch_res = tokio::time::timeout(
                            Duration::from_secs(8),
                            handle.channel_open_session(),
                        )
                        .await;
                        match ch_res {
                            Ok(Ok(channel)) => {
                                let _ = channel.close().await;
                                let _ = handle
                                    .disconnect(
                                        russh::Disconnect::ByApplication,
                                        "dssh diagnose",
                                        "en",
                                    )
                                    .await;
                                DiagnoseStep {
                                    key: "ssh_auth".into(),
                                    title: "SSH 认证与会话".into(),
                                    status: "ok".into(),
                                    duration_ms: step4_start.elapsed().as_millis() as u64,
                                    detail: format!(
                                        "认证通过且会话通道可用（服务端主机公钥: {host_fp}）"
                                    ),
                                }
                            }
                            Ok(Err(err)) => {
                                let _ = handle
                                    .disconnect(
                                        russh::Disconnect::ByApplication,
                                        "dssh diagnose",
                                        "en",
                                    )
                                    .await;
                                DiagnoseStep {
                                    key: "ssh_auth".into(),
                                    title: "SSH 认证与会话".into(),
                                    status: "error".into(),
                                    duration_ms: step4_start.elapsed().as_millis() as u64,
                                    detail: format!(
                                        "认证通过但打开会话通道失败（服务端主机公钥: {host_fp}）：{err}"
                                    ),
                                }
                            }
                            Err(_) => {
                                let _ = handle
                                    .disconnect(
                                        russh::Disconnect::ByApplication,
                                        "dssh diagnose",
                                        "en",
                                    )
                                    .await;
                                DiagnoseStep {
                                    key: "ssh_auth".into(),
                                    title: "SSH 认证与会话".into(),
                                    status: "error".into(),
                                    duration_ms: step4_start.elapsed().as_millis() as u64,
                                    detail: format!(
                                        "认证通过但打开会话通道超时（服务端主机公钥: {host_fp}）"
                                    ),
                                }
                            }
                        }
                    }
                    Ok(Ok(russh::client::AuthResult::Failure {
                        remaining_methods, ..
                    })) => {
                        let _ = handle
                            .disconnect(russh::Disconnect::ByApplication, "dssh diagnose", "en")
                            .await;
                        let allowed = format_auth_methods(&remaining_methods);
                        let detail = if params.auth_method == "password" {
                            let password_disabled =
                                !remaining_methods.contains(&russh::MethodKind::Password);
                            let reason = if password_disabled {
                                "服务端未开启密码登录"
                            } else if empty_pw {
                                "本机未读取到已保存密码"
                            } else {
                                "用户名或密码不正确"
                            };
                            format!(
                                "密码认证被服务器拒绝（{reason}；服务端主机公钥: {host_fp}；服务器允许方式: {allowed}）"
                            )
                        } else {
                            let fp_part = key_fp
                                .as_deref()
                                .map(|fp| format!("本机公钥指纹: {fp}；"))
                                .unwrap_or_default();
                            format!(
                                "私钥认证被服务器拒绝（{fp_part}服务端主机公钥: {host_fp}；服务器允许方式: {allowed}）"
                            )
                        };
                        DiagnoseStep {
                            key: "ssh_auth".into(),
                            title: "SSH 认证与会话".into(),
                            status: "error".into(),
                            duration_ms: step4_start.elapsed().as_millis() as u64,
                            detail,
                        }
                    }
                    Ok(Err(err)) => {
                        let _ = handle
                            .disconnect(russh::Disconnect::ByApplication, "dssh diagnose", "en")
                            .await;
                        DiagnoseStep {
                            key: "ssh_auth".into(),
                            title: "SSH 认证与会话".into(),
                            status: "error".into(),
                            duration_ms: step4_start.elapsed().as_millis() as u64,
                            detail: format!("SSH 认证异常（服务端主机公钥: {host_fp}）：{err}"),
                        }
                    }
                    Err(_) => {
                        let _ = handle
                            .disconnect(russh::Disconnect::ByApplication, "dssh diagnose", "en")
                            .await;
                        DiagnoseStep {
                            key: "ssh_auth".into(),
                            title: "SSH 认证与会话".into(),
                            status: "error".into(),
                            duration_ms: step4_start.elapsed().as_millis() as u64,
                            detail: format!("SSH 认证超时（8s 内未完成；服务端主机公钥: {host_fp}）"),
                        }
                    }
                }
            }
        }
    };
    steps.push(step4);

    let (ok, summary) = summarize_report(&steps);
    DiagnoseReport {
        target,
        auth_method: params.auth_method.clone(),
        app_version,
        os,
        ok,
        summary,
        steps,
    }
}

#[tauri::command]
pub async fn ssh_diagnose(app: AppHandle, params: DiagnoseParams) -> Result<DiagnoseReport, String> {
    let report = diagnose_connection(&params).await;
    let _ = crate::diagnostics::record(
        &app,
        "ssh_diagnose",
        &format!(
            "{} ({}) ok={} {}",
            report.target, report.auth_method, report.ok, report.summary
        ),
        "",
    );
    Ok(report)
}

async fn open_terminal(app: AppHandle, state: State<'_, SshState>, params: ConnectParams, handle: ClientHandle, owner: String) -> Result<String, SshError> {
    let handle = Arc::new(handle);
    if let Some(target)=&params.tmux {
        let command=crate::tmux::validate_attach_command(target,params.tmux_workdir.as_deref()).map_err(SshError::Other)?;
        crate::tmux::execute(&handle,&command).await.map_err(SshError::Other)?;
    }
    // ---- 打开交互式 shell 通道 ----
    let channel = handle.channel_open_session().await?;
    channel
        .request_pty(false, "xterm-256color", params.cols, params.rows, 0, 0, &[])
        .await?;
    // 真彩色支持声明（部分服务器拒绝 set_env，忽略错误）
    let _ = channel.set_env(false, "COLORTERM", "truecolor").await;
    // 用 exec 代替 request_shell：通过 env 前缀注入终端能力声明，
    // 不受服务端 sshd AcceptEnv 白名单限制。
    // TERM_PROGRAM=ghostty 声明本终端支持 Kitty graphics protocol
    //（pi 等现代工具依据该变量决定是否内联显示图片）。
    let startup = match &params.tmux {
        Some(target) => {
            if let Some(workdir) = &params.tmux_workdir {
                crate::collaboration::member_attach_command(target, workdir)
                    .map_err(SshError::Other)?
            } else {
                crate::tmux::attach_command(target).map_err(SshError::Other)?
            }
        }
        None => "env TERM_PROGRAM=ghostty COLORTERM=truecolor ${SHELL:-/bin/bash} -l".to_string(),
    };

    let (mut read_half, write_half) = channel.split();

    let session_id = uuid_v4();

    // ---- 读循环：远端输出 → 前端事件 ----
    {
        let app = app.clone();
        let sid = session_id.clone();
        tokio::spawn(async move {
            let data_event = format!("ssh://{sid}/data");
            let exit_event = format!("ssh://{sid}/exit");
            read_terminal_output(&mut read_half, |event| match event {
                TerminalOutputEvent::Data(text) => { let _ = app.emit_to(tauri::EventTarget::webview_window(&owner), &data_event, text); }
                TerminalOutputEvent::Exit(code) => { let _ = app.emit_to(tauri::EventTarget::webview_window(&owner), &exit_event, code); }
            }, TERMINAL_DRAIN_IDLE_TIMEOUT).await;
            tracing::info!("ssh session {sid} read loop ended");
        });
    }

    state.sessions.lock().await.insert(
        session_id.clone(),
        Session {
            write_half,
            tmux: params.tmux.clone(),
            tmux_workdir: params.tmux_workdir.clone(),
            startup: Some(startup),
            handle,
            meta: SessionMeta {
                host: params.host.clone(),
                port: params.port,
                username: params.username.clone(),
                auth_method: params.auth_method.clone(),
                key_path: if params.auth_method == "publicKey" {
                    params.secret.clone()
                } else {
                    None
                },
                server_id: params.server_id.clone(),
            },
        },
    );

    Ok(session_id)
}

/// Start output only after the frontend has subscribed to both data and exit events.
#[tauri::command]
pub async fn ssh_start(state: State<'_, SshState>, session_id: String) -> Result<(), SshError> {
    let mut sessions = state.sessions.lock().await;
    let session = sessions
        .get_mut(&session_id)
        .ok_or_else(|| SshError::NotFound(session_id.clone()))?;
    if let Some(startup) = session.startup.take() {
        session.write_half.exec(false, startup).await?;
    }
    Ok(())
}

/// 前端终端输入 → SSH channel
#[tauri::command]
pub async fn ssh_write(
    state: State<'_, SshState>,
    session_id: String,
    data: String,
) -> Result<(), SshError> {
    let sessions = state.sessions.lock().await;
    let session = sessions
        .get(&session_id)
        .ok_or_else(|| SshError::NotFound(session_id.clone()))?;
    session
        .write_half
        .data(data.as_bytes())
        .await
        .map_err(|e| SshError::Other(format!("写入失败: {e}")))?;
    Ok(())
}

/// 终端尺寸变化 → SSH pty resize
#[tauri::command]
pub async fn ssh_resize(
    state: State<'_, SshState>,
    session_id: String,
    cols: u32,
    rows: u32,
) -> Result<(), SshError> {
    let sessions = state.sessions.lock().await;
    let session = sessions
        .get(&session_id)
        .ok_or_else(|| SshError::NotFound(session_id.clone()))?;
    session
        .write_half
        .window_change(cols, rows, 0, 0)
        .await
        .map_err(SshError::from)?;
    Ok(())
}

#[tauri::command]
pub async fn ssh_disconnect(
    app: AppHandle,
    state: State<'_, SshState>,
    session_id: String,
) -> Result<(), SshError> {
    #[cfg(not(target_os = "android"))]
    app.state::<crate::tab_windows::TabWindows>().owners.lock().unwrap().remove(&session_id);
    if let Some(session) = state.sessions.lock().await.remove(&session_id) {
        let _ = session.write_half.close().await;
        let _ = session
            .handle
            .disconnect(russh::Disconnect::ByApplication, "dssh disconnect", "en")
            .await;
    }
    Ok(())
}

fn uuid_v4() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{:x}-{:x}", nanos, std::process::id())
}

#[cfg(test)]
mod diagnose_tests {
    use super::*;
    use tokio::io::AsyncWriteExt;
    use tokio::net::TcpListener;

    fn diag_params(port: u16, auth_method: &str, secret: Option<&str>) -> DiagnoseParams {
        DiagnoseParams {
            host: "127.0.0.1".into(),
            port,
            username: "tester".into(),
            auth_method: auth_method.into(),
            secret: secret.map(str::to_string),
            passphrase: None,
            server_id: None,
        }
    }

    fn step<'a>(report: &'a DiagnoseReport, key: &str) -> &'a DiagnoseStep {
        report
            .steps
            .iter()
            .find(|s| s.key == key)
            .unwrap_or_else(|| panic!("missing step {key}"))
    }

    #[test]
    fn classifies_connect_errors_by_kind_and_message() {
        let perm = russh::Error::IO(std::io::Error::new(ErrorKind::PermissionDenied, "denied"));
        assert!(classify_connect_error(&perm).contains("权限拒绝"));

        let refused = russh::Error::IO(std::io::Error::new(ErrorKind::ConnectionRefused, "refused"));
        assert!(classify_connect_error(&refused).contains("目标拒绝连接"));

        let timed_out = russh::Error::IO(std::io::Error::new(ErrorKind::TimedOut, "timeout"));
        assert!(classify_connect_error(&timed_out).contains("网络连接超时"));

        let dns = russh::Error::IO(std::io::Error::other(
            "failed to lookup address information: Name or service not known",
        ));
        assert!(classify_connect_error(&dns).contains("域名解析失败"));

        assert!(classify_connect_error(&russh::Error::Version).contains("SSH 握手失败"));
    }

    #[test]
    fn expands_tilde_key_paths_against_home_and_keeps_regular_paths() {
        let home = std::env::var_os("HOME")
            .filter(|v| !v.is_empty())
            .or_else(|| std::env::var_os("USERPROFILE").filter(|v| !v.is_empty()))
            .expect("HOME or USERPROFILE must be set in test environment");
        assert_eq!(
            expand_key_path(" ~/keys/id_ed25519 "),
            std::path::PathBuf::from(&home).join("keys/id_ed25519")
        );
        assert_eq!(
            expand_key_path(r"~\keys\id_ed25519"),
            std::path::PathBuf::from(&home).join(r"keys\id_ed25519")
        );
        assert_eq!(
            expand_key_path("/opt/keys/id_ed25519"),
            std::path::PathBuf::from("/opt/keys/id_ed25519")
        );
        assert_eq!(
            expand_key_path("relative/id_ed25519"),
            std::path::PathBuf::from("relative/id_ed25519")
        );
        assert_eq!(
            expand_key_path_with_home("~/keys/id_ed25519", Some(std::ffi::OsStr::new("/example/home"))),
            std::path::PathBuf::from("/example/home").join("keys/id_ed25519")
        );
        assert_eq!(
            expand_key_path_with_home("~/keys/id_ed25519", None),
            std::path::PathBuf::from("~/keys/id_ed25519")
        );
    }

    #[tokio::test]
    async fn diagnose_reports_connection_refused_and_skips_auth() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);

        let report = diagnose_connection(&diag_params(port, "password", Some("pw"))).await;
        assert!(!report.ok);
        assert_eq!(step(&report, "dns").status, "ok");
        assert_eq!(step(&report, "tcp_banner").status, "error");
        assert_eq!(step(&report, "ssh_auth").status, "skipped");
    }

    #[tokio::test]
    async fn diagnose_detects_zero_byte_eof_from_peer() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let (socket, _) = listener.accept().await.unwrap();
            drop(socket);
        });

        let report = diagnose_connection(&diag_params(port, "password", Some("pw"))).await;
        server.await.unwrap();

        assert!(!report.ok);
        let tcp = step(&report, "tcp_banner");
        assert_eq!(tcp.status, "error");
        assert!(tcp.detail.contains("0 字节 EOF"), "detail={}", tcp.detail);
        assert_eq!(step(&report, "ssh_auth").status, "skipped");
    }

    #[tokio::test]
    async fn diagnose_detects_non_ssh_banner_response() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            socket.write_all(b"HTTP/1.1 400 Bad Request\r\n").await.unwrap();
            let _ = socket.shutdown().await;
        });

        let report = diagnose_connection(&diag_params(port, "password", Some("pw"))).await;
        server.await.unwrap();

        assert!(!report.ok);
        let tcp = step(&report, "tcp_banner");
        assert_eq!(tcp.status, "error");
        assert!(tcp.detail.contains("非 SSH 响应"), "detail={}", tcp.detail);
        assert!(tcp.detail.contains("HTTP/1.1 400 Bad Request"), "detail={}", tcp.detail);
        assert_eq!(step(&report, "ssh_auth").status, "skipped");
    }

    #[tokio::test]
    async fn diagnose_continues_network_probe_even_when_private_key_is_missing() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let (done_tx, done_rx) = tokio::sync::oneshot::channel::<()>();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            socket.write_all(b"SSH-2.0-OpenSSH_Test\r\n").await.unwrap();
            let _ = done_rx.await;
        });

        let missing = std::env::temp_dir().join(format!(
            "dssh-missing-key-{:032x}",
            rand::random::<u128>()
        ));
        let report = diagnose_connection(&diag_params(
            port,
            "publicKey",
            Some(&missing.to_string_lossy()),
        ))
        .await;
        let _ = done_tx.send(());
        server.await.unwrap();

        assert!(!report.ok);
        assert_eq!(step(&report, "credentials").status, "error");
        let tcp = step(&report, "tcp_banner");
        assert_eq!(tcp.status, "ok", "detail={}", tcp.detail);
        assert!(tcp.detail.contains("SSH-2.0-OpenSSH_Test"), "detail={}", tcp.detail);
        assert_eq!(step(&report, "ssh_auth").status, "skipped");
    }
}

#[cfg(test)]
mod terminal_output_tests {
    use super::*;
    use russh::ChannelMsg;
    use tokio::sync::mpsc;

    impl TerminalOutputSource for mpsc::Receiver<ChannelMsg> {
        async fn next_message(&mut self) -> Option<ChannelMsg> {
            self.recv().await
        }
    }

    #[tokio::test]
    async fn final_program_report_is_emitted_before_exit_even_after_exit_status() {
        let (sender, mut source) = mpsc::channel(8);
        let (events, mut received) = mpsc::unbounded_channel();
        let reader = tokio::spawn(async move {
            read_terminal_output(&mut source, |event| { events.send(event).unwrap(); }, Duration::from_secs(1)).await;
        });
        sender.send(ChannelMsg::ExitStatus { exit_status: 0 }).await.unwrap();
        sender.send(ChannelMsg::Data { data: b"\x1b]7501;state=do".as_slice().into() }).await.unwrap();
        sender.send(ChannelMsg::ExtendedData { ext: 1, data: b"ne:app=cargo\x1b\\".as_slice().into() }).await.unwrap();
        sender.send(ChannelMsg::Eof).await.unwrap();
        assert_eq!(received.recv().await, Some(TerminalOutputEvent::Data("\x1b]7501;state=do".into())));
        assert_eq!(received.recv().await, Some(TerminalOutputEvent::Data("ne:app=cargo\x1b\\".into())));
        assert!(matches!(received.try_recv(), Err(mpsc::error::TryRecvError::Empty)));
        sender.send(ChannelMsg::Close).await.unwrap();
        assert_eq!(received.recv().await, Some(TerminalOutputEvent::Exit(0)));
        reader.await.unwrap();
        assert_eq!(received.recv().await, None, "exit must be delivered exactly once");
    }

    #[tokio::test]
    async fn eof_does_not_discard_a_following_exit_status() {
        let (sender, mut source) = mpsc::channel(8);
        sender.send(ChannelMsg::Data { data: b"final output".as_slice().into() }).await.unwrap();
        sender.send(ChannelMsg::Eof).await.unwrap();
        sender.send(ChannelMsg::ExitStatus { exit_status: 7 }).await.unwrap();
        drop(sender); // russh's CHANNEL_CLOSE path drops the sender.
        let mut events = Vec::new();
        read_terminal_output(&mut source, |event| events.push(event), Duration::from_secs(1)).await;
        assert_eq!(events, vec![TerminalOutputEvent::Data("final output".into()), TerminalOutputEvent::Exit(7)]);
    }

    #[tokio::test]
    async fn abrupt_channel_loss_flushes_utf8_tail_before_one_unknown_exit() {
        let (sender, mut source) = mpsc::channel(8);
        sender.send(ChannelMsg::Data { data: b"tail \xe4\xb8".as_slice().into() }).await.unwrap();
        drop(sender);
        let mut events = Vec::new();
        read_terminal_output(&mut source, |event| events.push(event), Duration::from_secs(1)).await;
        assert_eq!(events, vec![
            TerminalOutputEvent::Data("tail ".into()),
            TerminalOutputEvent::Data("\u{fffd}".into()),
            TerminalOutputEvent::Exit(-1),
        ]);
    }

    #[tokio::test]
    async fn eof_or_exit_status_without_channel_close_has_a_bounded_wait() {
        for (message, expected_code) in [(ChannelMsg::Eof, -1), (ChannelMsg::ExitStatus { exit_status: 3 }, 3)] {
            let (sender, mut source) = mpsc::channel(8);
            sender.send(message).await.unwrap();
            let mut events = Vec::new();
            tokio::time::timeout(Duration::from_secs(1), read_terminal_output(
                &mut source, |event| events.push(event), Duration::from_millis(10),
            )).await.expect("an EOF/exit channel must not wait forever for Close");
            assert_eq!(events, vec![TerminalOutputEvent::Exit(expected_code)]);
            drop(sender);
        }
    }
}

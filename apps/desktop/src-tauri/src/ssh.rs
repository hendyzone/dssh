//! SSH 会话管理（russh）
//!
//! 数据流：
//!   远程主机 ←→ russh channel ←→ Tauri event `ssh://{session_id}/data|exit` ←→ 前端 ghostty-web

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use russh::keys::{load_secret_key, PrivateKeyWithHashAlg};
use tauri::{AppHandle, Emitter, State, Manager};
use tokio::sync::Mutex;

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

type ClientHandle = russh::client::Handle<SshHandler>;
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

/// 建立 SSH 会话，返回 session_id；输出通过事件推送
#[tauri::command]
pub async fn ssh_connect(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: State<'_, SshState>,
    params: ConnectParams,
) -> Result<String, SshError> {
    tracing::info!(
        "ssh_connect {}@{}:{} ({})",
        params.username,
        params.host,
        params.port,
        params.auth_method
    );

    let handle = connect_handle(&params).await?;
    let owner = window.label().to_string();
    let id = open_terminal(app.clone(), state.clone(), params, handle, owner.clone()).await?;
    #[cfg(not(target_os = "android"))]
    if let Err(error) = crate::tab_windows::register(&app, &owner, &id) {
        let _ = ssh_disconnect(app, state, id).await; return Err(SshError::Other(error));
    }
    Ok(id)
}

/// Authenticate without opening a PTY or starting/attaching a shell.
pub(crate) async fn connect_handle(params: &ConnectParams) -> Result<ClientHandle, SshError> {

    let config = Arc::new(russh::client::Config {
        // 不主动断连；每 15s 发 keepalive 防 NAT/防火墙断线
        inactivity_timeout: None,
        keepalive_interval: Some(Duration::from_secs(15)),
        nodelay: true,
        ..Default::default()
    });

    let mut handle =
        russh::client::connect(config, (params.host.as_str(), params.port), SshHandler)
            .await
            .map_err(|e| SshError::Other(format!("连接失败（网络/超时）: {e}")))?;

    // ---- 认证（secret/passphrase 为空且有关联服务器条目时，从 keyring 取） ----
    let resolved_secret = match &params.secret {
        Some(s) if !s.is_empty() => params.secret.clone(),
        _ => params
            .server_id
            .as_deref()
            .and_then(|id| crate::servers::get_secret(id, "password")),
    };
    let resolved_passphrase = match &params.passphrase {
        Some(s) if !s.is_empty() => params.passphrase.clone(),
        _ => params
            .server_id
            .as_deref()
            .and_then(|id| crate::servers::get_secret(id, "passphrase")),
    };

    let auth_result = match params.auth_method.as_str() {
        "password" => {
            let password = resolved_secret.clone().unwrap_or_default();
            handle
                .authenticate_password(params.username.clone(), password)
                .await
                .map_err(SshError::from)?
        }
        "publicKey" => {
            let key_path = resolved_secret
                .clone()
                .ok_or_else(|| SshError::Other("缺少私钥路径".into()))?;
            let key = load_secret_key(&key_path, resolved_passphrase.as_deref())?;
            handle
                .authenticate_publickey(
                    params.username.clone(),
                    PrivateKeyWithHashAlg::new(Arc::new(key), None),
                )
                .await
                .map_err(SshError::from)?
        }
        other => return Err(SshError::Other(format!("不支持的认证方式: {other}"))),
    };

    if !auth_result.success() {
        return Err(SshError::Other("认证失败：用户名或密码/密钥不正确".into()));
    }
    Ok(handle)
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

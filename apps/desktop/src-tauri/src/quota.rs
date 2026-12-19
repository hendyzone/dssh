//! Read-only model quota lookup: streams the bundled `model-quota.py` to the connected server over
//! SSH stdin and runs it with `python3 - --json`. The server only needs python3.
//!
//! The remote command and the script are fixed at build time — no part of them comes from the
//! frontend — so this cannot be used to run anything else. stderr is discarded on the server and
//! never returned, because error output may mention credential paths or accounts.
use crate::servers::ServerRecord;
use crate::ssh::{ConnectParams, SshError, SshState};
use serde::Serialize;
use std::time::Duration;
use tauri::{AppHandle, State};

/// The public quota script (canonical copy: `tools/model-quota/model-quota.py` in this repo).
pub(crate) const QUOTA_SCRIPT: &str = include_str!("../../../../tools/model-quota/model-quota.py");

/// Seconds the script may run on the server before `timeout` kills it.
const REMOTE_LIMIT: u64 = 75;
const BODY_LIMIT: usize = 512 * 1024;

pub(crate) const QUOTA_COMMAND: &str = concat!(
    "if ! command -v python3 >/dev/null 2>&1; then echo DSSH_QUOTA_NO_PYTHON; exit 0; fi; ",
    "if command -v timeout >/dev/null 2>&1; then ",
    "out=$(timeout -k 5 75 python3 - --json 2>/dev/null); ",
    "else out=$(python3 - --json 2>/dev/null); fi; ",
    "rc=$?; echo \"DSSH_QUOTA_RC $rc\"; printf '%s\\n' \"$out\"; exit 0"
);

#[derive(Debug, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum QuotaResult {
    /// The script printed JSON; the frontend parses and validates it.
    Ok { body: String },
    /// The server has no `python3`.
    NoPython,
    /// The script ran but did not produce JSON.
    Failed { message: String },
    /// The server could not be reached or authenticated without interaction.
    Unreachable { message: String },
}

/// Interpret the marker-framed output of [`QUOTA_COMMAND`]. Never echoes raw output.
pub(crate) fn parse_output(text: &str) -> QuotaResult {
    let text = text.trim_start();
    if text.starts_with("DSSH_QUOTA_NO_PYTHON") {
        return QuotaResult::NoPython;
    }
    let Some(rest) = text.strip_prefix("DSSH_QUOTA_RC ") else {
        return QuotaResult::Failed { message: "额度查询返回格式无效".into() };
    };
    let (code, body) = rest.split_once('\n').unwrap_or((rest, ""));
    let code: i32 = code.trim().parse().unwrap_or(-1);
    let body = body.trim();
    if code == 0 && body.starts_with('{') {
        if body.len() > BODY_LIMIT {
            return QuotaResult::Failed { message: "额度查询输出超过限制".into() };
        }
        return QuotaResult::Ok { body: body.into() };
    }
    QuotaResult::Failed {
        message: match code {
            124 | 137 => format!("额度脚本超过 {REMOTE_LIMIT} 秒未返回，已终止"),
            0 => "额度脚本没有输出 JSON".into(),
            _ => format!("额度脚本运行失败（退出码 {code}，python3 版本过旧？需要 3.8+）"),
        },
    }
}

/// Build connection parameters for a saved server. Only `server_id` comes from the frontend;
/// host, port, username and auth all come from the persisted record.
pub(crate) fn connect_params_from_record(record: &ServerRecord) -> Result<ConnectParams, String> {
    if record.id.is_empty() || record.id.starts_with("local-") || record.id == "dssh:local" {
        return Err("本地终端不支持额度查询".into());
    }
    Ok(ConnectParams {
        host: record.host.clone(),
        port: record.port,
        username: record.username.clone(),
        auth_method: record.auth_method.clone(),
        secret: if record.auth_method == "publicKey" { record.key_path.clone() } else { None },
        passphrase: None,
        server_id: Some(record.id.clone()),
        cols: 0,
        rows: 0,
        tmux: None,
        tmux_workdir: None,
    })
}

/// Keep unreachable messages free of host addresses, key paths and account names.
fn unreachable_message(err: &SshError) -> String {
    let message = err.to_string();
    if message.contains("私钥加载失败") {
        return "私钥无法加载，请检查已保存的私钥或口令".into();
    }
    if message.contains("缺少私钥路径") || message.contains("找不到私钥文件") {
        return "本机缺少已保存的私钥，请先手动连接一次或重新编辑连接".into();
    }
    message
}

#[tauri::command]
pub async fn quota_fetch_saved(app: AppHandle, server_id: String) -> Result<QuotaResult, String> {
    if server_id.is_empty() {
        return Err("服务器不存在".into());
    }
    if server_id.starts_with("local-") || server_id == "dssh:local" {
        return Err("本地终端不支持额度查询".into());
    }
    let record = crate::servers::read_all(&app)
        .map_err(|e| e.to_string())?
        .into_iter()
        .find(|record| record.id == server_id)
        .ok_or_else(|| "服务器不存在".to_string())?;
    let params = connect_params_from_record(&record)?;
    let missing_secret = match record.auth_method.as_str() {
        "password" => crate::servers::get_secret(&record.id, "password"),
        "publicKey" if record.has_passphrase => crate::servers::get_secret(&record.id, "passphrase"),
        _ => Some("unused".into()),
    };
    if missing_secret.map(|value| value.is_empty()).unwrap_or(true) {
        return Ok(QuotaResult::Unreachable {
            message: "需要先手动连接一次并保存口令".into(),
        });
    }
    let handle = match crate::ssh::connect_handle(&params).await {
        Ok(handle) => handle,
        Err(error) => {
            return Ok(QuotaResult::Unreachable {
                message: unreachable_message(&error),
            })
        }
    };
    let output = crate::tmux::execute_with_input(
        &handle,
        QUOTA_COMMAND,
        Some(QUOTA_SCRIPT.as_bytes()),
        Duration::from_secs(REMOTE_LIMIT + 15),
    )
    .await;
    let _ = handle.disconnect(russh::Disconnect::ByApplication, "quota done", "en").await;
    match output {
        Ok(output) => Ok(parse_output(&output)),
        Err(error) => {
            let message = if error.contains("超时") {
                "额度查询超时".to_string()
            } else if error.contains("断开") {
                "终端连接已断开".to_string()
            } else {
                "额度查询失败：无法在服务器上执行".to_string()
            };
            Ok(QuotaResult::Failed { message })
        }
    }
}

#[tauri::command]
pub async fn quota_fetch(ssh: State<'_, SshState>, session_id: String) -> Result<QuotaResult, String> {
    if session_id.is_empty() {
        return Err("未连接服务器".into());
    }
    if session_id.starts_with("local-") {
        return Err("本地终端不支持额度查询".into());
    }
    let output = crate::tmux::execute_session_with_input(
        &ssh,
        &session_id,
        QUOTA_COMMAND,
        QUOTA_SCRIPT.as_bytes(),
        Duration::from_secs(REMOTE_LIMIT + 15),
    )
    .await
    // execute errors carry remote stderr; keep only our own wording.
    .map_err(|e| {
        if e.contains("超时") {
            "额度查询超时".to_string()
        } else if e.contains("断开") {
            "终端连接已断开".to_string()
        } else {
            "额度查询失败：无法在服务器上执行".to_string()
        }
    })?;
    Ok(parse_output(&output))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn command_is_fixed_and_discards_stderr() {
        assert!(QUOTA_COMMAND.contains("python3 - --json 2>/dev/null)"));
        assert!(QUOTA_COMMAND.contains("timeout -k 5 75"));
        assert!(QUOTA_COMMAND.ends_with("exit 0"));
        assert!(!QUOTA_COMMAND.contains(".amail"));
    }

    #[test]
    fn script_is_embedded_and_self_contained() {
        assert!(QUOTA_SCRIPT.starts_with("#!/usr/bin/env python3"));
        assert!(QUOTA_SCRIPT.contains("def main("));
        // Only public vendor endpoints are compiled in: no relay address, no private host.
        const PUBLIC: [&str; 6] = ["api.kimi.com", "api.deepseek.com", "api.anthropic.com", "chatgpt.com", "cursor.com", "opencode.ai"];
        for url in QUOTA_SCRIPT.split("https://").skip(1) {
            let host: String = url.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == '-').collect();
            assert!(PUBLIC.contains(&host.as_str()) || host == "relay.example.com", "unexpected host {host}");
        }
    }

    #[test]
    fn markers_map_to_results() {
        assert_eq!(parse_output("DSSH_QUOTA_NO_PYTHON\n"), QuotaResult::NoPython);
        assert_eq!(
            parse_output("DSSH_QUOTA_RC 0\n{\"meta\":{},\"channels\":{}}\n"),
            QuotaResult::Ok { body: "{\"meta\":{},\"channels\":{}}".into() }
        );
    }

    #[test]
    fn failures_never_echo_output() {
        let secret = "DSSH_QUOTA_RC 1\nTraceback: token sk-abcdefghijklmnop at /home/u/.codex/auth.json";
        match parse_output(secret) {
            QuotaResult::Failed { message } => {
                assert!(!message.contains("sk-"));
                assert!(message.contains("退出码 1"));
            }
            other => panic!("{other:?}"),
        }
        match parse_output("DSSH_QUOTA_RC 124\n") {
            QuotaResult::Failed { message } => assert!(message.contains("75 秒")),
            other => panic!("{other:?}"),
        }
        assert!(matches!(parse_output("DSSH_QUOTA_RC 0\nnot json"), QuotaResult::Failed { .. }));
        assert!(matches!(parse_output("garbage"), QuotaResult::Failed { .. }));
        let huge = format!("DSSH_QUOTA_RC 0\n{{{}}}", "x".repeat(BODY_LIMIT));
        assert!(matches!(parse_output(&huge), QuotaResult::Failed { .. }));
    }

    #[cfg(unix)]
    #[test]
    fn command_runs_embedded_script_from_stdin() {
        use std::io::Write;
        use std::process::{Command, Stdio};
        // Exercise the real shell text with the real script on an empty HOME: every channel
        // reports missing credentials, and nothing reaches stdout besides the framed JSON.
        let home = std::env::temp_dir().join(format!("dssh-quota-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        std::fs::create_dir_all(&home).unwrap();
        let has_python = Command::new("sh").arg("-c").arg("command -v python3").output().unwrap().status.success();
        let mut child = Command::new("sh")
            .arg("-c")
            .arg(QUOTA_COMMAND)
            .env("HOME", &home)
            .env_remove("HTTPS_PROXY")
            .env_remove("https_proxy")
            .env("PATH", "/usr/bin:/bin")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child.stdin.take().unwrap().write_all(QUOTA_SCRIPT.as_bytes()).unwrap();
        let out = child.wait_with_output().unwrap();
        let stdout = String::from_utf8(out.stdout).unwrap();
        let _ = std::fs::remove_dir_all(&home);
        if !has_python {
            assert_eq!(parse_output(&stdout), QuotaResult::NoPython);
            return;
        }
        let QuotaResult::Ok { body } = parse_output(&stdout) else { panic!("{stdout}") };
        let json: serde_json::Value = serde_json::from_str(&body).unwrap();
        let channels = json["channels"].as_object().unwrap();
        for name in ["tokenline", "kimi", "deepseek", "claude", "codex", "cursor", "agy"] {
            assert_eq!(channels[name]["ok"], false, "{name}");
        }
        assert_eq!(channels["claude"]["code"], "no_credentials");
        assert_eq!(json["meta"]["proxy"], "none");
    }
    fn record(value: serde_json::Value) -> ServerRecord {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn saved_record_maps_to_connect_params() {
        let password = record(serde_json::json!({
            "id": "srv-1", "name": "Box", "host": "example.test", "port": 2222,
            "username": "alice", "authMethod": "password", "keyPath": "ignored",
            "hasPassword": true
        }));
        let params = connect_params_from_record(&password).unwrap();
        assert_eq!(params.host, "example.test");
        assert_eq!(params.port, 2222);
        assert_eq!(params.username, "alice");
        assert_eq!(params.auth_method, "password");
        assert!(params.secret.is_none());
        assert!(params.passphrase.is_none());
        assert_eq!(params.server_id.as_deref(), Some("srv-1"));
        assert_eq!((params.cols, params.rows), (0, 0));
        assert!(params.tmux.is_none());
        assert!(params.tmux_workdir.is_none());

        let key = record(serde_json::json!({
            "id": "srv-2", "name": "Box", "host": "example.test", "port": 22,
            "username": "alice", "authMethod": "publicKey", "keyPath": "keys/id_ed25519",
            "hasPassphrase": true
        }));
        let params = connect_params_from_record(&key).unwrap();
        assert_eq!(params.secret.as_deref(), Some("keys/id_ed25519"));
        assert!(params.passphrase.is_none());
        assert_eq!(params.server_id.as_deref(), Some("srv-2"));
    }

    #[test]
    fn local_entries_are_rejected() {
        let local = record(serde_json::json!({
            "id": "dssh:local", "name": "本地终端", "host": "localhost", "port": 0,
            "username": "", "authMethod": "password"
        }));
        assert_eq!(connect_params_from_record(&local).unwrap_err(), "本地终端不支持额度查询");
        let local_id = record(serde_json::json!({
            "id": "local-1", "name": "本地终端", "host": "localhost", "port": 0,
            "username": "", "authMethod": "password"
        }));
        assert!(connect_params_from_record(&local_id).is_err());
    }

    #[test]
    fn unreachable_messages_drop_key_paths() {
        let error = SshError::Other("私钥加载失败: /home/alice/.ssh/id_ed25519".into());
        let message = unreachable_message(&error);
        assert!(!message.contains("/home/alice"));
        assert!(!message.contains("id_ed25519"));
        let error = SshError::Other("本机找不到私钥文件（升级或跨设备后文件不存在，请编辑连接重新导入或同步拉取）".into());
        assert!(!unreachable_message(&error).contains("私钥文件"));
        let error = SshError::Other("目标拒绝连接：主机可达但端口未监听 SSH".into());
        assert_eq!(unreachable_message(&error), "目标拒绝连接：主机可达但端口未监听 SSH");
    }

}

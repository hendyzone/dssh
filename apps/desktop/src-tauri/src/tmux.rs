//! tmux control through separate SSH exec channels. Never type commands into an interactive pane.
use crate::ssh::{ClientHandle, SharedHandle, SshState};
use crate::local_shell::LocalState;
use std::time::Duration;
use tauri::State;
const SEPARATOR: &str = "|DSSH-TMUX|";

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub id: String,
    pub created: u64,
}
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TmuxSession {
    pub id: String,
    pub name: String,
    pub alias: String,
    pub group: String,
    pub order: u64,
    pub windows: u32,
    pub attached: u32,
    pub created: u64,
}
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TmuxPane {
    pub session_id: String,
    pub window_id: String,
    pub window_index: u32,
    pub window_name: String,
    pub window_active: bool,
    pub id: String,
    pub index: u32,
    pub active: bool,
    pub command: String,
    pub path: String,
    pub zoomed: bool,
}
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub installed: bool,
    pub version: String,
    pub sessions: Vec<TmuxSession>,
    pub panes: Vec<TmuxPane>,
}

pub fn quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\"'\"'"))
}
fn valid_id(value: &str, prefix: char) -> bool {
    value.starts_with(prefix) && value.len() > 1 && value[1..].bytes().all(|b| b.is_ascii_digit())
}
fn name(value: Option<&str>) -> Result<String, String> {
    let value = value.unwrap_or("").trim();
    if value.contains(SEPARATOR)
        || value.is_empty()
        || value.chars().count() > 64
        || value
            .chars()
            .any(|c| c.is_control() || c == ':' || c == '.')
    {
        return Err("名称须为 1–64 个字符，不能包含冒号、句点或控制字符".into());
    }
    Ok(quote(value))
}
pub fn attach_command(target: &Target) -> Result<String, String> {
    if !valid_id(&target.id, '$') {
        return Err("无效的 tmux 会话 ID".into());
    }
    // tmux forwards OSC 8 links only to a client with "hyperlinks"; the check skips a tmux without -T. One word: zsh does not split.
    Ok(format!("unset TMUX; command -v tmux >/dev/null 2>&1 || {{ printf 'tmux is not installed\\n'; exit 127; }}; {} tmux set-option -t {} mouse on || exit $?; exec env TERM_PROGRAM=ghostty COLORTERM=truecolor tmux $(tmux -Thyperlinks -V >/dev/null 2>&1 && printf %s -Thyperlinks) attach-session -t {}", identity_guard(target), quote(&target.id), quote(&target.id)))
}
fn identity_guard(target: &Target) -> String {
    format!("[ \"$(tmux display-message -p -t {} '#{{session_created}}' 2>/dev/null)\" = {} ] || {{ printf 'tmux session no longer exists; refresh the session list\\n' >&2; exit 1; }};",quote(&target.id),quote(&target.created.to_string()))
}
const SNAPSHOT: &str = r#"unset TMUX
export LC_ALL=C
if ! command -v tmux >/dev/null 2>&1; then printf 'DSSH_TMUX_MISSING\n'; exit 0; fi
printf 'DSSH_TMUX_VERSION\n'; tmux -V
printf 'DSSH_TMUX_SESSIONS\n'
dssh_tmux_sessions=$(tmux -u list-sessions -F '#{session_id}\t#{session_name}\t#{session_windows}\t#{session_attached}\t#{session_created}\t#{@dssh_order}\t#{@dssh_group}\t#{@dssh_alias}' 2>&1)
dssh_tmux_exit_code=$?
if [ "$dssh_tmux_exit_code" -ne 0 ]; then
  case "$dssh_tmux_sessions" in
    "no server running on "*|"error connecting to "*"(No such file or directory)") exit 0 ;;
    *) printf '%s\n' "$dssh_tmux_sessions" >&2; exit "$dssh_tmux_exit_code" ;;
  esac
fi
printf '%s\n' "$dssh_tmux_sessions"
printf 'DSSH_TMUX_PANES\n'
tmux list-panes -a -F '#{session_id}\t#{window_id}\t#{window_index}\t#{window_name}\t#{window_active}\t#{pane_id}\t#{pane_index}\t#{pane_active}\t#{pane_current_command}\t#{pane_current_path}\t#{window_zoomed_flag}' || exit $?
exit 0
"#;

pub(crate) async fn execute(handle: &SharedHandle, command: &str) -> Result<String, String> {
    execute_with_timeout(handle, command, Duration::from_secs(12)).await
}
pub(crate) async fn execute_with_timeout(handle: &SharedHandle, command: &str, timeout: Duration) -> Result<String, String> {
    execute_with_input(handle.as_ref(), command, None, timeout).await
}
/// Run a command over any SSH connection handle with optional stdin, then EOF.
pub(crate) async fn execute_with_input(handle: &ClientHandle, command: &str, input: Option<&[u8]>, timeout: Duration) -> Result<String, String> {
    let mut channel = tokio::time::timeout(Duration::from_secs(10), handle.channel_open_session())
        .await
        .map_err(|_| "SSH 通道超时")?
        .map_err(|e| e.to_string())?;
    let result = tokio::time::timeout(timeout, async {
        channel
            .exec(true, command)
            .await
            .map_err(|e| e.to_string())?;
        if let Some(input) = input {
            // The command may exit before reading everything (e.g. a missing interpreter);
            // its own output then explains why, so write errors are not fatal here.
            let _ = channel.data(input).await;
            let _ = channel.eof().await;
        }
        let mut output = Vec::new();
        let mut errors = Vec::new();
        let mut status = None;
        while let Some(message) = channel.wait().await {
            match message {
                russh::ChannelMsg::Data { data } => output.extend_from_slice(&data),
                russh::ChannelMsg::ExtendedData { data, .. } => errors.extend_from_slice(&data),
                russh::ChannelMsg::ExitStatus { exit_status } => status = Some(exit_status),
                russh::ChannelMsg::Close => break,
                _ => {}
            }
            if output.len() + errors.len() > 2 * 1024 * 1024 {
                return Err("tmux 输出超过限制".into());
            }
        }
        if status != Some(0) {
            return Err(format!(
                "tmux 操作失败：{}",
                String::from_utf8_lossy(&errors).trim()
            ));
        }
        Ok(String::from_utf8_lossy(&output).into_owned())
    })
    .await
    .map_err(|_| "tmux 操作超时，请刷新确认远端状态".to_string())
    .and_then(|r| r);
    let _ = channel.close().await;
    result
}
pub(crate) async fn execute_session(ssh: &SshState, local: &LocalState, id: &str, command: &str, timeout: Duration) -> Result<String, String> {
    #[cfg(not(target_os = "android"))]
    if id.starts_with("local-") { return crate::local_shell::execute(local, id, command, timeout).await; }
    #[cfg(target_os = "android")]
    let _ = local;
    let handle = ssh.get_handle(id).await.ok_or("终端连接已断开")?;
    execute_with_timeout(&handle, command, timeout).await
}
/// Run a command on an SSH session with `input` on its stdin. Local shells are not supported.
pub(crate) async fn execute_session_with_input(ssh: &SshState, id: &str, command: &str, input: &[u8], timeout: Duration) -> Result<String, String> {
    if id.starts_with("local-") { return Err("本地终端不支持".into()); }
    let handle = ssh.get_handle(id).await.ok_or("终端连接已断开")?;
    execute_with_input(handle.as_ref(), command, Some(input), timeout).await
}
fn parse_snapshot(text: &str) -> Result<Snapshot, String> {
    if text.trim() == "DSSH_TMUX_MISSING" {
        return Ok(Snapshot {
            installed: false,
            version: String::new(),
            sessions: vec![],
            panes: vec![],
        });
    }
    let mut section = "";
    let mut snapshot = Snapshot {
        installed: true,
        version: String::new(),
        sessions: vec![],
        panes: vec![],
    };
    for line in text.lines() {
        if line.starts_with("DSSH_TMUX_") {
            section = line;
            continue;
        }
        // tmux sanitizes control characters, so use a printable field separator.
        let c: Vec<_> = line.split(SEPARATOR).collect();
        match section {
            "DSSH_TMUX_VERSION" => snapshot.version = line.into(),
            "DSSH_TMUX_SESSIONS" if c.len() >= 5 && valid_id(c[0], '$') => {
                if let (Ok(windows), Ok(attached), Ok(created)) =
                    (c[2].parse(), c[3].parse(), c[4].parse())
                {
                    snapshot.sessions.push(TmuxSession {
                        id: c[0].into(),
                        name: c[1].into(),
                        order: c.get(5).and_then(|value| value.parse().ok()).unwrap_or_else(|| c[0][1..].parse().unwrap_or(0)),
                        group: c.get(6).unwrap_or(&"").to_string(),
                        alias: c.get(7..).unwrap_or_default().join(SEPARATOR),
                        windows,
                        attached,
                        created,
                    });
                }
            }
            "DSSH_TMUX_PANES"
                if c.len() == 11
                    && valid_id(c[0], '$')
                    && valid_id(c[1], '@')
                    && valid_id(c[5], '%') =>
            {
                if let (Ok(window_index), Ok(index)) = (c[2].parse(), c[6].parse()) {
                    snapshot.panes.push(TmuxPane {
                        session_id: c[0].into(),
                        window_id: c[1].into(),
                        window_index,
                        window_name: c[3].into(),
                        window_active: c[4] == "1",
                        id: c[5].into(),
                        index,
                        active: c[7] == "1",
                        command: c[8].into(),
                        path: c[9].into(),
                        zoomed: c[10] == "1",
                    });
                }
            }
            _ => {}
        }
    }
    if !snapshot.version.starts_with("tmux ") {
        return Err("无法读取 tmux 版本".into());
    }
    Ok(snapshot)
}
#[tauri::command]
pub async fn tmux_snapshot(
    ssh: State<'_, SshState>,
    local: State<'_, LocalState>,
    session_id: String,
) -> Result<Snapshot, String> {
    parse_snapshot(&execute_session(&ssh, &local, &session_id, &SNAPSHOT.replace("\\t", SEPARATOR), Duration::from_secs(12)).await?)
}
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Action {
    pub action: String,
    pub session: Option<Target>,
    pub target: Option<String>,
    pub name: Option<String>,
}
fn unzoom_guard(target: &str) -> String {
    format!("if [ \"$(tmux display-message -p -t {target} '#{{window_zoomed_flag}}')\" = 1 ]; then tmux resize-pane -Z -t {target} || exit 1; fi; ")
}
fn action_command(action: &Action) -> Result<String, String> {
    if action.action == "create-session" {
        return Ok(format!(
            "unset TMUX; tmux new-session -d -s {} -x 120 -y 36",
            name(action.name.as_deref())?
        ));
    }
    let session = action.session.as_ref().ok_or("请选择会话")?;
    if !valid_id(&session.id, '$') {
        return Err("无效的会话 ID".into());
    }
    let sid = quote(&session.id);
    let target = action.target.as_deref().unwrap_or("");
    let mut guard = if action.action == "duplicate-session" {
        format!("[ \"$(tmux display-message -p -t {sid} '#{{session_created}}' 2>/dev/null)\" = {} ] || {{ printf '原会话已不存在或已被替换，无法复制\\n' >&2; exit 1; }};", quote(&session.created.to_string()))
    } else {
        identity_guard(session)
    };
    let cmd = match action.action.as_str() {
        "swap-session" => {
            if !valid_id(target, '$') || target == session.id {
                return Err("无效的目标会话".into());
            }
            let other = Target {
                id: target.into(),
                created: action.name.as_deref().and_then(|value| value.parse().ok()).ok_or("无效的目标会话创建时间")?,
            };
            guard.push_str(&identity_guard(&other));
            let tid = quote(target);
            guard.push_str(&format!("[ \"$(tmux -u display-message -p -t {sid} '#{{@dssh_group}}')\" = \"$(tmux -u display-message -p -t {tid} '#{{@dssh_group}}')\" ] || {{ printf '会话分组已变化，请刷新后重试\\n' >&2; exit 1; }}; "));
            for (variable, id) in [("dssh_order_a", session.id.as_str()), ("dssh_order_b", target)] {
                guard.push_str(&format!("{variable}=$(tmux display-message -p -t {} '#{{@dssh_order}}') || exit 1; case \"${variable}\" in ''|*[!0-9]*) {variable}={} ;; esac; ", quote(id), &id[1..]));
            }
            format!("set-option -t {sid} @dssh_order \"$dssh_order_b\" && tmux set-option -t {tid} @dssh_order \"$dssh_order_a\"")
        }
        "set-group" => {
            let group = action.name.as_deref().unwrap_or("").trim();
            if group.chars().count() > 64 || group.chars().any(char::is_control) || group.contains(SEPARATOR) {
                return Err("分组最多 64 个字符，不能包含控制字符或 |DSSH-TMUX|".into());
            }
            format!("set-option -t {sid} @dssh_group {}", quote(group))
        }
        "set-alias" => {
            let alias = action.name.as_deref().unwrap_or("").trim();
            if alias.chars().count() > 64 || alias.chars().any(char::is_control) {
                return Err("别名最多 64 个字符，不能包含控制字符".into());
            }
            format!("set-option -t {sid} @dssh_alias {}", quote(alias))
        }
        "duplicate-session" => {
            let source_name = action.name.as_deref().ok_or("原会话名称缺失，无法复制")?;
            let base = name(Some(&format!("{} 副本", source_name.trim())))?;
            guard.push_str(&format!("dssh_tmux_path=$(tmux display-message -p -t {sid} '#{{pane_current_path}}' 2>/dev/null) || {{ printf '无法读取原会话活动窗格目录，无法复制\\n' >&2; exit 1; }}; [ -n \"$dssh_tmux_path\" ] || {{ printf '原会话活动窗格目录为空，无法复制\\n' >&2; exit 1; }}; dssh_tmux_base={base}; dssh_tmux_name=\"$dssh_tmux_base\"; dssh_tmux_index=2; while tmux has-session -t \"=$dssh_tmux_name\" 2>/dev/null; do dssh_tmux_name=\"$dssh_tmux_base $dssh_tmux_index\"; dssh_tmux_index=$((dssh_tmux_index + 1)); done; "));
            format!("new-session -d -s \"$dssh_tmux_name\" -c \"$dssh_tmux_path\" -x 120 -y 36")
        }
        "rename-session" => format!("rename-session -t {sid} {}", name(action.name.as_deref())?),
        "enable-mouse" => format!("set-option -t {sid} mouse on"),
        "kill-session" => {
            // tmux 3.4 may crash its server when the last session is killed while zoomed.
            // Restore only this session's zoomed windows before ending it.
            guard.push_str(&format!("tmux list-windows -t {sid} -F '#{{?window_zoomed_flag,#{{window_id}},}}' | while IFS= read -r window; do [ -z \"$window\" ] || tmux resize-pane -Z -t \"$window\" || exit 1; done || exit 1; "));
            format!("kill-session -t {sid}")
        }
        "new-window" => format!(
            "new-window -d -t {sid} -n {}",
            name(action.name.as_deref())?
        ),
        "select-window" | "rename-window" | "kill-window" => {
            if !valid_id(target, '@') {
                return Err("无效的窗口 ID".into());
            }
            // Window IDs can be linked into multiple sessions; use this session's exact window target.
            guard.push_str(&format!("tmux list-windows -t {sid} -F '#{{window_id}}' | grep -Fx -- {} >/dev/null || exit 1; ",quote(target)));
            let target = quote(&format!("{}:{}", session.id, target));
            if action.action == "kill-window" {
                guard.push_str(&unzoom_guard(&target));
            }
            match action.action.as_str() {
                "rename-window" => format!(
                    "rename-window -t {target} {}",
                    name(action.name.as_deref())?
                ),
                "select-window" => format!("select-window -t {target}"),
                _ => format!("kill-window -t {target}"),
            }
        }
        "split-horizontal" | "split-vertical" | "select-pane" | "zoom-pane" | "kill-pane"
        | "copy-mode" | "enable-passthrough" => {
            if !valid_id(target, '%') {
                return Err("无效的窗格 ID".into());
            }
            guard.push_str(&format!("tmux list-panes -s -t {sid} -F '#{{pane_id}}' | grep -Fx -- {} >/dev/null || exit 1; ",quote(target)));
            let target = quote(target);
            if action.action == "select-pane" || action.action == "copy-mode" {
                guard.push_str(&format!("window=$(tmux display-message -p -t {target} '#{{window_id}}') || exit 1; tmux select-window -t {}\"$window\" || exit 1; tmux select-pane -t {target} || exit 1; ", quote(&format!("{}:", session.id))));
            }
            if action.action == "kill-pane" {
                guard.push_str(&unzoom_guard(&target));
            }
            match action.action.as_str() {
                "split-horizontal" => format!("split-window -d -h -t {target}"),
                "split-vertical" => format!("split-window -d -v -t {target}"),
                "select-pane" => format!("select-pane -t {target}"),
                "copy-mode" => format!("copy-mode -t {target}"),
                "enable-passthrough" => format!("set-option -p -t {target} allow-passthrough on"),
                "zoom-pane" => format!("resize-pane -Z -t {target}"),
                _ => format!("kill-pane -t {target}"),
            }
        }
        _ => return Err("不支持的 tmux 操作".into()),
    };
    Ok(format!("unset TMUX; {guard} tmux {cmd}"))
}
#[tauri::command]
pub async fn tmux_action(
    ssh: State<'_, SshState>,
    local: State<'_, LocalState>,
    session_id: String,
    request: Action,
) -> Result<(), String> {
    let command = action_command(&request)?;
    execute_session(&ssh, &local, &session_id, &command, Duration::from_secs(12)).await.map(|_| ())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn escapes_shell_names() {
        assert_eq!(quote("a'b; $(id)"), "'a'\"'\"'b; $(id)'");
        assert!(name(Some("bad\nname")).is_err());
    }
    #[test]
    fn aliases_validate_input_and_preserve_session_identity() {
        let mut action = Action {
            action: "set-alias".into(),
            session: Some(Target { id: "$0".into(), created: 123 }),
            target: None,
            name: Some("开发: v1.0 ' $(id)".into()),
        };
        let command = action_command(&action).unwrap();
        assert!(command.contains("session_created"));
        assert!(command.contains(&format!("set-option -t '$0' @dssh_alias {}", quote(action.name.as_deref().unwrap()))));
        action.name = Some("bad\nvalue".into());
        assert!(action_command(&action).is_err());
        action.name = Some("a".repeat(65));
        assert!(action_command(&action).is_err());
        action.name = Some(String::new());
        assert!(action_command(&action).unwrap().ends_with("@dssh_alias ''"));
    }
    #[cfg(unix)]
    #[test]
    fn duplicate_session_uses_active_pane_directory_and_unique_quoted_names() {
        let source_name = "work 'quoted'";
        let source_path = "/tmp/a b/'single' and \"double\"";
        let action = Action {
            action: "duplicate-session".into(),
            session: Some(Target { id: "$0".into(), created: 123 }),
            target: None,
            name: Some(source_name.into()),
        };
        let command = action_command(&action).unwrap();
        assert!(command.contains("'#{pane_current_path}'"));
        assert!(command.contains("-c \"$dssh_tmux_path\""));
        assert!(action_command(&Action { name: Some("bad.name".into()), ..action }).is_err());
        let script = format!(
            "fake_path={}; existing_name={}; tmux() {{ if [ \"$1\" = display-message ]; then case \"$5\" in '#{{session_created}}') printf '123\\n' ;; '#{{pane_current_path}}') printf '%s\\n' \"$fake_path\" ;; esac; return 0; fi; if [ \"$1\" = has-session ]; then [ \"${{3#=}}\" = \"$existing_name\" ]; return; fi; if [ \"$1\" = new-session ]; then printf '%s\\n' \"$@\"; return 0; fi; printf 'unexpected tmux call\\n' >&2; return 64; }}; {}",
            quote(source_path),
            quote(&format!("{source_name} 副本")),
            command,
        );
        let output = std::process::Command::new("sh")
            .args(["-c", &script])
            .output()
            .unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        let lines: Vec<_> = String::from_utf8(output.stdout).unwrap().lines().map(str::to_owned).collect();
        assert_eq!(lines, [
            "new-session", "-d", "-s", "work 'quoted' 副本 2", "-c",
            source_path, "-x", "120", "-y", "36",
        ]);
    }
    #[test]
    fn rejects_invalid_targets() {
        let target = Target {
            id: "$0;touch /tmp/bad".into(),
            created: 1,
        };
        assert!(attach_command(&target).is_err());
    }
    #[test]
    fn attach_preserves_other_clients_and_checks_identity() {
        let cmd = attach_command(&Target {
            id: "$1".into(),
            created: 42,
        })
        .unwrap();
        assert!(cmd.contains("session_created"));
        assert!(cmd.contains("attach-session -t '$1'"));
        assert!(!cmd.contains("attach-session -d"));
        assert!(cmd.ends_with("tmux $(tmux -Thyperlinks -V >/dev/null 2>&1 && printf %s -Thyperlinks) attach-session -t '$1'"));
        // validate_attach_command splits on this marker, also in the member form.
        let target = Target { id: "$1".into(), created: 42 };
        for workdir in [None, Some("/repo")] {
            let full = match workdir {
                Some(root) => crate::collaboration::member_attach_command(&target, root).unwrap(),
                None => cmd.clone(),
            };
            assert_eq!(full.matches("; exec env ").count(), 1);
            let check = validate_attach_command(&target, workdir).unwrap();
            assert!(check.ends_with("; true") && !check.contains("attach-session") && !check.contains("hyperlinks"));
        }
    }
    #[cfg(unix)]
    #[test]
    fn attach_asks_for_hyperlinks_only_where_tmux_knows_the_option() {
        use std::os::unix::fs::PermissionsExt;
        let command = attach_command(&Target { id: "$1".into(), created: 42 }).unwrap();
        // `exec env` needs an executable, so the fake tmux is a script on PATH.
        let directory = std::env::temp_dir().join(format!("dssh-fake-tmux-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        let fake = directory.join("tmux");
        std::fs::write(&fake, r#"#!/bin/sh
case "$1 $2" in
  "display-message "*) echo 42 ;;
  "set-option "*) ;;
  "-Thyperlinks -V") [ "$FAKE_TMUX_HAS_T" = 1 ] || { echo 'unknown option' >&2; exit 1; }; echo 'tmux 3.4' ;;
  *) printf '%s\n' "$@" ;;
esac
"#).unwrap();
        std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();
        let path = format!("{}:{}", directory.display(), std::env::var("PATH").unwrap());
        for (has_option, expected) in [
            ("1", &["-Thyperlinks", "attach-session", "-t", "$1"][..]),
            ("0", &["attach-session", "-t", "$1"][..]),
        ] {
            let output = std::process::Command::new("sh")
                .args(["-c", &command])
                .env("PATH", &path)
                .env("FAKE_TMUX_HAS_T", has_option)
                .output()
                .unwrap();
            assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
            let arguments = String::from_utf8(output.stdout).unwrap();
            assert_eq!(arguments.lines().collect::<Vec<_>>(), expected);
        }
        std::fs::remove_dir_all(&directory).unwrap();
    }
    #[test]
    fn parses_sessions_and_panes() {
        let s=parse_snapshot(&"DSSH_TMUX_VERSION\ntmux 3.4\nDSSH_TMUX_SESSIONS\n$0\twork\t1\t0\t123\nDSSH_TMUX_PANES\n$0\t@0\t0\teditor\t1\t%0\t0\t1\tnvim\t/home/user\t0\n".replace("\t", SEPARATOR)).unwrap();
        assert_eq!(s.sessions[0].created, 123);
        assert_eq!(s.panes[0].command, "nvim");
    }
    #[test]
    fn empty_and_missing_servers_are_distinct() {
        assert!(!parse_snapshot("DSSH_TMUX_MISSING\n").unwrap().installed);
        assert!(parse_snapshot(
            "DSSH_TMUX_VERSION\ntmux 3.4\nDSSH_TMUX_SESSIONS\nDSSH_TMUX_PANES\n"
        )
        .unwrap()
        .sessions
        .is_empty());
        assert!(parse_snapshot("garbage").is_err());
    }
    #[test]
    fn requires_scope_and_whitelisted_action() {
        let mut a = Action {
            action: "kill-pane".into(),
            session: Some(Target {
                id: "$0".into(),
                created: 1,
            }),
            target: Some("%3".into()),
            name: None,
        };
        assert!(action_command(&a).unwrap().contains("list-panes -s"));
        a.action = "kill-server".into();
        assert!(action_command(&a).is_err());
    }
}

#[cfg(all(test, target_os = "windows"))]
mod live_tests {
    use super::*;
    use std::process::Command;
    struct Sandbox(String);
    impl Sandbox {
        fn run(&self, command: &str) -> Result<String, String> {
            // Model zsh's read-only `status` parameter so the lifecycle test
            // catches shell-variable collisions even when WSL uses POSIX sh.
            let script = format!(
                "readonly status=0; tmux() {{ command tmux -f /dev/null -L {} \"$@\"; }}; {}",
                quote(&self.0),
                command
            );
            use std::io::Write;
            use std::process::Stdio;
            let mut child = Command::new("wsl")
                .args(["-d", "Ubuntu", "--", "sh", "-s"])
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .map_err(|e| e.to_string())?;
            child
                .stdin
                .take()
                .unwrap()
                .write_all(script.as_bytes())
                .map_err(|e| e.to_string())?;
            let out = child.wait_with_output().map_err(|e| e.to_string())?;
            if !out.status.success() {
                return Err(String::from_utf8_lossy(&out.stderr).into_owned());
            }
            if !out.stderr.is_empty() {
                eprintln!("WSL stderr: {}", String::from_utf8_lossy(&out.stderr));
            }
            Ok(String::from_utf8_lossy(&out.stdout).into_owned())
        }
        fn snapshot(&self) -> Snapshot {
            {
                let raw = self.run(&SNAPSHOT.replace("\\t", SEPARATOR)).unwrap();
                parse_snapshot(&raw).unwrap_or_else(|e| panic!("{e}: {raw:?}"))
            }
        }
    }
    impl Drop for Sandbox {
        fn drop(&mut self) {
            let _ = self.run("tmux kill-server");
        }
    }
    #[test]
    #[ignore = "requires WSL Ubuntu with tmux; uses an isolated socket"]
    fn tmux_live_session_window_pane_lifecycle() {
        let sandbox = Sandbox(format!(
            "dssh-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        assert!(sandbox.snapshot().sessions.is_empty());
        let mut action = Action {
            action: "create-session".into(),
            session: None,
            target: None,
            name: Some("test space ' quote".into()),
        };
        sandbox.run(&action_command(&action).unwrap()).unwrap();
        let snapshot = sandbox.snapshot();
        assert_eq!(snapshot.sessions.len(), 1);
        let session = &snapshot.sessions[0];
        action.session = Some(Target {
            id: session.id.clone(),
            created: session.created,
        });
        action.action = "set-alias".into();
        action.name = Some("中文项目: v1.0 ' $(id) |DSSH-TMUX|".into());
        sandbox.run(&action_command(&action).unwrap()).unwrap();
        // Each run opens a separate shell, like another SSH exec connection.
        assert_eq!(sandbox.snapshot().sessions[0].alias, action.name.as_ref().unwrap().as_str());
        assert_eq!(sandbox.snapshot().sessions[0].name, session.name);
        let alias = action.name.clone().unwrap();
        action.action = "set-group".into();
        action.name = Some("协作项目 ' $(id)".into());
        sandbox.run(&action_command(&action).unwrap()).unwrap();
        assert_eq!(sandbox.snapshot().sessions[0].group, action.name.as_ref().unwrap().as_str());
        assert_eq!(sandbox.snapshot().sessions[0].alias, alias);
        action.name = Some("bad\nname".into());
        assert!(action_command(&action).is_err());
        action.name = Some(SEPARATOR.into());
        assert!(action_command(&action).is_err());
        action.name = Some("a".repeat(65));
        assert!(action_command(&action).is_err());
        action.name = Some(String::new());
        sandbox.run(&action_command(&action).unwrap()).unwrap();
        assert_eq!(sandbox.snapshot().sessions[0].group, "");
        assert_eq!(sandbox.snapshot().sessions[0].alias, alias);
        action.action = "set-alias".into();
        action.name = Some(String::new());
        sandbox.run(&action_command(&action).unwrap()).unwrap();
        assert_eq!(sandbox.snapshot().sessions[0].alias, "");
        sandbox.run("tmux new-session -d -s swap-test").unwrap();
        let before_swap = sandbox.snapshot();
        let other = before_swap.sessions.iter().find(|s| s.id != session.id).unwrap();
        action.action = "swap-session".into();
        action.target = Some(other.id.clone());
        action.name = Some(other.created.to_string());
        sandbox.run(&action_command(&action).unwrap()).unwrap();
        let after_swap = sandbox.snapshot();
        assert_eq!(after_swap.sessions.iter().find(|s| s.id == session.id).unwrap().order, other.order);
        assert_eq!(after_swap.sessions.iter().find(|s| s.id == other.id).unwrap().order, before_swap.sessions.iter().find(|s| s.id == session.id).unwrap().order);
        action.name = Some((other.created + 1).to_string());
        assert!(sandbox.run(&action_command(&action).unwrap()).is_err());
        sandbox.run(&format!("tmux kill-session -t {}", quote(&other.id))).unwrap();
        action.target = None;
        action.action = "new-window".into();
        action.name = Some("editor".into());
        sandbox.run(&action_command(&action).unwrap()).unwrap();
        let snapshot2 = sandbox.snapshot();
        assert_eq!(snapshot2.sessions[0].windows, 2);
        let pane = snapshot2
            .panes
            .iter()
            .find(|p| p.window_name == "editor")
            .unwrap();
        action.target = Some(pane.window_id.clone());
        action.action = "select-window".into();
        sandbox.run(&action_command(&action).unwrap()).unwrap();
        assert!(sandbox
            .snapshot()
            .panes
            .iter()
            .any(|p| p.window_name == "editor" && p.window_active));
        action.target = Some(pane.id.clone());
        action.action = "split-horizontal".into();
        sandbox.run(&action_command(&action).unwrap()).unwrap();
        assert_eq!(sandbox.snapshot().panes.len(), 3);
        action.action = "zoom-pane".into();
        sandbox.run(&action_command(&action).unwrap()).unwrap();
        assert!(sandbox.snapshot().panes.iter().any(|p| p.zoomed));
        action.target = Some(snapshot.panes[0].id.clone());
        action.action = "select-pane".into();
        sandbox.run(&action_command(&action).unwrap()).unwrap();
        assert!(sandbox
            .snapshot()
            .panes
            .iter()
            .any(|p| p.id == snapshot.panes[0].id && p.window_active && p.active));
        action.action = "enable-mouse".into();
        sandbox.run(&action_command(&action).unwrap()).unwrap();
        action.action = "enable-passthrough".into();
        sandbox.run(&action_command(&action).unwrap()).unwrap();
        action.action = "rename-session".into();
        action.name = Some("renamed".into());
        sandbox.run(&action_command(&action).unwrap()).unwrap();
        assert_eq!(sandbox.snapshot().sessions[0].name, "renamed");
        let wrong = Target {
            id: session.id.clone(),
            created: session.created + 1,
        };
        assert!(sandbox
            .run(&format!("{} true", identity_guard(&wrong)))
            .is_err());
        action.action = "kill-session".into();
        sandbox.run(&action_command(&action).unwrap()).unwrap();
        assert!(sandbox.snapshot().sessions.is_empty());
    }
}

/// Explicit user action: fetch the latest buffer from this SSH user's default tmux server.
#[tauri::command]
pub async fn tmux_copy_buffer(ssh: State<'_, SshState>, local: State<'_, LocalState>, session_id: String) -> Result<String, String> {
    execute_session(&ssh, &local, &session_id, "unset TMUX; tmux save-buffer -", Duration::from_secs(12)).await.map_err(|_| "未能读取 tmux 复制内容，请先在 tmux 中选择并复制文字".into())
}

/// Check the same incarnation/worktree before signalling a reconnect is ready.
/// The actual attach command repeats these guards to cover changes after probing.
pub(crate) fn validate_attach_command(target:&Target,workdir:Option<&str>)->Result<String,String>{
    let command=match workdir {Some(root)=>crate::collaboration::member_attach_command(target,root)?,None=>attach_command(target)?};
    let (guard,_)=command.rsplit_once("; exec env ").ok_or("Invalid attach command")?;
    Ok(format!("{guard}; true"))
}

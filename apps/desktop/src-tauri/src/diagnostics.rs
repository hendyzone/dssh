use std::{fs, io::Write, path::Path, sync::Mutex};
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

static LOG_LOCK: Mutex<()> = Mutex::new(());
const LIMIT: u64 = 1024 * 1024;

/// JS error handlers cannot run after a native WebView2 renderer crash.
#[cfg(windows)]
pub fn watch_webview_process(app: &tauri::AppHandle) {
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::*,
        ProcessFailedEventHandler,
    };
    use windows_core::Interface;
    use std::sync::{Arc, atomic::{AtomicBool, Ordering}};
    let Some(window) = app.get_webview_window("main") else { return };
    let browser_args = app.config().app.windows.iter()
        .find(|window| window.label == "main")
        .and_then(|window| window.additional_browser_args.as_deref())
        .unwrap_or("default");
    let _ = record(app, "webview_configuration", browser_args, "");
    let handle = app.clone();
    let recovery_pending = Arc::new(AtomicBool::new(false));
    let result = window.with_webview(move |webview| {
        let event_app = handle.clone();
        let registration = unsafe {
            webview.controller().CoreWebView2().and_then(|view| {
                let mut token = 0;
                view.add_ProcessFailed(
                    &ProcessFailedEventHandler::create(Box::new(move |_, args| {
                        let mut details = String::from("WebView2 process failed");
                        let mut renderer_exited = false;
                        if let Some(args) = args {
                            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                            if args.ProcessFailedKind(&mut kind).is_ok() {
                                details.push_str(&format!("; kind={}", kind.0));
                                renderer_exited = kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED;
                            }
                            if let Ok(extra) = args.cast::<ICoreWebView2ProcessFailedEventArgs2>() {
                                let mut reason = COREWEBVIEW2_PROCESS_FAILED_REASON::default();
                                let mut exit_code = 0;
                                if extra.Reason(&mut reason).is_ok() {
                                    details.push_str(&format!("; reason={}", reason.0));
                                }
                                if extra.ExitCode(&mut exit_code).is_ok() {
                                    details.push_str(&format!("; exit_code=0x{:08X}", exit_code as u32));
                                }
                            }
                        }
                        let _ = record(&event_app, "webview_process_failed", &details, "");
                        // A crashed renderer cannot run React error handling. Ask from
                        // the native host, and keep existing SSH sessions until accepted.
                        if renderer_exited && !recovery_pending.swap(true, Ordering::SeqCst) {
                            let recovery_app = event_app.clone();
                            let pending = recovery_pending.clone();
                            event_app.dialog()
                                .message("终端界面进程已崩溃，诊断日志已记录。重启将关闭当前 SSH 连接；远端 tmux 会话可在重连后恢复，普通会话可能丢失。是否重启应用？")
                                .title("dssh 界面崩溃")
                                .kind(tauri_plugin_dialog::MessageDialogKind::Error)
                                .buttons(tauri_plugin_dialog::MessageDialogButtons::OkCancelCustom("重启应用".into(), "暂不重启".into()))
                                .show(move |restart| {
                                    let _ = record(&recovery_app, "webview_recovery", if restart { "restart accepted" } else { "restart declined" }, "");
                                    if restart {
                                        recovery_app.restart();
                                    }
                                    pending.store(false, Ordering::SeqCst);
                                });
                        }
                        Ok(())
                    })),
                    &mut token,
                )
            })
        };
        if let Err(error) = registration {
            let _ = record(&handle, "webview_monitor_error", &error.to_string(), "");
        }
    });
    if let Err(error) = result {
        let _ = record(app, "webview_monitor_error", &error.to_string(), "");
    }
}

pub fn record(app: &tauri::AppHandle, kind: &str, message: &str, stack: &str) -> Result<(), String> {
    let dir = app.path().app_log_dir().map_err(|e| e.to_string())?;
    let _guard = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join("desktop.log");
    if fs::metadata(&path).is_ok_and(|m| m.len() >= LIMIT) {
        let previous = dir.join("desktop.previous.log");
        if previous.exists() { fs::remove_file(&previous).map_err(|e| e.to_string())?; }
        fs::rename(&path, previous).map_err(|e| e.to_string())?;
    }
    let entry = serde_json::json!({
        "time": std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis(),
        "version": env!("CARGO_PKG_VERSION"), "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH, "kind": kind,
        "message": message.chars().take(4000).collect::<String>(),
        "stack": stack.chars().take(8000).collect::<String>(),
    });
    let mut file = fs::OpenOptions::new().create(true).append(true).open(path).map_err(|e| e.to_string())?;
    writeln!(file, "{entry}").map_err(|e| e.to_string())
}

fn truncate_tail_lines(text: &str, max_bytes: usize) -> &str {
    if text.len() <= max_bytes {
        return text;
    }
    if max_bytes == 0 {
        return "";
    }
    let mut start = text.len() - max_bytes;
    while start < text.len() && !text.is_char_boundary(start) {
        start += 1;
    }
    if start > 0 && text.as_bytes()[start - 1] != b'\n' {
        if let Some(pos) = text[start..].find('\n') {
            let aligned = start + pos + 1;
            if aligned < text.len() {
                return &text[aligned..];
            }
        }
    }
    &text[start..]
}

pub fn read_recent_from_dir(dir: &Path, max_bytes: usize) -> Result<String, String> {
    let mut combined = String::new();
    for name in ["desktop.previous.log", "desktop.log"] {
        match fs::read_to_string(dir.join(name)) {
            Ok(log) => {
                if !combined.is_empty() && !combined.ends_with('\n') && !log.is_empty() {
                    combined.push('\n');
                }
                combined.push_str(&log);
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.to_string()),
        }
    }
    if combined.trim().is_empty() {
        return Ok("暂无诊断日志记录".to_string());
    }
    let header = format!(
        "dssh v{} ({}/{}) diagnostics\n",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS,
        std::env::consts::ARCH
    );
    let body = truncate_tail_lines(&combined, max_bytes);
    Ok(format!("{header}{body}"))
}

pub fn read_recent(app: &tauri::AppHandle, max_bytes: usize) -> Result<String, String> {
    let dir = app.path().app_log_dir().map_err(|e| e.to_string())?;
    let _guard = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    read_recent_from_dir(&dir, max_bytes)
}

#[tauri::command]
pub fn diagnostics_read(app: tauri::AppHandle) -> Result<String, String> {
    read_recent(&app, 32 * 1024)
}

fn export(app: &tauri::AppHandle, destination: &Path) -> Result<(), String> {
    let dir = app.path().app_log_dir().map_err(|e| e.to_string())?;
    let _guard = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut contents = String::from("dssh diagnostics (timestamps: Unix milliseconds)\n");
    for name in ["desktop.previous.log", "desktop.log"] {
        match fs::read_to_string(dir.join(name)) {
            Ok(log) => { contents.push_str(&format!("\n--- {name} ---\n")); contents.push_str(&log); }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.to_string()),
        }
    }
    fs::write(destination, contents).map_err(|e| e.to_string())
}

pub fn export_dialog(app: &tauri::AppHandle) {
    let handle = app.clone();
    app.dialog().file().set_file_name("dssh-diagnostics.log").save_file(move |file| {
        let Some(file) = file else { return };
        let result = file.into_path().map_err(|e| e.to_string()).and_then(|path| export(&handle, &path));
        let message = match result { Ok(()) => "诊断日志已导出，可用于问题排查。".to_owned(), Err(error) => format!("导出失败：{error}") };
        handle.dialog().message(message).title("导出诊断日志").show(|_| {});
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDir(std::path::PathBuf);

    impl TempDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "dssh-diag-test-{:032x}",
                rand::random::<u128>()
            ));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn empty_directory_returns_no_records_message() {
        let dir = TempDir::new();
        assert_eq!(read_recent_from_dir(&dir.0, 32 * 1024).unwrap(), "暂无诊断日志记录");
        fs::write(dir.0.join("desktop.log"), "   \n").unwrap();
        assert_eq!(read_recent_from_dir(&dir.0, 32 * 1024).unwrap(), "暂无诊断日志记录");
    }

    #[test]
    fn combines_previous_and_current_logs_with_metadata_header() {
        let dir = TempDir::new();
        fs::write(dir.0.join("desktop.previous.log"), "{\"kind\":\"startup\",\"message\":\"prev\"}\n").unwrap();
        fs::write(dir.0.join("desktop.log"), "{\"kind\":\"ssh\",\"message\":\"curr\"}\n").unwrap();
        let output = read_recent_from_dir(&dir.0, 32 * 1024).unwrap();
        let expected_header = format!(
            "dssh v{} ({}/{}) diagnostics\n",
            env!("CARGO_PKG_VERSION"),
            std::env::consts::OS,
            std::env::consts::ARCH
        );
        assert!(output.starts_with(&expected_header));
        let prev_idx = output.find("\"prev\"").unwrap();
        let curr_idx = output.find("\"curr\"").unwrap();
        assert!(prev_idx < curr_idx);
    }

    #[test]
    fn truncates_to_line_boundary_without_splitting_utf8() {
        let dir = TempDir::new();
        let line1 = "{\"msg\":\"第一条中文日志\"}\n";
        let line2 = "{\"msg\":\"第二条中文日志\"}\n";
        let line3 = "{\"msg\":\"第三条中文日志\"}\n";
        let all = format!("{line1}{line2}{line3}");
        fs::write(dir.0.join("desktop.log"), &all).unwrap();

        // Pick a byte budget that lands mid-line and mid-UTF-8 character inside line2.
        let max_bytes = line3.len() + 7;
        let output = read_recent_from_dir(&dir.0, max_bytes).unwrap();
        let body = output.split_once('\n').unwrap().1;
        assert_eq!(body, line3);
        assert!(body.len() <= max_bytes);

        // When a single line exceeds max_bytes, UTF-8 boundary must still be respected.
        let single_long = format!("前缀{}\n", "汉".repeat(20));
        fs::write(dir.0.join("desktop.log"), &single_long).unwrap();
        let long_out = read_recent_from_dir(&dir.0, 17).unwrap();
        let long_body = long_out.split_once('\n').unwrap().1;
        assert!(long_body.len() <= 17);
        assert!(!long_body.is_empty());
    }
}

mod commands;
mod credentials;
#[cfg(any(target_os = "android", test))]
mod android_updates;
#[cfg(target_os = "android")]
mod local_shell {
    // Shared commands always receive this state. Android has only remote sessions.
    #[derive(Default)]
    pub struct LocalState;
}
#[cfg(not(target_os = "android"))]
mod local_shell;
mod collaboration;
mod taskboard;
mod quota;
mod claude;
mod ai;
mod diagnostics;
mod forward;
mod monitor;
#[cfg(not(target_os = "android"))]
mod preview;
#[cfg(not(target_os = "android"))]
mod office;
#[cfg(not(target_os = "android"))]
mod team_window;
#[cfg(not(target_os = "android"))]
mod tab_windows;
mod servers;
mod sftp;
mod sftp_tree;
mod ssh;
mod sync;
mod tmux;
mod tmux_program_status;
mod team_service;
mod workspace;
#[cfg(not(target_os = "android"))]
mod vscode;
#[cfg(not(target_os = "android"))]
mod updater;

use tauri::Manager;

fn install_command_handler<R: tauri::Runtime, F>(builder: tauri::Builder<R>, dispatch: F) -> tauri::Builder<R>
where F: Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static {
    builder.invoke_handler(move |invoke| {
        #[cfg(target_os = "android")]
        if invoke.message.webview_ref().label() != "main" {
            invoke.resolver.reject("Command is not available in this window");
            return true;
        }
        #[cfg(not(target_os = "android"))]
        if !office::command_allowed(invoke.message.webview_ref().label(), invoke.message.command()) {
            invoke.resolver.reject("Command is not available in this window");
            return true;
        }
        #[cfg(not(target_os = "android"))]
        if invoke.message.webview_ref().label().starts_with("detached-") {
            let app = invoke.message.webview_ref().app_handle();
            let permitted = match (app.try_state::<tab_windows::TabWindows>(), invoke.message.payload()) {
                (Some(state), tauri::ipc::InvokeBody::Json(args)) => tab_windows::allowed(&state, invoke.message.webview_ref().label(), invoke.message.command(), args),
                _ => false,
            };
            if !permitted { invoke.resolver.reject("Detached window target is not permitted"); return true; }
        }
        dispatch(invoke)
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init());
    #[cfg(not(target_os = "android"))]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init());
    #[cfg(target_os = "android")]
    let builder = builder
        .plugin(android_updates::plugin())
        .plugin(tauri_plugin_barcode_scanner::init());
    let builder = builder
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let _ = diagnostics::record(app.handle(), "startup", "Tauri application started", "");
            #[cfg(windows)]
            diagnostics::watch_webview_process(app.handle());
            #[cfg(target_os = "android")]
            credentials::initialize(app.handle())?;
            app.manage(ssh::SshState::default());
            app.manage(local_shell::LocalState::default());
            #[cfg(not(target_os = "android"))]
            {
                app.manage(preview::PreviewState::default());
                app.manage(office::OfficeState::default());
                app.manage(team_window::TeamState::default());
                app.manage(tab_windows::TabWindows::default());
                if let Some(main)=app.get_webview_window("main") {tab_windows::observe_native_drag(&main);}
            }
            app.manage(monitor::MonitorState::default());
            app.manage(forward::ForwardState::default());
            app.manage(team_service::initialize(app.handle()).map_err(std::io::Error::other)?);
            #[cfg(not(target_os = "android"))]
            {
                use tauri::menu::{Menu, MenuItem, Submenu};
                let devtools = MenuItem::with_id(app, "devtools", "开发者工具", true, Some("F12"))?;
                let logs = MenuItem::with_id(app, "diagnostics", "诊断日志位置", true, None::<&str>)?;
                let export = MenuItem::with_id(app, "export-diagnostics", "导出诊断日志", true, None::<&str>)?;
                let view = Submenu::with_items(app, "视图", true, &[&devtools, &export, &logs])?;
                // Keep native edit/application menus (especially macOS copy/paste).
                let menu = Menu::default(app.handle())?;
                menu.append(&view)?;
                app.set_menu(menu)?;
                // Desktop menu strips clash with the themed workspace on Linux too.
                #[cfg(any(windows, target_os = "linux"))]
                for window in app.webview_windows().values() {
                    window.hide_menu()?;
                    #[cfg(target_os = "linux")]
                    if window.label() == "main" { window.set_decorations(false)?; }
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            #[cfg(not(target_os = "android"))]
            {
                office::window_event(window, event);
                team_window::window_event(window, event);
                tab_windows::window_event(window, event);
            }
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                #[cfg(not(target_os = "android"))]
                window.state::<local_shell::LocalState>().shutdown();
                let service = window.state::<team_service::TeamService>().inner().clone();
                tauri::async_runtime::spawn(async move { service.shutdown().await; });
            }
        });
    #[cfg(not(target_os = "android"))]
    let builder = builder.on_menu_event(|app, event| {
            if let Some(window) = app.get_webview_window("main") {
                match event.id().as_ref() {
                    "devtools" => window.open_devtools(),
                    "export-diagnostics" => diagnostics::export_dialog(app),
                    "diagnostics" => {
                        use tauri_plugin_dialog::DialogExt;
                        if let Ok(path) = app.path().app_log_dir() {
                            app.dialog().message(format!("界面异常日志：{}", path.join("desktop.log").display()))
                                .title("诊断日志位置").show(|_| {});
                        }
                    }
                    _ => {}
                }
            }
        });
    install_command_handler(builder, tauri::generate_handler![
            #[cfg(target_os = "android")]
            android_updates::android_check_update,
            #[cfg(target_os = "android")]
            android_updates::android_update_action,
            team_service::team_service_configure,
            team_service::team_service_subscribe,
            team_service::team_service_status,
            team_service::team_service_read,
            team_service::team_service_set_enabled,
            team_service::sync_config::team_service_projects,
            team_service::rest::team_service_member_patch,
            team_service::rest::team_service_members_put,
            team_service::rest::team_service_member_delete,
            team_service::rest::team_service_refresh,
            team_service::ai::team_service_ai_refresh,
            team_service::ai::team_service_capabilities,
            #[cfg(not(target_os = "android"))]
            tab_windows::tab_snapshot,
            #[cfg(not(target_os = "android"))]
            tab_windows::tab_main_mount,
            #[cfg(not(target_os = "android"))]
            tab_windows::tab_restore_preview,
            #[cfg(not(target_os = "android"))]
            tab_windows::tab_open,
            #[cfg(not(target_os = "android"))]
            tab_windows::tab_connect,
            #[cfg(not(target_os = "android"))]
            tab_windows::tab_ready,
            #[cfg(not(target_os = "android"))]
            tab_windows::tab_return,
            #[cfg(not(target_os = "android"))]
            tab_windows::tab_failed,
            #[cfg(not(target_os = "android"))]
            tab_windows::tab_quit,
            #[cfg(not(target_os = "android"))]
            tab_windows::tab_drag_end,
            #[cfg(not(target_os = "android"))]
            tab_windows::tab_drop_zone,
            #[cfg(not(target_os = "android"))]
            office::open_office_window,
            #[cfg(not(target_os = "android"))]
            office::office_publish_snapshot,
            #[cfg(not(target_os = "android"))]
            office::office_request_snapshot,
            #[cfg(not(target_os = "android"))]
            office::office_main_visibility,
            #[cfg(not(target_os = "android"))]
            office::office_window_exists,
            #[cfg(not(target_os = "android"))]
            team_window::open_team_window,
            #[cfg(not(target_os = "android"))]
            team_window::team_publish_snapshot,
            #[cfg(not(target_os = "android"))]
            team_window::team_request_snapshot,
            #[cfg(not(target_os = "android"))]
            team_window::team_window_exists,
            #[cfg(not(target_os = "android"))]
            team_window::team_window_action,
            #[cfg(not(target_os = "android"))]
            local_shell::local_connect,
            #[cfg(not(target_os = "android"))]
            local_shell::local_start,
            #[cfg(not(target_os = "android"))]
            local_shell::local_write,
            #[cfg(not(target_os = "android"))]
            local_shell::local_resize,
            #[cfg(not(target_os = "android"))]
            local_shell::local_disconnect,
            collaboration::collaboration_request,
            collaboration::collaboration_worktree,
            collaboration::collaboration_export_guide,
            taskboard::taskboard_get,
            taskboard::taskboard_open,
            quota::quota_fetch,
            quota::quota_fetch_saved,
            claude::claude_status,
            ai::ai_status,
            ai::ai_setup,
            #[cfg(not(target_os = "android"))]
            commands::desktop_devtools,
            commands::desktop_report_error,
            diagnostics::diagnostics_read,
            #[cfg(not(target_os = "android"))]
            commands::desktop_restart,
            #[cfg(not(target_os = "android"))]
            commands::list_ssh_keys,
            #[cfg(not(target_os = "android"))]
            updater::updater_install_mode,
            workspace::workspace_changes,
            workspace::workspace_diff,
            #[cfg(not(target_os = "android"))]
            vscode::vscode_open,
            ssh::ssh_connect,
            ssh::ssh_diagnose,
            ssh::ssh_live_connections,
            ssh::ssh_start,
            tmux::tmux_snapshot,
            tmux_program_status::tmux_program_status,
            tmux::tmux_action,
            tmux::tmux_copy_buffer,
            ssh::ssh_write,
            ssh::ssh_resize,
            ssh::ssh_disconnect,
            servers::servers_list,
            servers::servers_import_private_key,
            servers::servers_read_imported_key,
            servers::servers_move,
            servers::servers_rename_folder,
            servers::servers_auto_group,
            servers::servers_upsert,
            servers::servers_delete,
            servers::servers_clone,
            #[cfg(not(target_os = "android"))]
            sync::sync_test,
            #[cfg(not(target_os = "android"))]
            sync::sync_upload,
            #[cfg(not(target_os = "android"))]
            sync::sync_download,
            #[cfg(not(target_os = "android"))]
            sync::pairing::sync_pairing_ready,
            #[cfg(not(target_os = "android"))]
            sync::pairing::sync_pairing_code,
            #[cfg(target_os = "android")]
            sync::mobile::mobile_sync_configured,
            #[cfg(target_os = "android")]
            sync::mobile::mobile_sync_import,
            #[cfg(target_os = "android")]
            sync::mobile::mobile_sync_download,
            #[cfg(target_os = "android")]
            sync::mobile::mobile_sync_upload,
            #[cfg(not(target_os = "android"))]
            preview::open_image_preview,
            #[cfg(not(target_os = "android"))]
            preview::take_pending_image,
            monitor::monitor_start,
            monitor::monitor_stop,
            sftp::sftp_list,
            sftp::sftp_home,
            sftp::sftp_clipboard_image,
            sftp::clipboard_file_paths,
            sftp::sftp_clipboard_upload,
            sftp::sftp_clipboard_file,
            sftp::sftp_read_text,
            sftp::sftp_read_image,
            sftp::sftp_save_text,
            #[cfg(not(target_os = "android"))]
            sftp::sftp_open_local,
            #[cfg(not(target_os = "android"))]
            sftp::sftp_reveal_local,
            sftp::sftp_download,
            sftp_tree::sftp_download_tree,
            sftp_tree::sftp_local_conflicts,
            sftp::sftp_upload,
            sftp::cancel_upload,
            sftp::sftp_mkdir,
            sftp::sftp_delete,
            sftp::sftp_rename,
            forward::forward_start,
            forward::forward_stop,
            forward::forward_list,
            forward::forward_rules_list,
            forward::forward_rules_save,
            forward::forward_stop_session,
        ])
        .run(tauri::generate_context!())
        .expect("error while running dssh");
}

#[cfg(test)]
mod handler_tests {
    use super::*;
    use std::sync::{Arc, atomic::{AtomicUsize, Ordering}};
    #[test]
    fn actual_handler_registration_rejects_untrusted_windows_before_dispatch() {
        let calls = Arc::new(AtomicUsize::new(0));
        let observed = calls.clone();
        let app = install_command_handler(tauri::test::mock_builder(), move |invoke| {
            observed.fetch_add(1, Ordering::SeqCst);
            invoke.resolver.resolve("business dispatcher reached");
            true
        }).build(tauri::test::mock_context(tauri::test::noop_assets())).unwrap();
        for label in ["office", "unknown", "main"] {
            let window = tauri::WebviewWindowBuilder::new(&app, label, tauri::WebviewUrl::default()).build().unwrap();
            let response = tauri::test::get_ipc_response(&window, tauri::webview::InvokeRequest {
                cmd: "ssh_connect".into(), callback: tauri::ipc::CallbackFn(0), error: tauri::ipc::CallbackFn(1),
                url: window.url().unwrap(), body: tauri::ipc::InvokeBody::Json(serde_json::json!({})),
                headers: Default::default(), invoke_key: tauri::test::INVOKE_KEY.into(),
            });
            if label == "main" {
                assert!(response.is_ok());
                assert_eq!(calls.load(Ordering::SeqCst), 1);
            } else {
                assert_eq!(response.unwrap_err(), serde_json::json!("Command is not available in this window"));
                assert_eq!(calls.load(Ordering::SeqCst), 0);
            }
        }
        // Structural supplement only: the native run path must use this tested installer.
        let production = include_str!("lib.rs").split("#[cfg(test)]").next().unwrap();
        assert!(production.contains("install_command_handler(builder, tauri::generate_handler!["));
        assert_eq!(production.matches(".invoke_handler(").count(), 1);
    }
}

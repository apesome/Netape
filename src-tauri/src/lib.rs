mod ai;
mod ai_catalog;
mod ai_usage;
mod app_state;
mod app_update;
mod encoding;
mod file_icon;
mod fonts_cmd;
mod ftp;
mod highlight_cmd;
mod hosts;
mod keymgr_cmd;
mod note_cmd;
mod plugin;
mod plugin_market;
mod plugin_transfer;
mod s3;
mod serial;
mod settings_cmd;
mod sftp;
mod shells_cmd;
mod smb;
mod ssh_auth;
mod ssh_terminal;
mod telnet;
mod terminal;
mod webdav;
mod window_cmd;
#[cfg(windows)]
mod window_state;

use std::sync::Arc;
#[cfg(target_os = "linux")]
use tauri::menu::{Menu, MenuBuilder, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
#[cfg(target_os = "macos")]
use tauri::TitleBarStyle;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, Runtime, WebviewUrl, WebviewWindowBuilder,
};

const TRAY_ID: &str = "main-tray";
#[cfg(target_os = "linux")]
const TRAY_SHOW_ID: &str = "tray-show";
#[cfg(target_os = "linux")]
const TRAY_QUIT_ID: &str = "tray-quit";
const TRAY_MENU_LABEL: &str = "tray-menu";
const TRAY_MENU_WIDTH: f64 = 208.0;
const TRAY_MENU_HEIGHT: f64 = 115.0;

#[cfg(target_os = "linux")]
fn tray_menu_labels(lang: &str) -> (&'static str, &'static str) {
    match lang {
        "zh_CN" => ("显示 Netape", "退出"),
        "de" => ("Netape anzeigen", "Beenden"),
        "ja" => ("Netape を表示", "終了"),
        _ => ("Show Netape", "Quit"),
    }
}

#[cfg(target_os = "linux")]
fn build_tray_menu<R: Runtime>(app: &AppHandle<R>, lang: &str) -> tauri::Result<Menu<R>> {
    let (show_text, quit_text) = tray_menu_labels(lang);
    let show_item = MenuItem::with_id(app, TRAY_SHOW_ID, show_text, true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, TRAY_QUIT_ID, quit_text, true, None::<&str>)?;
    MenuBuilder::new(app)
        .item(&show_item)
        .separator()
        .item(&quit_item)
        .build()
}

fn show_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
}

fn show_tray_popup<R: Runtime>(app: &AppHandle<R>, rect: tauri::Rect) {
    let popup = if let Some(window) = app.get_webview_window(TRAY_MENU_LABEL) {
        window
    } else {
        let builder = WebviewWindowBuilder::new(app, TRAY_MENU_LABEL, WebviewUrl::App("tray.html".into()))
            .title("Netape")
            .inner_size(TRAY_MENU_WIDTH, TRAY_MENU_HEIGHT)
            .resizable(false)
            .decorations(false);
        // Transparent WebViews on macOS require Tauri's private API feature.
        #[cfg(not(target_os = "macos"))]
        let builder = builder
            .transparent(true)
            .background_color(tauri::window::Color(0, 0, 0, 0));
        match builder
            // Windows native shadows add a white frame to undecorated windows.
            .shadow(!cfg!(windows))
            .always_on_top(true)
            .skip_taskbar(true)
            .focused(true)
            .visible(false)
            .build()
        {
            Ok(window) => window,
            Err(error) => {
                tracing::warn!(%error, "failed to create tray menu window");
                return;
            }
        }
    };
    let rect_position = rect.position.to_physical::<f64>(1.0);
    let rect_size = rect.size.to_physical::<f64>(1.0);
    let monitors = app.available_monitors().unwrap_or_default();
    let center_x = rect_position.x + f64::from(rect_size.width) / 2.0;
    let center_y = rect_position.y + f64::from(rect_size.height) / 2.0;
    let monitor = monitors.iter().find(|monitor| {
        let origin = monitor.position();
        let size = monitor.size();
        center_x >= f64::from(origin.x)
            && center_x < f64::from(origin.x + size.width as i32)
            && center_y >= f64::from(origin.y)
            && center_y < f64::from(origin.y + size.height as i32)
    });
    if let Some(monitor) = monitor {
        let origin = monitor.position();
        let size = monitor.size();
        let scale = monitor.scale_factor();
        let popup_width = TRAY_MENU_WIDTH * scale;
        let popup_height = TRAY_MENU_HEIGHT * scale;
        let x = (center_x - popup_width / 2.0).clamp(
            f64::from(origin.x),
            f64::from(origin.x) + f64::from(size.width) - popup_width,
        );
        let below = center_y <= f64::from(origin.y) + f64::from(size.height) / 2.0;
        let y = if below {
            rect_position.y + f64::from(rect_size.height) + 8.0
        } else {
            rect_position.y - popup_height - 8.0
        }
        .clamp(
            f64::from(origin.y),
            f64::from(origin.y) + f64::from(size.height) - popup_height,
        );
        let _ = popup.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32));
    }
    let _ = popup.show();
    let _ = popup.set_focus();
}

#[tauri::command]
fn tray_menu_action(action: String, app: AppHandle) -> Result<(), String> {
    if let Some(popup) = app.get_webview_window(TRAY_MENU_LABEL) {
        let _ = popup.hide();
    }
    match action.as_str() {
        "show" => show_main_window(&app),
        "settings" => {
            show_main_window(&app);
            app.emit_to("main", "tray://open-settings", ())
                .map_err(|error| error.to_string())?;
        }
        "quit" => app.exit(0),
        "hide" => {}
        _ => return Err("Unknown tray menu action".into()),
    }
    Ok(())
}

pub(crate) fn refresh_tray_menu<R: Runtime>(app: &AppHandle<R>, lang: &str) -> tauri::Result<()> {
    #[cfg(target_os = "linux")]
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        tray.set_menu(Some(build_tray_menu(app, lang)?))?;
    }
    #[cfg(not(target_os = "linux"))]
    if let Some(popup) = app.get_webview_window(TRAY_MENU_LABEL) {
        let _ = popup.destroy();
    }
    #[cfg(not(target_os = "linux"))]
    let _ = lang;
    Ok(())
}

fn init_tray<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let lang = app
        .state::<app_state::AppState>()
        .store
        .get_setting("Setting.Appearance.language")
        .ok()
        .flatten()
        .unwrap_or_else(|| "zh_CN".to_string());
    let mut tray = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Netape")
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button,
                button_state,
                rect,
                ..
            } = event
            {
                if button == MouseButton::Left && button_state == MouseButtonState::Up {
                    show_main_window(tray.app_handle());
                } else if button == MouseButton::Right && button_state == MouseButtonState::Up {
                    show_tray_popup(tray.app_handle(), rect);
                }
            }
        });

    #[cfg(target_os = "linux")]
    {
        let menu = build_tray_menu(app, &lang)?;
        tray = tray.menu(&menu).on_menu_event(move |app, event| {
            if event.id.as_ref() == TRAY_SHOW_ID {
                show_main_window(app);
            } else if event.id.as_ref() == TRAY_QUIT_ID {
                app.exit(0);
            }
        });
    }
    #[cfg(not(target_os = "linux"))]
    let _ = lang;

    if let Some(icon) = app.default_window_icon().cloned() {
        tray = tray.icon(icon);
    }

    let tray = tray.build(app)?;
    let visible = app
        .state::<app_state::AppState>()
        .store
        .get_setting("Setting.Appearance.backgroundRunning")
        .ok()
        .flatten()
        .map(|v| v != "false")
        .unwrap_or(true);
    let _ = tray.set_visible(visible);

    Ok(())
}

#[tauri::command]
fn app_update_supported() -> bool {
    use tauri::utils::{config::BundleType, platform::bundle_type};

    if cfg!(debug_assertions) {
        return false;
    }
    if cfg!(target_os = "macos") {
        return std::env::current_exe().is_ok_and(|path| {
            path.ancestors()
                .any(|part| part.extension().is_some_and(|ext| ext == "app"))
        });
    }
    matches!(
        bundle_type(),
        Some(BundleType::Nsis | BundleType::Msi | BundleType::AppImage)
    )
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Must be registered first: a second process exits before any other
        // plugin or application state is initialized, and restores the window
        // belonging to the instance that is already running.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }))
        // Windows uses native WINDOWPLACEMENT to restore bounds and mode together.
        // Other platforms retain the existing plugin restore flow.
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_denylist(if cfg!(windows) { &["main", TRAY_MENU_LABEL] } else { &[TRAY_MENU_LABEL] })
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::SIZE
                        | tauri_plugin_window_state::StateFlags::POSITION,
                )
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            #[cfg(windows)]
            app.manage(window_state::PlacementReady(std::sync::atomic::AtomicBool::new(false)));
            terminal::init(&app.handle());
            ssh_terminal::init(&app.handle());
            telnet::init(&app.handle());
            app.manage(serial::SerialState::default());
            sftp::init(&app.handle());
            plugin::init(&app.handle());

            #[cfg(target_os = "macos")]
            {
                let _ = app.remove_menu();
            }

            let app_state = app_state::AppState::init(&app.handle())
                .expect("failed to open app store");

            // Center the window before it becomes visible so the black loading
            // phase (especially in dev mode) appears centered on screen.
            // JS windowInit.ts may later restore a saved position before show().
            if let Some(win) = app.get_webview_window("main") {
                #[cfg(target_os = "macos")]
                {
                    let _ = win.set_decorations(true);
                    let _ = win.set_title_bar_style(TitleBarStyle::Overlay);
                }
                #[cfg(not(target_os = "macos"))]
                {
                    let _ = win.set_decorations(false);
                }
                #[cfg(not(windows))]
                let _ = win.center();
            }

            app.manage(app_state);
            app.manage(ai::AiState::default());
            app.manage(ai_catalog::CatalogState::default());
            app.manage(ssh_auth::KbiState::default());
            app.manage(ftp::FtpTunnelState::default());
            app.manage(Arc::new(sftp::ConflictState::default()));
            app.manage(Arc::new(sftp::PauseState::default()));
            init_tray(&app.handle())?;

            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == TRAY_MENU_LABEL {
                match event {
                    tauri::WindowEvent::Focused(false) => { let _ = window.hide(); }
                    tauri::WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                    _ => {}
                }
                return;
            }
            #[cfg(windows)]
            if matches!(event, tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Focused(false)) {
                if let Some(webview) = window.app_handle().get_webview_window(window.label()) {
                    if let Err(error) = window_state::save(&webview) {
                        tracing::warn!(%error, "failed to save window placement");
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            app_update_supported,
            tray_menu_action,
            app_update::app_update_check,
            ai::ai_config_get,
            ai_usage::ai_usage_get,
            ai_catalog::ai_catalog_cached,
            ai_catalog::ai_catalog_refresh,
            ai_catalog::ai_probe,
            ai::ai_config_save,
            ai::ai_models,
            ai::ai_test,
            ai::ai_chat,
            ai::ai_cancel,
            ai::ai_history_list,
            ai::ai_history_save,
            ai::ai_history_clear,
            ai::ai_run_ssh,
            // Local PTY
            terminal::terminal_create,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_close,
            terminal::wsl_list_distributions,
            // SSH
            ssh_terminal::ssh_connect,
            ssh_terminal::ssh_write,
            ssh_terminal::ssh_resize,
            ssh_terminal::ssh_close,
            ssh_terminal::ssh_get_cwd,
            ssh_terminal::ssh_server_stats,
            ssh_terminal::ssh_disk_stats,
            ssh_terminal::ssh_ping,
            ssh_terminal::ssh_process_list,
            ssh_terminal::ssh_process_signal,
            ssh_terminal::ssh_process_renice,
            ssh_terminal::ssh_docker_list,
            ssh_terminal::ssh_docker_action,
            ssh_terminal::ssh_docker_image_list,
            ssh_terminal::ssh_docker_image_action,
            ssh_terminal::ssh_sysinfo,
            ssh_auth::ssh_kbi_respond,
            ssh_auth::ssh_host_key_respond,
            // Telnet
            telnet::telnet_connect,
            telnet::telnet_write,
            telnet::telnet_resize,
            telnet::telnet_close,
            serial::serial_ports,
            serial::serial_connect,
            serial::serial_start,
            serial::serial_write,
            serial::serial_close,
            // Hosts
            hosts::host_list,
            hosts::host_export_backup,
            hosts::host_write_import_template,
            hosts::host_export_csv,
            hosts::host_preview_import,
            hosts::host_import_backup,
            hosts::host_save,
            hosts::host_reorder,
            hosts::host_move,
            hosts::host_remove,
            // Key manager
            keymgr_cmd::key_list,
            keymgr_cmd::key_generate,
            keymgr_cmd::key_import,
            keymgr_cmd::key_remove,
            // Settings
            settings_cmd::settings_get,
            settings_cmd::settings_set,
            // Notes
            note_cmd::note_list,
            note_cmd::note_save,
            note_cmd::note_remove,
            // Keyword highlights
            highlight_cmd::highlight_list,
            highlight_cmd::highlight_save,
            highlight_cmd::highlight_remove,
            // SFTP transfer
            sftp::sftp_open,
            sftp::sftp_close,
            sftp::sftp_list_dir,
            sftp::sftp_stat,
            sftp::sftp_mkdir,
            sftp::sftp_rename,
            sftp::sftp_remove,
            sftp::sftp_download,
            sftp::sftp_upload,
            sftp::sftp_download_dir,
            sftp::sftp_upload_dir,
            sftp::local_home_dir,
            sftp::local_list_dir,
            sftp::local_list_drives,
            sftp::local_rename,
            sftp::local_delete,
            sftp::local_mkdir,
            sftp::local_create_file,
            sftp::local_open_in_explorer,
            sftp::local_open_file,
            sftp::local_copy_file,
            sftp::local_stat_paths,
            sftp::local_clipboard_files,
            sftp::sftp_create_file,
            sftp::sftp_chmod,
            sftp::sftp_exec,
            sftp::sftp_edit,
            sftp::sftp_open_host,
            sftp::sftp_resolve_conflict,
            sftp::sftp_pause_transfer,
            sftp::sftp_resume_transfer,
            plugin_transfer::plugin_transfer_directory,
            // File icon (shell icon extraction)
            file_icon::get_file_icon,
            // Plugins
            plugin::plugins_list,
            plugin::plugins_install,
            plugin::plugins_uninstall,
            plugin_market::plugins_marketplace,
            plugin_market::plugins_install_market,
            plugin_market::plugins_cancel_install,
            plugin_market::plugins_install_status,
            // Window
            window_cmd::window_set_opacity,
            window_cmd::window_restore_state,
            window_cmd::window_save_state,
            // Fonts / system
            fonts_cmd::system_fonts,
            fonts_cmd::terminal_beep,
            // Shell discovery
            shells_cmd::discover_shells,
            // FTP (plugin) transfer
            ftp::ftp_open_host,
            ftp::ftp_list_dir,
            ftp::ftp_stat,
            ftp::ftp_mkdir,
            ftp::ftp_rename,
            ftp::ftp_remove,
            ftp::ftp_close,
            ftp::ftp_download,
            ftp::ftp_upload,
            // SMB (plugin) transfer
            smb::smb_open_host,
            smb::smb_list_shares,
            smb::smb_list_dir,
            smb::smb_stat,
            smb::smb_mkdir,
            smb::smb_rename,
            smb::smb_remove,
            smb::smb_close,
            smb::smb_download,
            smb::smb_download_dir,
            smb::smb_upload,
            smb::smb_upload_dir,
            s3::s3_get_host_credentials,
            s3::s3_save_host,
            s3::s3_open_host,
            s3::s3_list_dir,
            s3::s3_stat,
            s3::s3_mkdir,
            s3::s3_create_file,
            s3::s3_rename,
            s3::s3_remove,
            s3::s3_close,
            s3::s3_download,
            s3::s3_upload,
            webdav::webdav_open_host,
            webdav::webdav_save_host,
            webdav::webdav_list_dir,
            webdav::webdav_stat,
            webdav::webdav_mkdir,
            webdav::webdav_create_file,
            webdav::webdav_rename,
            webdav::webdav_remove,
            webdav::webdav_close,
            webdav::webdav_download,
            webdav::webdav_upload,
        ])
        .build(tauri::tauri_build_context!())
        .expect("error while building Netape")
        .run(|app, event| {
            #[cfg(windows)]
            if let tauri::RunEvent::ExitRequested { code: Some(0), api, .. } = event {
                // An explicit app.exit(0) (for example from the tray) stops the
                // event loop while WebView2 windows still exist. Destroy them
                // first; the last Destroyed event will request the normal exit.
                let windows = app.webview_windows();
                if !windows.is_empty() {
                    api.prevent_exit();
                    for (_, window) in windows {
                        if let Err(error) = window_state::save(&window) {
                            tracing::warn!(%error, "failed to save window placement before exiting");
                        }
                        if let Err(error) = window.destroy() {
                            tracing::error!(%error, "failed to close window before exiting");
                        }
                    }
                }
            }
        });
}

use base64::{engine::general_purpose::STANDARD, Engine};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, WindowEvent,
};
use tauri_plugin_dialog::DialogExt;

mod activity;
mod inbox_image;

#[derive(serde::Deserialize)]
struct HitRegion {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

/// Limit pet-window hit testing to visible, interactive content on Windows.
#[tauri::command]
fn set_pet_hit_regions(window: tauri::WebviewWindow, regions: Vec<HitRegion>) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::Win32::Graphics::Gdi::{
            CombineRgn, CreateRectRgn, DeleteObject, SetWindowRgn, RGN_OR,
        };

        let hwnd = window.hwnd().map_err(|error| error.to_string())?;
        // Empty region would clip the whole window (including bubbles); clear instead.
        if regions.is_empty() {
            unsafe {
                if SetWindowRgn(hwnd, None, true) == 0 {
                    return Err("Could not clear pet hit region".into());
                }
            }
            return Ok(());
        }
        unsafe {
            let region = CreateRectRgn(0, 0, 0, 0);
            if region.is_invalid() {
                return Err("Could not create pet hit region".into());
            }
            for rect in regions {
                let part = CreateRectRgn(rect.x, rect.y, rect.x + rect.width, rect.y + rect.height);
                if part.is_invalid() {
                    let _ = DeleteObject(region.into());
                    return Err("Could not create pet hit region".into());
                }
                let result = CombineRgn(Some(region), Some(region), Some(part), RGN_OR);
                let _ = DeleteObject(part.into());
                if result.0 == 0 {
                    let _ = DeleteObject(region.into());
                    return Err("Could not combine pet hit regions".into());
                }
            }
            if SetWindowRgn(hwnd, Some(region), true) == 0 {
                let _ = DeleteObject(region.into());
                return Err("Could not set pet hit region".into());
            }
        }
    }
    #[cfg(not(windows))]
    let _ = (window, regions);
    Ok(())
}

/// Forward Windows display/work-area changes that do not produce a Tauri DPI event.
#[cfg(windows)]
fn watch_display_changes(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    use tauri::Emitter;
    use windows::Win32::{
        Foundation::{HWND, LPARAM, LRESULT, WPARAM},
        UI::{
            Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
            WindowsAndMessaging::{SPI_SETWORKAREA, WM_DISPLAYCHANGE, WM_DPICHANGED, WM_NCDESTROY, WM_SETTINGCHANGE},
        },
    };

    /// Keep normal window processing intact and release the handle with the native window.
    unsafe extern "system" fn display_proc(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM, id: usize, data: usize) -> LRESULT {
        if message == WM_NCDESTROY {
            let _ = RemoveWindowSubclass(hwnd, Some(display_proc), id);
            drop(Box::from_raw(data as *mut AppHandle));
            return DefSubclassProc(hwnd, message, wparam, lparam);
        }
        let changed = matches!(message, WM_DISPLAYCHANGE | WM_DPICHANGED)
            || (message == WM_SETTINGCHANGE && wparam.0 == SPI_SETWORKAREA.0 as usize);
        let app = changed.then(|| (&*(data as *const AppHandle)).clone());
        let result = DefSubclassProc(hwnd, message, wparam, lparam);
        if let Some(app) = app {
            let _ = app.emit_to("pet", "twogether://display/change", ());
        }
        result
    }

    let window = window.clone();
    window.clone().run_on_main_thread(move || {
        let Ok(hwnd) = window.hwnd() else { return };
        let app = Box::into_raw(Box::new(window.app_handle().clone()));
        unsafe {
            if !SetWindowSubclass(hwnd, Some(display_proc), 1, app as usize).as_bool() {
                drop(Box::from_raw(app));
                eprintln!("Could not observe Windows display changes");
            }
        }
    })
}

/// Close earlier copies of this exe so boot / update / shortcut cannot leave two pets running.
fn close_other_instances() {
    #[cfg(windows)]
    {
        use std::{ffi::OsString, os::windows::ffi::OsStringExt, path::PathBuf, thread, time::Duration};
        use windows::core::PWSTR;
        use windows::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
        use windows::Win32::System::Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
        };
        use windows::Win32::System::Threading::{
            OpenProcess, QueryFullProcessImageNameW, TerminateProcess, PROCESS_QUERY_LIMITED_INFORMATION,
            PROCESS_TERMINATE,
        };

        let Ok(current_exe) = std::env::current_exe() else { return };
        let Ok(current_exe) = current_exe.canonicalize() else { return };
        let current_pid = std::process::id();
        let mut closed = false;
        unsafe {
            let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return };
            if snapshot == INVALID_HANDLE_VALUE {
                return;
            }
            let mut entry = PROCESSENTRY32W {
                dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
                ..Default::default()
            };
            let mut has = Process32FirstW(snapshot, &mut entry).is_ok();
            while has {
                let pid = entry.th32ProcessID;
                if pid != 0 && pid != current_pid {
                    if let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE, false, pid) {
                        let mut buffer = [0u16; 512];
                        let mut size = buffer.len() as u32;
                        if QueryFullProcessImageNameW(process, Default::default(), PWSTR(buffer.as_mut_ptr()), &mut size).is_ok() && size > 0 {
                            let path = PathBuf::from(OsString::from_wide(&buffer[..size as usize]));
                            if path.canonicalize().ok().as_ref() == Some(&current_exe) {
                                let _ = TerminateProcess(process, 1);
                                closed = true;
                            }
                        }
                        let _ = CloseHandle(process);
                    }
                }
                has = Process32NextW(snapshot, &mut entry).is_ok();
            }
            let _ = CloseHandle(snapshot);
        }
        if closed {
            thread::sleep(Duration::from_millis(400));
        }
    }
    #[cfg(target_os = "macos")]
    {
        use std::{process::Command, thread, time::Duration};
        let Ok(current_exe) = std::env::current_exe() else { return };
        let Some(name) = current_exe.file_name().and_then(|value| value.to_str()) else { return };
        let current_pid = std::process::id().to_string();
        let Ok(output) = Command::new("pgrep").args(["-x", name]).output() else { return };
        if !output.status.success() { return; }
        let mut closed = false;
        for pid in String::from_utf8_lossy(&output.stdout).split_whitespace() {
            if pid != current_pid {
                let _ = Command::new("kill").args(["-TERM", pid]).status();
                closed = true;
            }
        }
        if closed {
            thread::sleep(Duration::from_millis(400));
        }
    }
}

fn show_panel(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("panel") {
        // Restore if user minimized the panel earlier.
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

fn set_pet_shown(app: &AppHandle, visible: bool) {
    if let Some(win) = app.get_webview_window("pet") {
        if visible {
            let _ = win.show();
            let _ = win.set_focus();
        } else {
            let _ = win.hide();
        }
    }
}

#[tauri::command]
fn open_panel(app: AppHandle) {
    show_panel(&app);
}

#[tauri::command]
fn set_pet_visible(app: AppHandle, visible: bool) {
    set_pet_shown(&app, visible);
}

/// Save a PNG data URL through the system save dialog for Moments-style sharing.
#[tauri::command]
fn save_share_image(app: AppHandle, data_url: String) -> Result<String, String> {
    let raw = data_url
        .strip_prefix("data:image/png;base64,")
        .ok_or_else(|| "分享图无效".to_string())?;
    let bytes = STANDARD.decode(raw).map_err(|error| error.to_string())?;
    let name = format!("twogether-{}.png", chrono::Local::now().format("%Y%m%d-%H%M%S"));
    let path = app
        .dialog()
        .file()
        .add_filter("PNG 图片", &["png"])
        .set_file_name(&name)
        .blocking_save_file()
        .ok_or_else(|| "已取消保存".to_string())?;
    let path = path.into_path().map_err(|_| "无法保存到所选位置".to_string())?;
    std::fs::write(&path, bytes).map_err(|error| error.to_string())?;
    Ok(path.display().to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    close_other_instances();
    tauri::Builder::default()
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_autostart::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            open_panel,
            set_pet_visible,
            set_pet_hit_regions,
            save_share_image,
            inbox_image::save_inbox_image,
            inbox_image::set_inbox_wallpaper,
            activity::get_activity_stats,
            activity::set_keyboard_counting,
            activity::set_app_usage_counting,
            activity::clear_app_usage,
            activity::get_app_icon
        ])
        .setup(|app| {
            // Keep installed test builds distinguishable from the production application.
            if let Some(window) = app.get_webview_window("pet") {
                window.set_title(&app.package_info().name)?;
                #[cfg(windows)]
                watch_display_changes(&window)?;
            }
            if let Some(window) = app.get_webview_window("panel") {
                window.set_title(&format!("{} 控制面板", app.package_info().name))?;
            }
            activity::init(app.handle())?;
            let show_pet = MenuItem::with_id(app, "show_pet", "显示角色", true, None::<&str>)?;
            let hide_pet = MenuItem::with_id(app, "hide_pet", "隐藏角色", true, None::<&str>)?;
            let open_panel_item =
                MenuItem::with_id(app, "open_panel", "打开控制面板", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_pet, &hide_pet, &open_panel_item, &quit])?;

            // Left click opens the panel; right click keeps the tray menu.
            let _tray = TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .menu(&menu)
                .show_menu_on_left_click(false)
                .tooltip(app.package_info().name.clone())
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show_pet" => set_pet_shown(app, true),
                    "hide_pet" => set_pet_shown(app, false),
                    "open_panel" => show_panel(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_panel(tray.app_handle());
                    }
                })
                .build(app)?;

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                // Panel and pet close button hide instead of quitting.
                if window.label() == "panel" || window.label() == "pet" || window.label() == "inbox-image" {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                if let Some(activity) = app.try_state::<std::sync::Arc<activity::Activity>>() {
                    if let Err(error) = activity.save() { eprintln!("Activity exit save failed: {error}"); }
                }
            }
        });
}

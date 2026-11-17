use base64::{engine::general_purpose::STANDARD, Engine};
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Manager, WindowEvent,
};
use tauri_plugin_dialog::DialogExt;

mod activity;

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

            let _tray = TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .menu(&menu)
                .tooltip(app.package_info().name.clone())
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show_pet" => set_pet_shown(app, true),
                    "hide_pet" => set_pet_shown(app, false),
                    "open_panel" => show_panel(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .build(app)?;

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                // Panel and pet close button hide instead of quitting.
                if window.label() == "panel" || window.label() == "pet" {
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

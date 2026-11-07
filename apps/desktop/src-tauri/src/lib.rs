use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Manager, WindowEvent,
};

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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_autostart::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![open_panel, set_pet_visible])
        .setup(|app| {
            let show_pet = MenuItem::with_id(app, "show_pet", "显示角色", true, None::<&str>)?;
            let hide_pet = MenuItem::with_id(app, "hide_pet", "隐藏角色", true, None::<&str>)?;
            let open_panel_item =
                MenuItem::with_id(app, "open_panel", "打开控制面板", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_pet, &hide_pet, &open_panel_item, &quit])?;

            let _tray = TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .menu(&menu)
                .tooltip("TwoGether")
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
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

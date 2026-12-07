use base64::{engine::general_purpose::STANDARD, Engine};
use std::{fs, path::Path, sync::Mutex};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

const MAX_IMAGE_BYTES: usize = 5 * 1024 * 1024;
static WALLPAPER_LOCK: Mutex<()> = Mutex::new(());

/// Accept only bounded PNG/JPEG bytes, never paths or executable content from the WebView.
fn image_bytes(data_url: &str) -> Result<(Vec<u8>, &'static str), String> {
    let (header, raw) = data_url.split_once(',').ok_or("图片数据无效")?;
    let (extension, signature): (_, &[u8]) = match header {
        "data:image/png;base64" => ("png", b"\x89PNG\r\n\x1a\n"),
        "data:image/jpeg;base64" => ("jpg", b"\xff\xd8\xff"),
        _ => return Err("只支持PNG或JPEG图片".into()),
    };
    if raw.len() > MAX_IMAGE_BYTES.div_ceil(3) * 4 {
        return Err("图片不能超过5MiB".into());
    }
    let bytes = STANDARD.decode(raw).map_err(|_| "图片数据无效")?;
    if bytes.len() > MAX_IMAGE_BYTES || !bytes.starts_with(signature) {
        return Err("图片数据校验失败".into());
    }
    Ok((bytes, extension))
}

/// Save the original image through an owned native dialog without blocking the UI thread.
#[tauri::command]
pub async fn save_inbox_image(app: AppHandle, window: tauri::WebviewWindow, data_url: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (bytes, extension) = image_bytes(&data_url)?;
        let name = format!("twogether-image-{}.{}", chrono::Local::now().format("%Y%m%d-%H%M%S"), extension);
        let Some(file) = app.dialog().file().set_parent(&window).add_filter("图片", &[extension]).set_file_name(&name).blocking_save_file() else {
            return Ok(None);
        };
        let path = file.into_path().map_err(|_| "无法保存到所选位置")?;
        fs::write(&path, bytes).map_err(|error| format!("图片保存失败：{error}"))?;
        Ok(Some(path.display().to_string()))
    }).await.map_err(|error| error.to_string())?
}

/// Retain a separate wallpaper file so daily inbox cleanup cannot remove the system's image.
#[tauri::command]
pub async fn set_inbox_wallpaper(app: AppHandle, data_url: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (bytes, extension) = image_bytes(&data_url)?;
        let _guard = WALLPAPER_LOCK.lock().map_err(|_| "壁纸设置暂不可用，请重启后重试")?;
        let directory = app.path().app_data_dir().map_err(|error| error.to_string())?.join("inbox-wallpaper");
        fs::create_dir_all(&directory).map_err(|error| format!("壁纸保存失败：{error}"))?;
        let path = directory.join(format!("received-{}.{}", chrono::Local::now().format("%Y%m%d%H%M%S%f"), extension));
        fs::write(&path, bytes).map_err(|error| format!("壁纸保存失败：{error}"))?;
        apply_wallpaper(&path)?;
        if let Ok(entries) = fs::read_dir(&directory) {
            for entry in entries.flatten() {
                let name = entry.file_name();
                let name = name.to_string_lossy();
                if entry.path() != path && name.starts_with("received-") && (name.ends_with(".png") || name.ends_with(".jpg")) {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }
        Ok(path.display().to_string())
    }).await.map_err(|error| error.to_string())?
}

/// Use the Windows desktop API with a Unicode image path for all current monitors.
#[cfg(windows)]
fn apply_wallpaper(path: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::{
        core::PCWSTR,
        Win32::{
            System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_APARTMENTTHREADED},
            UI::Shell::{DesktopWallpaper, IDesktopWallpaper},
        },
    };
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().map_err(|error| format!("壁纸设置失败：{error}"))?;
        let result = (|| {
            let desktop: IDesktopWallpaper = CoCreateInstance(&DesktopWallpaper, None, CLSCTX_ALL)?;
            desktop.SetWallpaper(PCWSTR::null(), PCWSTR(wide.as_ptr()))
        })();
        CoUninitialize();
        result.map_err(|error| format!("壁纸设置失败：{error}"))
    }
}

/// Call AppKit directly through a fixed JXA script; the path is an argument, not script text.
#[cfg(target_os = "macos")]
fn apply_wallpaper(path: &Path) -> Result<(), String> {
    const SCRIPT: &str = r#"
ObjC.import('AppKit');
function run(argv) {
    var url = $.NSURL.fileURLWithPath($(argv[0]));
    var screens = $.NSScreen.screens;
    if (!screens.count) throw new Error('No desktop screen available');
    for (var i = 0; i < screens.count; i++) {
        var error = Ref();
        if (!$.NSWorkspace.sharedWorkspace.setDesktopImageURLForScreenOptionsError(
            url, screens.objectAtIndex(i), $.NSDictionary.dictionary, error)) {
            throw new Error(error[0] ? ObjC.unwrap(error[0].localizedDescription) : 'Could not set wallpaper');
        }
    }
}
"#;
    let output = std::process::Command::new("/usr/bin/osascript")
        .args(["-l", "JavaScript", "-e", SCRIPT]).arg(path).output()
        .map_err(|error| format!("壁纸设置失败：{error}"))?;
    if !output.status.success() {
        return Err(format!("壁纸设置失败：{}", String::from_utf8_lossy(&output.stderr).trim()));
    }
    Ok(())
}

/// Keep unsupported platforms explicit instead of reporting a wallpaper change that did not happen.
#[cfg(not(any(windows, target_os = "macos")))]
fn apply_wallpaper(_path: &Path) -> Result<(), String> {
    Err("当前系统暂不支持设置壁纸".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Retain PNG/JPEG bytes and reject mismatched types, invalid base64 and excessive payloads.
    #[test]
    fn validates_image_bytes() {
        for (mime, bytes, extension) in [
            ("png", b"\x89PNG\r\n\x1a\n".as_slice(), "png"),
            ("jpeg", b"\xff\xd8\xff".as_slice(), "jpg"),
        ] {
            let data_url = format!("data:image/{mime};base64,{}", STANDARD.encode(bytes));
            assert_eq!(image_bytes(&data_url).unwrap(), (bytes.to_vec(), extension));
        }
        for data_url in [
            "data:image/svg+xml;base64,PHN2Zz4=",
            "data:image/png;base64,SGVsbG8=",
            "data:image/jpeg;base64,!",
            "/tmp/photo.png",
        ] {
            assert!(image_bytes(data_url).is_err());
        }
        let oversized = format!("data:image/png;base64,{}", "A".repeat(MAX_IMAGE_BYTES.div_ceil(3) * 4 + 1));
        assert!(image_bytes(&oversized).is_err());
    }
}

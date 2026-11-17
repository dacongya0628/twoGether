use super::{Activity, AppRef, KeyboardStatus};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{ffi::OsStr, io::Cursor, os::windows::ffi::OsStrExt, path::Path, sync::{Arc, OnceLock}, thread, time::Duration};
use windows::{core::{PCWSTR, PWSTR}, Win32::{
    Foundation::{CloseHandle, LPARAM, LRESULT, WPARAM},
    Graphics::Gdi::{
        CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
        ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HGDIOBJ,
    },
    Storage::FileSystem::FILE_ATTRIBUTE_NORMAL,
    System::{
        RemoteDesktop::{WTSFreeMemory, WTSQuerySessionInformationW, WTSSessionInfoEx,
            WTSINFOEXW, WTSActive, WTS_CURRENT_SESSION, WTS_SESSIONSTATE_UNLOCK},
        Threading::{GetCurrentProcessId, OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION},
        WindowsProgramming::QueryUnbiasedInterruptTimePrecise,
    },
    UI::{
        Shell::{SHGetFileInfoW, SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON},
        WindowsAndMessaging::{
            CallNextHookEx, DestroyIcon, DispatchMessageW, DrawIconEx, GetForegroundWindow,
            GetMessageW, GetWindowThreadProcessId, KillTimer, SetTimer, SetWindowsHookExW,
            UnhookWindowsHookEx, DI_NORMAL, KBDLLHOOKSTRUCT, MSG, WH_KEYBOARD_LL, WH_MOUSE_LL,
            WM_KEYDOWN, WM_KEYUP, WM_LBUTTONDOWN, WM_MBUTTONDOWN, WM_RBUTTONDOWN, WM_SYSKEYDOWN,
            WM_SYSKEYUP, WM_TIMER, WM_XBUTTONDOWN,
        },
    },
}};

static ACTIVITY: OnceLock<Arc<Activity>> = OnceLock::new();

/// Forward key transitions immediately and never suppress the original input.
unsafe extern "system" fn keyboard_hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 {
        let message = wparam.0 as u32;
        if matches!(message, WM_KEYDOWN | WM_SYSKEYDOWN | WM_KEYUP | WM_SYSKEYUP) {
            let key = &*(lparam.0 as *const KBDLLHOOKSTRUCT);
            if let Some(activity) = ACTIVITY.get() {
                activity.key(key.vkCode as u16, matches!(message, WM_KEYDOWN | WM_SYSKEYDOWN), false);
            }
        }
    }
    CallNextHookEx(None, code, wparam, lparam)
}

/// Count button downs only; ignore moves and never read coordinates from the hook struct.
unsafe extern "system" fn mouse_hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 {
        let message = wparam.0 as u32;
        if matches!(message, WM_LBUTTONDOWN | WM_RBUTTONDOWN | WM_MBUTTONDOWN | WM_XBUTTONDOWN) {
            if let Some(activity) = ACTIVITY.get() {
                activity.mouse_click();
            }
        }
    }
    CallNextHookEx(None, code, wparam, lparam)
}

/// Install keyboard and mouse hooks only while enabled; a timer lets disabling remove them promptly.
pub(super) fn listen(activity: Arc<Activity>) {
    let _ = ACTIVITY.set(activity.clone());
    loop {
        if !activity.enabled() { thread::sleep(Duration::from_millis(500)); continue; }
        unsafe {
            match (
                SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_hook), None, 0),
                SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_hook), None, 0),
            ) {
                (Ok(keyboard), Ok(mouse)) => {
                    activity.clear_keys();
                    activity.set_status(KeyboardStatus::Listening);
                    let timer = SetTimer(None, 0, 500, None);
                    if timer != 0 {
                        let mut message = MSG::default();
                        while GetMessageW(&mut message, None, 0, 0).0 > 0 {
                            if message.message == WM_TIMER && !activity.enabled() { break; }
                            DispatchMessageW(&message);
                        }
                        let _ = KillTimer(None, timer);
                    }
                    let _ = UnhookWindowsHookEx(mouse);
                    let _ = UnhookWindowsHookEx(keyboard);
                }
                (keyboard, mouse) => {
                    if let Ok(hook) = keyboard { let _ = UnhookWindowsHookEx(hook); }
                    if let Ok(hook) = mouse { let _ = UnhookWindowsHookEx(hook); }
                    activity.set_status(KeyboardStatus::Unavailable);
                }
            }
        }
        activity.clear_keys();
        activity.set_status(KeyboardStatus::Unavailable);
        thread::sleep(Duration::from_millis(500));
    }
}

/// Windows global input listening does not need a separate permission prompt.
pub(super) fn request_permission() {}

/// Query the current user's session, including RDP, without accessing other users.
pub(super) fn session_active() -> bool {
    unsafe {
        let mut buffer = PWSTR::null();
        let mut bytes = 0;
        if WTSQuerySessionInformationW(None, WTS_CURRENT_SESSION, WTSSessionInfoEx, &mut buffer, &mut bytes).is_err() {
            return false;
        }
        let active = if bytes as usize >= std::mem::size_of::<WTSINFOEXW>() {
            let info = &*(buffer.0 as *const WTSINFOEXW);
            let session = info.Data.WTSInfoExLevel1;
            info.Level == 1 && session.SessionState == WTSActive && session.SessionFlags == WTS_SESSIONSTATE_UNLOCK as i32
        } else { false };
        WTSFreeMemory(buffer.0.cast());
        active
    }
}

/// The unbiased Windows clock explicitly excludes suspend and hibernation.
pub(super) fn awake_ms() -> u64 { unsafe { QueryUnbiasedInterruptTimePrecise() / 10_000 } }

/// Return foreground process stem + full path; never reads the window title.
pub(super) fn foreground_app() -> Option<AppRef> {
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.0.is_null() { return None; }
        let mut process_id = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut process_id));
        if process_id == 0 || process_id == GetCurrentProcessId() { return None; }
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, process_id).ok()?;
        let mut buffer = [0u16; 512];
        let mut size = buffer.len() as u32;
        let ok = QueryFullProcessImageNameW(process, Default::default(), PWSTR(buffer.as_mut_ptr()), &mut size).is_ok();
        let _ = CloseHandle(process);
        if !ok || size == 0 { return None; }
        let path = String::from_utf16_lossy(&buffer[..size as usize]);
        let name = Path::new(&path).file_stem()?.to_string_lossy().into_owned();
        if name.is_empty() { return None; }
        Some(AppRef { name, path })
    }
}

/// Extract a large shell icon as a PNG data URL for the panel icon grid.
pub(super) fn app_icon_data_url(path: &str) -> Option<String> {
    const SIZE: i32 = 48;
    unsafe {
        let wide: Vec<u16> = OsStr::new(path).encode_wide().chain(std::iter::once(0)).collect();
        let mut info = SHFILEINFOW::default();
        let result = SHGetFileInfoW(
            PCWSTR(wide.as_ptr()),
            FILE_ATTRIBUTE_NORMAL,
            Some(&mut info),
            std::mem::size_of::<SHFILEINFOW>() as u32,
            SHGFI_ICON | SHGFI_LARGEICON,
        );
        if result == 0 || info.hIcon.is_invalid() { return None; }
        let screen = GetDC(None);
        if screen.is_invalid() {
            let _ = DestroyIcon(info.hIcon);
            return None;
        }
        let dc = CreateCompatibleDC(Some(screen));
        let bitmap = CreateCompatibleBitmap(screen, SIZE, SIZE);
        if dc.is_invalid() || bitmap.is_invalid() {
            if !bitmap.is_invalid() { let _ = DeleteObject(HGDIOBJ(bitmap.0)); }
            if !dc.is_invalid() { let _ = DeleteDC(dc); }
            ReleaseDC(None, screen);
            let _ = DestroyIcon(info.hIcon);
            return None;
        }
        let old = SelectObject(dc, HGDIOBJ(bitmap.0));
        let _ = DrawIconEx(dc, 0, 0, info.hIcon, SIZE, SIZE, 0, None, DI_NORMAL);
        let header = BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: SIZE,
            biHeight: -SIZE,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0 as u32,
            ..Default::default()
        };
        let mut pixels = vec![0u8; (SIZE * SIZE * 4) as usize];
        let mut bitmap_info = BITMAPINFO { bmiHeader: header, bmiColors: [Default::default()] };
        let rows = GetDIBits(dc, bitmap, 0, SIZE as u32, Some(pixels.as_mut_ptr().cast()), &mut bitmap_info, DIB_RGB_COLORS);
        SelectObject(dc, old);
        let _ = DeleteObject(HGDIOBJ(bitmap.0));
        let _ = DeleteDC(dc);
        ReleaseDC(None, screen);
        let _ = DestroyIcon(info.hIcon);
        if rows == 0 { return None; }
        // GDI returns BGRA; PNG encoder expects RGBA.
        for pixel in pixels.chunks_exact_mut(4) {
            pixel.swap(0, 2);
        }
        let mut png = Vec::new();
        {
            let mut encoder = png::Encoder::new(Cursor::new(&mut png), SIZE as u32, SIZE as u32);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder.write_header().ok()?;
            writer.write_image_data(&pixels).ok()?;
        }
        Some(format!("data:image/png;base64,{}", STANDARD.encode(png)))
    }
}

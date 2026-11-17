use super::{Activity, KeyboardStatus};
use std::{path::Path, sync::{Arc, OnceLock}, thread, time::Duration};
use windows::{core::PWSTR, Win32::{
    Foundation::{CloseHandle, LPARAM, LRESULT, WPARAM},
    System::{
        RemoteDesktop::{WTSFreeMemory, WTSQuerySessionInformationW, WTSSessionInfoEx,
            WTSINFOEXW, WTSActive, WTS_CURRENT_SESSION, WTS_SESSIONSTATE_UNLOCK},
        Threading::{GetCurrentProcessId, OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION},
        WindowsProgramming::QueryUnbiasedInterruptTimePrecise,
    },
    UI::WindowsAndMessaging::{CallNextHookEx, DispatchMessageW, GetForegroundWindow, GetMessageW,
        GetWindowThreadProcessId, KillTimer, SetTimer, SetWindowsHookExW, UnhookWindowsHookEx,
        KBDLLHOOKSTRUCT, MSG, WH_KEYBOARD_LL, WH_MOUSE_LL, WM_KEYDOWN, WM_KEYUP, WM_LBUTTONDOWN,
        WM_MBUTTONDOWN, WM_RBUTTONDOWN, WM_SYSKEYDOWN, WM_SYSKEYUP, WM_TIMER, WM_XBUTTONDOWN},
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

/// Return the foreground process file stem only; never reads the window title.
pub(super) fn foreground_app() -> Option<String> {
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.0.is_null() { return None; }
        let mut process_id = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut process_id));
        if process_id == 0 || process_id == GetCurrentProcessId() { return None; }
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, process_id).ok()?;
        let mut buffer = [0u16; 512];
        let mut size = buffer.len() as u32;
        let ok = QueryFullProcessImageNameW(process, Default::default(), windows::core::PWSTR(buffer.as_mut_ptr()), &mut size).is_ok();
        let _ = CloseHandle(process);
        if !ok || size == 0 { return None; }
        let path = String::from_utf16_lossy(&buffer[..size as usize]);
        Path::new(&path).file_stem().map(|name| name.to_string_lossy().into_owned()).filter(|name| !name.is_empty())
    }
}

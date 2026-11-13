use super::{Activity, KeyboardStatus};
use std::{sync::{Arc, OnceLock}, thread, time::Duration};
use windows::{core::PWSTR, Win32::{
    Foundation::{LPARAM, LRESULT, WPARAM},
    System::{RemoteDesktop::{WTSFreeMemory, WTSQuerySessionInformationW, WTSSessionInfoEx,
        WTSINFOEXW, WTSActive, WTS_CURRENT_SESSION, WTS_SESSIONSTATE_UNLOCK},
        WindowsProgramming::QueryUnbiasedInterruptTimePrecise},
    UI::WindowsAndMessaging::{CallNextHookEx, DispatchMessageW, GetMessageW, KillTimer,
        SetTimer, SetWindowsHookExW, UnhookWindowsHookEx, KBDLLHOOKSTRUCT, MSG,
        WH_KEYBOARD_LL, WM_KEYDOWN, WM_KEYUP, WM_SYSKEYDOWN, WM_SYSKEYUP, WM_TIMER},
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

/// Install the hook only while enabled; a timer lets disabling remove it promptly.
pub(super) fn listen(activity: Arc<Activity>) {
    let _ = ACTIVITY.set(activity.clone());
    loop {
        if !activity.enabled() { thread::sleep(Duration::from_millis(500)); continue; }
        unsafe {
            match SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_hook), None, 0) {
                Ok(hook) => {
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
                    let _ = UnhookWindowsHookEx(hook);
                }
                Err(_) => activity.set_status(KeyboardStatus::Unavailable),
            }
        }
        activity.clear_keys();
        activity.set_status(KeyboardStatus::Unavailable);
        thread::sleep(Duration::from_millis(500));
    }
}

/// Windows global keyboard listening does not need a separate permission prompt.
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

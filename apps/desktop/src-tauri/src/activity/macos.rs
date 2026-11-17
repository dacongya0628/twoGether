use super::{Activity, AppRef, KeyboardStatus};
use std::{ffi::{c_char, c_void}, ptr, sync::Arc, thread, time::Duration};

type Ref = *const c_void;
type Event = *mut c_void;
type Callback = unsafe extern "C" fn(Ref, u32, Event, *mut c_void) -> Event;

// CoreGraphics listen-only taps require Input Monitoring, not Accessibility control.
#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn CGPreflightListenEventAccess() -> bool;
    fn CGRequestListenEventAccess() -> bool;
    fn CGEventTapCreate(location: u32, placement: u32, options: u32, mask: u64, callback: Callback, context: *mut c_void) -> Ref;
    fn CGEventTapEnable(tap: Ref, enabled: bool);
    fn CGEventGetIntegerValueField(event: Event, field: u32) -> i64;
    fn CGEventSourceKeyState(source: i32, key: u16) -> bool;
    fn CGSessionCopyCurrentDictionary() -> Ref;
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFMachPortCreateRunLoopSource(allocator: Ref, port: Ref, order: isize) -> Ref;
    fn CFRunLoopGetCurrent() -> Ref;
    fn CFRunLoopAddSource(run_loop: Ref, source: Ref, mode: Ref);
    fn CFRunLoopRemoveSource(run_loop: Ref, source: Ref, mode: Ref);
    fn CFRunLoopRunInMode(mode: Ref, seconds: f64, return_after_source: bool) -> i32;
    fn CFMachPortInvalidate(port: Ref);
    fn CFRelease(value: Ref);
    fn CFStringCreateWithCString(allocator: Ref, text: *const c_char, encoding: u32) -> Ref;
    fn CFDictionaryGetValue(dictionary: Ref, key: Ref) -> Ref;
    fn CFBooleanGetValue(value: Ref) -> bool;
    fn CFArrayGetCount(array: Ref) -> isize;
    fn CFArrayGetValueAtIndex(array: Ref, index: isize) -> Ref;
    fn CFStringGetCString(string: Ref, buffer: *mut c_char, size: isize, encoding: u32) -> bool;
    fn CFNumberGetValue(number: Ref, kind: i32, value: *mut c_void) -> bool;
    static kCFRunLoopDefaultMode: Ref;
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGWindowListCopyWindowInfo(option: u32, relative_to_window: u32) -> Ref;
}

/// Keep a borrowed tracker alive for the entire native callback/run-loop lifetime.
struct Context { activity: Arc<Activity>, tap: Ref }

/// Observe key and mouse-down transitions only; never read characters or click positions.
unsafe extern "C" fn input_event(_proxy: Ref, kind: u32, event: Event, context: *mut c_void) -> Event {
    let context = &*(context as *const Context);
    match kind {
        10 | 11 | 12 => {
            let code = CGEventGetIntegerValueField(event, 9) as u16;
            let repeat = kind == 10 && CGEventGetIntegerValueField(event, 8) != 0;
            let down = if kind == 12 { CGEventSourceKeyState(0, code) } else { kind == 10 };
            context.activity.key(code, down, repeat);
        }
        // Left / right / other mouse down.
        1 | 3 | 25 => context.activity.mouse_click(),
        0xffff_fffe | 0xffff_ffff => {
            context.activity.clear_keys();
            CGEventTapEnable(context.tap, true);
        }
        _ => {}
    }
    event
}

/// Observe keyboard and mouse-down events on a dedicated run loop while opted in.
pub(super) fn listen(activity: Arc<Activity>) {
    loop {
        if !activity.enabled() { thread::sleep(Duration::from_millis(500)); continue; }
        unsafe {
            if !CGPreflightListenEventAccess() {
                activity.set_status(KeyboardStatus::PermissionRequired);
                thread::sleep(Duration::from_secs(1));
                continue;
            }
            let mut context = Box::new(Context { activity: activity.clone(), tap: ptr::null() });
            // Session event tap (1), head placement (0), listen-only option (1).
            let mask = (1 << 10) | (1 << 11) | (1 << 12) | (1 << 1) | (1 << 3) | (1 << 25);
            let tap = CGEventTapCreate(1, 0, 1, mask, input_event, (&mut *context as *mut Context).cast());
            if !tap.is_null() {
                context.tap = tap;
                let source = CFMachPortCreateRunLoopSource(ptr::null(), tap, 0);
                if !source.is_null() {
                    let run_loop = CFRunLoopGetCurrent();
                    CFRunLoopAddSource(run_loop, source, kCFRunLoopDefaultMode);
                    CGEventTapEnable(tap, true);
                    activity.clear_keys();
                    activity.set_status(KeyboardStatus::Listening);
                    while activity.enabled() && CGPreflightListenEventAccess() {
                        CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.5, false);
                    }
                    CGEventTapEnable(tap, false);
                    CFRunLoopRemoveSource(run_loop, source, kCFRunLoopDefaultMode);
                    CFRelease(source);
                }
                CFMachPortInvalidate(tap);
                CFRelease(tap);
            }
        }
        activity.clear_keys();
        activity.set_status(KeyboardStatus::Unavailable);
        thread::sleep(Duration::from_secs(1));
    }
}

/// Ask for Input Monitoring only after an explicit opt-in in the hover panel.
pub(super) fn request_permission() { unsafe { CGRequestListenEventAccess(); } }

/// Pause companion time when the console session is locked or switched away.
pub(super) fn session_active() -> bool {
    unsafe {
        let session = CGSessionCopyCurrentDictionary();
        if session.is_null() { return false; }
        let lock_key = CFStringCreateWithCString(ptr::null(), b"CGSSessionScreenIsLocked\0".as_ptr().cast(), 0x08000100);
        // kCGSessionOnConsoleKey is a CFSTR macro, not an exported symbol.
        let console_key = CFStringCreateWithCString(ptr::null(), b"kCGSSessionOnConsoleKey\0".as_ptr().cast(), 0x08000100);
        let locked = CFDictionaryGetValue(session, lock_key);
        let on_console = CFDictionaryGetValue(session, console_key);
        let active = !on_console.is_null() && CFBooleanGetValue(on_console)
            && (locked.is_null() || !CFBooleanGetValue(locked));
        CFRelease(console_key);
        CFRelease(lock_key);
        CFRelease(session);
        active
    }
}

/// Use macOS monotonic uptime, which excludes system sleep.
pub(super) fn awake_ms() -> u64 {
    static START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
    START.get_or_init(std::time::Instant::now).elapsed().as_millis() as u64
}

/// Return frontmost window owner name; path left empty until a dedicated icon lookup is added.
pub(super) fn foreground_app() -> Option<AppRef> {
    unsafe {
        // kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements
        let windows = CGWindowListCopyWindowInfo((1 << 0) | (1 << 4), 0);
        if windows.is_null() { return None; }
        let owner_key = CFStringCreateWithCString(ptr::null(), b"kCGWindowOwnerName\0".as_ptr().cast(), 0x08000100);
        let layer_key = CFStringCreateWithCString(ptr::null(), b"kCGWindowLayer\0".as_ptr().cast(), 0x08000100);
        let count = CFArrayGetCount(windows);
        let mut name = None;
        for index in 0..count {
            let info = CFArrayGetValueAtIndex(windows, index);
            if info.is_null() { continue; }
            let layer_ref = CFDictionaryGetValue(info, layer_key);
            let mut layer = 0i32;
            if !layer_ref.is_null() {
                // kCFNumberSInt32Type = 3
                let _ = CFNumberGetValue(layer_ref, 3, (&mut layer as *mut i32).cast());
            }
            if layer != 0 { continue; }
            let owner = CFDictionaryGetValue(info, owner_key);
            if owner.is_null() { continue; }
            let mut buffer = [0i8; 256];
            if CFStringGetCString(owner, buffer.as_mut_ptr(), buffer.len() as isize, 0x08000100) {
                let raw = std::ffi::CStr::from_ptr(buffer.as_ptr());
                if let Ok(text) = raw.to_str() {
                    if !text.is_empty() && text != "TwoGether" && text != "TwoGether Dev" {
                        name = Some(AppRef { name: text.to_string(), path: String::new() });
                        break;
                    }
                }
            }
        }
        CFRelease(layer_key);
        CFRelease(owner_key);
        CFRelease(windows);
        name
    }
}

/// macOS icon extraction is not wired yet; the panel shows a placeholder tile.
pub(super) fn app_icon_data_url(_path: &str) -> Option<String> { None }

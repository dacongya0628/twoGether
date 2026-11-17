use super::{Activity, KeyboardStatus};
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
    static kCFRunLoopDefaultMode: Ref;
}

/// Keep a borrowed tracker alive for the entire native callback/run-loop lifetime.
struct Context { activity: Arc<Activity>, tap: Ref }

/// Observe transitions only; repeat keys and mouse coordinates are discarded.
unsafe extern "C" fn input_event(_proxy: Ref, kind: u32, event: Event, context: *mut c_void) -> Event {
    let context = &*(context as *const Context);
    match kind {
        10 | 11 | 12 => {
            let code = CGEventGetIntegerValueField(event, 9) as u16;
            let repeat = kind == 10 && CGEventGetIntegerValueField(event, 8) != 0;
            let down = if kind == 12 { CGEventSourceKeyState(0, code) } else { kind == 10 };
            context.activity.key(code, down, repeat);
        }
        // Left / right / other mouse downs update activity without reading positions.
        1 | 3 | 25 => context.activity.mouse_click(),
        0xffff_fffe | 0xffff_ffff => {
            context.activity.clear_keys();
            CGEventTapEnable(context.tap, true);
        }
        _ => {}
    }
    event
}

/// Observe keyboard and mouse events on a dedicated run loop while opted in.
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
            // Session tap (1), head (0), listen-only (1); key downs/ups/flags + mouse downs.
            let mask = (1u64 << 10) | (1 << 11) | (1 << 12) | (1 << 1) | (1 << 3) | (1 << 25);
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

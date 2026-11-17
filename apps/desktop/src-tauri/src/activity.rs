use chrono::{DateTime, Local, TimeZone};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, sync::{Arc, Mutex}, thread, time::Duration};
use tauri::Manager;
use tauri_plugin_store::{Store, StoreExt};

#[cfg(windows)]
#[path = "activity/windows.rs"]
mod platform;
#[cfg(target_os = "macos")]
#[path = "activity/macos.rs"]
mod platform;

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct DailyStats {
    date: String,
    companion_ms: u64,
    key_presses: u64,
    keyboard_enabled: bool,
}

#[derive(Clone, Copy, Serialize, PartialEq, Debug)]
#[serde(rename_all = "snake_case")]
pub(crate) enum KeyboardStatus { Disabled, Listening, PermissionRequired, Unavailable }

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ActivitySnapshot {
    #[serde(flatten)]
    stats: DailyStats,
    keyboard_status: KeyboardStatus,
}

struct Tracker {
    stats: DailyStats,
    pressed: HashSet<u16>,
    keyboard_status: KeyboardStatus,
    last_awake_ms: u64,
    last_wall_ms: i64,
    was_active: bool,
}

impl Tracker {
    /// Restore today's totals without adding time while the app was closed.
    fn new(stats: DailyStats, now: DateTime<Local>, awake_ms: u64, active: bool) -> Self {
        let mut tracker = Self { stats, pressed: HashSet::new(), keyboard_status: KeyboardStatus::Disabled,
            last_awake_ms: awake_ms, last_wall_ms: now.timestamp_millis(), was_active: active };
        if tracker.stats.keyboard_enabled { tracker.keyboard_status = KeyboardStatus::Unavailable; }
        tracker.rollover(now);
        tracker
    }

    /// Reset only today's totals; a key held across midnight remains held.
    fn rollover(&mut self, now: DateTime<Local>) {
        let date = now.format("%Y-%m-%d").to_string();
        if self.stats.date != date {
            self.stats.date = date;
            self.stats.companion_ms = 0;
            self.stats.key_presses = 0;
        }
    }

    /// Count awake, unlocked time and split the last interval at local midnight.
    fn advance(&mut self, now: DateTime<Local>, awake_ms: u64, active: bool) {
        let elapsed = awake_ms.saturating_sub(self.last_awake_ms);
        let wall_elapsed = now.timestamp_millis() - self.last_wall_ms;
        self.rollover(now);
        if active && self.was_active && wall_elapsed >= 0 && wall_elapsed.abs_diff(elapsed as i64) < 2_000 {
            let midnight = Local.from_local_datetime(&now.date_naive().and_hms_opt(0, 0, 0).unwrap())
                .earliest().map(|value| value.timestamp_millis()).unwrap_or(now.timestamp_millis());
            let today_ms = (now.timestamp_millis() - midnight).max(0) as u64;
            self.stats.companion_ms = self.stats.companion_ms.saturating_add(elapsed.min(today_ms));
        }
        if !active || wall_elapsed.abs_diff(elapsed as i64) >= 2_000 { self.pressed.clear(); }
        self.last_awake_ms = awake_ms;
        self.last_wall_ms = now.timestamp_millis();
        self.was_active = active;
    }

    /// Keep only transient key codes; count each down/up cycle once.
    fn key(&mut self, code: u16, down: bool, repeat: bool, now: DateTime<Local>) {
        self.rollover(now);
        if !down { self.pressed.remove(&code); return; }
        if self.stats.keyboard_enabled && self.was_active && !repeat && self.pressed.insert(code) {
            self.stats.key_presses = self.stats.key_presses.saturating_add(1);
        }
    }
}

pub(crate) struct Activity {
    tracker: Mutex<Tracker>,
    store: Arc<Store<tauri::Wry>>,
    saving: Mutex<()>,
}

impl Activity {
    /// Read the user's opt-in without retaining any input contents.
    pub(crate) fn enabled(&self) -> bool { self.tracker.lock().unwrap().stats.keyboard_enabled }

    /// Expose listener availability separately from the saved enabled setting.
    pub(crate) fn set_status(&self, status: KeyboardStatus) {
        let mut tracker = self.tracker.lock().unwrap();
        tracker.keyboard_status = if tracker.stats.keyboard_enabled { status } else { KeyboardStatus::Disabled };
    }

    /// Receive a native key transition without converting it to text.
    pub(crate) fn key(&self, code: u16, down: bool, repeat: bool) {
        self.tracker.lock().unwrap().key(code, down, repeat, Local::now());
    }

    /// Discard held-key state when a listener is restarted or loses access.
    pub(crate) fn clear_keys(&self) { self.tracker.lock().unwrap().pressed.clear(); }

    /// Advance time using native awake time and the current session lock state.
    fn tick(&self) {
        let active = platform::session_active();
        self.tracker.lock().unwrap().advance(Local::now(), platform::awake_ms(), active);
    }

    /// Serialize saves so a periodic checkpoint cannot overwrite an exit save.
    pub(crate) fn save(&self) -> Result<(), String> {
        let _saving = self.saving.lock().unwrap();
        self.tick();
        let stats = self.tracker.lock().unwrap().stats.clone();
        self.store.set("today", serde_json::to_value(stats).map_err(|error| error.to_string())?);
        self.store.save().map_err(|error| error.to_string())
    }
}

/// Start one native tracker for the process, independent of webview visibility.
pub(crate) fn init(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let store = app.store(if app.config().identifier.ends_with(".dev") { "activity-stats.dev.json" } else { "activity-stats.json" })?;
    let saved = store.get("today").and_then(|value| serde_json::from_value(value).ok()).unwrap_or_default();
    let activity = Arc::new(Activity { tracker: Mutex::new(Tracker::new(saved, Local::now(), platform::awake_ms(), platform::session_active())),
        store, saving: Mutex::new(()) });
    app.manage(activity.clone());
    let keyboard = activity.clone();
    thread::spawn(move || platform::listen(keyboard));
    thread::spawn(move || {
        let mut ticks = 0;
        loop {
            thread::sleep(Duration::from_secs(1));
            activity.tick();
            ticks += 1;
            if ticks % 15 == 0 {
                if let Err(error) = activity.save() { eprintln!("Activity checkpoint failed: {error}"); }
            }
        }
    });
    Ok(())
}

/// Return one process-wide snapshot for the pet hover panel.
#[tauri::command]
pub(crate) fn get_activity_stats(activity: tauri::State<'_, Arc<Activity>>) -> ActivitySnapshot {
    activity.tick();
    let tracker = activity.tracker.lock().unwrap();
    ActivitySnapshot { stats: tracker.stats.clone(), keyboard_status: tracker.keyboard_status }
}

/// Save the keyboard opt-in and request macOS permission only on user action.
#[tauri::command]
pub(crate) fn set_keyboard_counting(activity: tauri::State<'_, Arc<Activity>>, enabled: bool) -> Result<(), String> {
    {
        let mut tracker = activity.tracker.lock().unwrap();
        tracker.stats.keyboard_enabled = enabled;
        tracker.pressed.clear();
        tracker.keyboard_status = if enabled { KeyboardStatus::Unavailable } else { KeyboardStatus::Disabled };
    }
    activity.save()?;
    if enabled { platform::request_permission(); }
    Ok(())
}

#[cfg(not(any(windows, target_os = "macos")))]
mod platform {
    use super::*;
    /// Report unavailable on unsupported desktop platforms.
    pub fn listen(activity: Arc<Activity>) { activity.set_status(KeyboardStatus::Unavailable); }
    /// Unsupported platforms do not request keyboard access.
    pub fn request_permission() {}
    /// Treat the fallback session as active.
    pub fn session_active() -> bool { true }
    /// Use monotonic process time on fallback platforms.
    pub fn awake_ms() -> u64 {
        static START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
        START.get_or_init(std::time::Instant::now).elapsed().as_millis() as u64
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Build deterministic local dates without depending on the test machine's day.
    fn at(day: u32, hour: u32, minute: u32, second: u32) -> DateTime<Local> {
        Local.with_ymd_and_hms(2026, 11, day, hour, minute, second).unwrap()
    }

    /// Verify multiple held keys, auto-repeat, release, and disabled counting.
    #[test]
    fn counts_transitions_not_repeats() {
        let now = at(13, 12, 0, 0);
        let mut tracker = Tracker::new(DailyStats { keyboard_enabled: true, ..Default::default() }, now, 0, true);
        tracker.key(1, true, false, now);
        tracker.key(1, true, false, now);
        tracker.key(1, true, true, now);
        tracker.key(2, true, false, now);
        assert_eq!(tracker.stats.key_presses, 2);
        tracker.key(1, false, false, now);
        tracker.key(1, true, false, now);
        assert_eq!(tracker.stats.key_presses, 3);
        tracker.stats.keyboard_enabled = false;
        tracker.key(3, true, false, now);
        assert_eq!(tracker.stats.key_presses, 3);
    }

    /// Exclude locked, suspended, and exited intervals from companion time.
    #[test]
    fn excludes_lock_sleep_and_offline_time() {
        let now = at(13, 12, 0, 0);
        let mut tracker = Tracker::new(DailyStats::default(), now, 0, true);
        tracker.advance(at(13, 12, 0, 1), 1000, true);
        assert_eq!(tracker.stats.companion_ms, 1000);
        tracker.advance(at(13, 12, 0, 2), 2000, false);
        tracker.advance(at(13, 12, 30, 0), 1_800_000, false);
        tracker.advance(at(13, 12, 30, 1), 1_801_000, true);
        tracker.advance(at(13, 13, 30, 1), 1_802_000, true);
        assert_eq!(tracker.stats.companion_ms, 1000);
        tracker.advance(at(13, 13, 30, 2), 1_803_000, true);
        assert_eq!(tracker.stats.companion_ms, 2000);
        let restored = Tracker::new(tracker.stats, at(13, 15, 0, 0), 5_000_000, true);
        assert_eq!(restored.stats.companion_ms, 2000);
    }

    /// Keep today's totals and held-key deduplication correct across midnight.
    #[test]
    fn splits_midnight_and_preserves_held_keys() {
        let now = at(13, 23, 59, 59);
        let mut tracker = Tracker::new(DailyStats { keyboard_enabled: true, ..Default::default() }, now, 0, true);
        tracker.key(1, true, false, now);
        tracker.advance(at(14, 0, 0, 1), 2000, true);
        assert_eq!(tracker.stats.companion_ms, 1000);
        assert_eq!(tracker.stats.key_presses, 0);
        tracker.key(1, true, false, at(14, 0, 0, 1));
        assert_eq!(tracker.stats.key_presses, 0);
        tracker.key(1, false, false, at(14, 0, 0, 1));
        tracker.key(1, true, false, at(14, 0, 0, 1));
        assert_eq!(tracker.stats.key_presses, 1);
        let saved = serde_json::to_string(&tracker.stats).unwrap();
        let restored = Tracker::new(serde_json::from_str(&saved).unwrap(), at(14, 1, 0, 0), 10_000, true);
        assert_eq!(restored.stats.key_presses, 1);
        assert_eq!(restored.stats.companion_ms, 1000);
    }

    /// Reset stale totals on restart while preserving the keyboard opt-in.
    #[test]
    fn resets_previous_day_on_restart() {
        let saved = DailyStats { date: "2026-11-13".into(), companion_ms: 42_000,
            key_presses: 123, keyboard_enabled: true };
        let tracker = Tracker::new(saved, at(14, 8, 0, 0), 100_000, true);
        assert_eq!(tracker.stats.date, "2026-11-14");
        assert_eq!(tracker.stats.companion_ms, 0);
        assert_eq!(tracker.stats.key_presses, 0);
        assert!(tracker.stats.keyboard_enabled);
    }
}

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

/// No keyboard/mouse input for this long counts as idle (摸鱼) while unlocked.
const IDLE_AFTER_MS: i64 = 2 * 60 * 1000;
/// A calendar day counts toward streak only after this companion time.
const STREAK_MIN_MS: u64 = 60 * 1000;
/// Cap local day archives to avoid unbounded store growth.
const HISTORY_MAX_DAYS: usize = 400;
/// Cap distinct foreground apps stored for one day.
const APP_USAGE_MAX: usize = 40;

/// Foreground app identity used while attributing the previous tick.
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub(crate) struct AppRef {
    pub name: String,
    pub path: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct AppUsage {
    name: String,
    /// Executable / bundle path for icon lookup; empty for legacy or catch-all rows.
    path: String,
    ms: u64,
}

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct DailyStats {
    date: String,
    companion_ms: u64,
    active_ms: u64,
    idle_ms: u64,
    key_presses: u64,
    mouse_clicks: u64,
    /// Opt-in for keyboard + mouse listening (kept name for existing store files).
    keyboard_enabled: bool,
    /// Opt-in for foreground app name + dwell time; independent from input statistics.
    app_usage_enabled: bool,
    apps: Vec<AppUsage>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct DayRecord {
    date: String,
    companion_ms: u64,
}

/// Keep archived totals independently of the bounded daily history; today is added on read.
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct LifetimeStats {
    archived_companion_ms: u64,
    archived_usage_days: u32,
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
    streak_days: u32,
    total_companion_ms: u64,
    /// Calendar days with companion time ≥ STREAK_MIN_MS (lifetime + today).
    usage_days: u32,
}

struct Tracker {
    stats: DailyStats,
    history: Vec<DayRecord>,
    lifetime: LifetimeStats,
    pressed: HashSet<u16>,
    keyboard_status: KeyboardStatus,
    last_awake_ms: u64,
    last_wall_ms: i64,
    /// Wall clock of the last counted key/mouse input; 0 means none today after rollover.
    last_input_wall_ms: i64,
    /// Foreground app attributed to the interval that just ended.
    foreground_app: Option<AppRef>,
    was_active: bool,
}

impl Tracker {
    /// Restore today's totals without adding time while the app was closed.
    fn new(stats: DailyStats, history: Vec<DayRecord>, now: DateTime<Local>, awake_ms: u64, active: bool, lifetime: Option<LifetimeStats>) -> Self {
        let history_ms = history.iter().fold(0u64, |sum, day| sum.saturating_add(day.companion_ms));
        let history_days = history.iter().filter(|day| day.companion_ms >= STREAK_MIN_MS).count() as u32;
        let mut lifetime = lifetime.unwrap_or_default();
        lifetime.archived_companion_ms = lifetime.archived_companion_ms.max(history_ms);
        lifetime.archived_usage_days = lifetime.archived_usage_days.max(history_days);
        let mut tracker = Self {
            stats,
            history,
            lifetime,
            pressed: HashSet::new(),
            keyboard_status: KeyboardStatus::Disabled,
            last_awake_ms: awake_ms,
            last_wall_ms: now.timestamp_millis(),
            last_input_wall_ms: 0,
            foreground_app: None,
            was_active: active,
        };
        if tracker.stats.keyboard_enabled { tracker.keyboard_status = KeyboardStatus::Unavailable; }
        tracker.rollover(now);
        tracker
    }

    /// Archive yesterday when the local date changes; held keys stay held.
    fn rollover(&mut self, now: DateTime<Local>) {
        let date = now.format("%Y-%m-%d").to_string();
        if self.stats.date == date { return; }
        if !self.stats.date.is_empty() && self.stats.companion_ms > 0 {
            let previous = self.history.iter().find(|day| day.date == self.stats.date);
            self.lifetime.archived_companion_ms = self.lifetime.archived_companion_ms
                .saturating_sub(previous.map_or(0, |day| day.companion_ms)).saturating_add(self.stats.companion_ms);
            self.lifetime.archived_usage_days = self.lifetime.archived_usage_days
                .saturating_sub(if previous.is_some_and(|day| day.companion_ms >= STREAK_MIN_MS) { 1 } else { 0 })
                .saturating_add(if self.stats.companion_ms >= STREAK_MIN_MS { 1 } else { 0 });
            self.history.retain(|day| day.date != self.stats.date);
            self.history.push(DayRecord { date: self.stats.date.clone(), companion_ms: self.stats.companion_ms });
            if self.history.len() > HISTORY_MAX_DAYS {
                let drop = self.history.len() - HISTORY_MAX_DAYS;
                self.history.drain(0..drop);
            }
        }
        let app_usage_enabled = self.stats.app_usage_enabled;
        let keyboard_enabled = self.stats.keyboard_enabled;
        self.stats.date = date;
        self.stats.companion_ms = 0;
        self.stats.active_ms = 0;
        self.stats.idle_ms = 0;
        self.stats.key_presses = 0;
        self.stats.mouse_clicks = 0;
        self.stats.apps.clear();
        self.stats.app_usage_enabled = app_usage_enabled;
        self.stats.keyboard_enabled = keyboard_enabled;
        self.last_input_wall_ms = 0;
        self.foreground_app = None;
    }

    /// Add dwell time keyed by path when present, otherwise by name; never stores window titles.
    fn add_app_ms(apps: &mut Vec<AppUsage>, app: &AppRef, add: u64) {
        if app.name.is_empty() || add == 0 { return; }
        let existing = apps.iter_mut().find(|item| {
            if !app.path.is_empty() && !item.path.is_empty() { item.path == app.path } else { item.name == app.name }
        });
        if let Some(item) = existing {
            item.ms = item.ms.saturating_add(add);
            if item.path.is_empty() && !app.path.is_empty() { item.path = app.path.clone(); }
        } else if apps.len() < APP_USAGE_MAX {
            apps.push(AppUsage { name: app.name.clone(), path: app.path.clone(), ms: add });
        } else if let Some(smallest) = apps.iter_mut().min_by_key(|item| item.ms) {
            // Keep the list bounded by folding tiny entries into a catch-all bucket.
            if smallest.name == "其他" || smallest.ms <= add {
                smallest.name = "其他".into();
                smallest.path.clear();
                smallest.ms = smallest.ms.saturating_add(add);
            }
        }
        apps.sort_by(|left, right| right.ms.cmp(&left.ms).then_with(|| left.name.cmp(&right.name)));
    }

    /// Credit one contiguous awake slice onto the current calendar day (before any rollover).
    fn credit_ms(&mut self, add: u64, segment_end_ms: i64, app: &Option<AppRef>) {
        if add == 0 { return; }
        self.stats.companion_ms = self.stats.companion_ms.saturating_add(add);
        if self.stats.keyboard_enabled {
            let recent = self.last_input_wall_ms > 0
                && segment_end_ms.saturating_sub(self.last_input_wall_ms) <= IDLE_AFTER_MS;
            if recent {
                self.stats.active_ms = self.stats.active_ms.saturating_add(add);
            } else {
                self.stats.idle_ms = self.stats.idle_ms.saturating_add(add);
            }
        }
        if self.stats.app_usage_enabled {
            if let Some(app) = app {
                Self::add_app_ms(&mut self.stats.apps, app, add);
            }
        }
    }

    /// Count awake, unlocked time; split intervals that cross midnight onto both days.
    fn advance(&mut self, now: DateTime<Local>, awake_ms: u64, active: bool, next_app: Option<AppRef>) {
        let elapsed = awake_ms.saturating_sub(self.last_awake_ms);
        let wall_elapsed = now.timestamp_millis() - self.last_wall_ms;
        let prev_app = self.foreground_app.clone();
        let should_count = active && self.was_active && wall_elapsed >= 0 && wall_elapsed.abs_diff(elapsed as i64) < 2_000;
        if should_count && elapsed > 0 {
            let new_date = now.format("%Y-%m-%d").to_string();
            let crossed = !self.stats.date.is_empty() && self.stats.date != new_date;
            if crossed {
                let midnight_ms = Local.from_local_datetime(&now.date_naive().and_hms_opt(0, 0, 0).unwrap())
                    .earliest().map(|value| value.timestamp_millis()).unwrap_or(now.timestamp_millis());
                let today_ms = (now.timestamp_millis() - midnight_ms).max(0) as u64;
                let today_add = elapsed.min(today_ms);
                let yesterday_add = elapsed.saturating_sub(today_add);
                // Keep yesterday's slice on the old day, then archive via rollover.
                self.credit_ms(yesterday_add, midnight_ms, &prev_app);
                self.rollover(now);
                self.credit_ms(today_add, now.timestamp_millis(), &prev_app);
            } else {
                self.rollover(now);
                self.credit_ms(elapsed, now.timestamp_millis(), &prev_app);
            }
        } else {
            self.rollover(now);
        }
        if !active || wall_elapsed.abs_diff(elapsed as i64) >= 2_000 { self.pressed.clear(); }
        self.last_awake_ms = awake_ms;
        self.last_wall_ms = now.timestamp_millis();
        self.was_active = active;
        self.foreground_app = if active && self.stats.app_usage_enabled { next_app } else { None };
    }

    /// Settle time before recording a key transition; keep held-key deduplication across midnight.
    fn key(&mut self, code: u16, down: bool, repeat: bool, now: DateTime<Local>, awake_ms: u64, active: bool) {
        self.advance(now, awake_ms, active, self.foreground_app.clone());
        if !down { self.pressed.remove(&code); return; }
        if self.stats.keyboard_enabled && self.was_active && !repeat && self.pressed.insert(code) {
            self.stats.key_presses = self.stats.key_presses.saturating_add(1);
            self.last_input_wall_ms = now.timestamp_millis();
        }
    }

    /// Settle time before recording a mouse down; never stores coordinates.
    fn mouse_click(&mut self, now: DateTime<Local>, awake_ms: u64, active: bool) {
        self.advance(now, awake_ms, active, self.foreground_app.clone());
        if self.stats.keyboard_enabled && self.was_active {
            self.stats.mouse_clicks = self.stats.mouse_clicks.saturating_add(1);
            self.last_input_wall_ms = now.timestamp_millis();
        }
    }

    /// Add today to durable archived totals without depending on retained daily records.
    fn total_companion_ms(&self) -> u64 {
        self.lifetime.archived_companion_ms.saturating_add(self.stats.companion_ms)
    }

    /// Add today's qualifying day to the durable usage-day count.
    fn usage_days(&self) -> u32 {
        let today = if self.stats.companion_ms >= STREAK_MIN_MS { 1 } else { 0 };
        self.lifetime.archived_usage_days.saturating_add(today)
    }

    /// Count consecutive qualifying days ending today or yesterday.
    fn streak_days(&self, now: DateTime<Local>) -> u32 {
        let today = now.date_naive();
        let start = if self.stats.companion_ms >= STREAK_MIN_MS {
            today
        } else {
            today.pred_opt().unwrap_or(today)
        };
        let mut streak = 0u32;
        let mut cursor = start;
        loop {
            let ms = if cursor == today {
                self.stats.companion_ms
            } else {
                let key = cursor.format("%Y-%m-%d").to_string();
                self.history.iter().find(|day| day.date == key).map(|day| day.companion_ms).unwrap_or(0)
            };
            if ms < STREAK_MIN_MS { break; }
            streak = streak.saturating_add(1);
            match cursor.pred_opt() {
                Some(previous) => cursor = previous,
                None => break,
            }
        }
        streak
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
        self.tracker.lock().unwrap().key(code, down, repeat, Local::now(), platform::awake_ms(), platform::session_active());
    }

    /// Receive a native mouse button down without storing position or target.
    pub(crate) fn mouse_click(&self) {
        self.tracker.lock().unwrap().mouse_click(Local::now(), platform::awake_ms(), platform::session_active());
    }

    /// Discard held-key state when a listener is restarted or loses access.
    pub(crate) fn clear_keys(&self) { self.tracker.lock().unwrap().pressed.clear(); }

    /// Advance time using native awake time, lock state, and optional foreground app name.
    fn tick(&self) {
        let active = platform::session_active();
        let app = if self.tracker.lock().unwrap().stats.app_usage_enabled {
            platform::foreground_app()
        } else {
            None
        };
        self.tracker.lock().unwrap().advance(Local::now(), platform::awake_ms(), active, app);
    }

    /// Serialize saves so a periodic checkpoint cannot overwrite an exit save.
    pub(crate) fn save(&self) -> Result<(), String> {
        let _saving = self.saving.lock().unwrap();
        self.tick();
        let tracker = self.tracker.lock().unwrap();
        self.store.set("today", serde_json::to_value(&tracker.stats).map_err(|error| error.to_string())?);
        self.store.set("history", serde_json::to_value(&tracker.history).map_err(|error| error.to_string())?);
        self.store.set("lifetime", serde_json::to_value(&tracker.lifetime).map_err(|error| error.to_string())?);
        self.store.save().map_err(|error| error.to_string())
    }
}

/// Start one native tracker for the process, independent of webview visibility.
pub(crate) fn init(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let store = app.store(if app.config().identifier.ends_with(".dev") { "activity-stats.dev.json" } else { "activity-stats.json" })?;
    let saved = store.get("today").and_then(|value| serde_json::from_value(value).ok()).unwrap_or_default();
    let history = store.get("history").and_then(|value| serde_json::from_value(value).ok()).unwrap_or_default();
    let lifetime = store.get("lifetime").and_then(|value| serde_json::from_value(value).ok());
    let activity = Arc::new(Activity {
        tracker: Mutex::new(Tracker::new(saved, history, Local::now(), platform::awake_ms(), platform::session_active(), lifetime)),
        store,
        saving: Mutex::new(()),
    });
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
    let now = Local::now();
    ActivitySnapshot {
        stats: tracker.stats.clone(),
        keyboard_status: tracker.keyboard_status,
        streak_days: tracker.streak_days(now),
        total_companion_ms: tracker.total_companion_ms(),
        usage_days: tracker.usage_days(),
    }
}

/// Save the input-statistics opt-in and request macOS permission only on user action.
#[tauri::command]
pub(crate) fn set_keyboard_counting(activity: tauri::State<'_, Arc<Activity>>, enabled: bool) -> Result<(), String> {
    {
        let mut tracker = activity.tracker.lock().unwrap();
        tracker.stats.keyboard_enabled = enabled;
        tracker.pressed.clear();
        tracker.last_input_wall_ms = 0;
        tracker.keyboard_status = if enabled { KeyboardStatus::Unavailable } else { KeyboardStatus::Disabled };
    }
    activity.save()?;
    if enabled { platform::request_permission(); }
    Ok(())
}

/// Save the independent foreground-app usage opt-in; names only, never window titles.
#[tauri::command]
pub(crate) fn set_app_usage_counting(activity: tauri::State<'_, Arc<Activity>>, enabled: bool) -> Result<(), String> {
    {
        let mut tracker = activity.tracker.lock().unwrap();
        tracker.stats.app_usage_enabled = enabled;
        if !enabled { tracker.foreground_app = None; }
    }
    activity.save()?;
    Ok(())
}

/// Clear today's foreground-app dwell list without turning the opt-in off.
#[tauri::command]
pub(crate) fn clear_app_usage(activity: tauri::State<'_, Arc<Activity>>) -> Result<(), String> {
    {
        let mut tracker = activity.tracker.lock().unwrap();
        tracker.stats.apps.clear();
        tracker.foreground_app = None;
    }
    activity.save()?;
    Ok(())
}

/// Return a PNG data URL for one executable / bundle path; never reads window titles.
#[tauri::command]
pub(crate) fn get_app_icon(path: String) -> Option<String> {
    if path.is_empty() { return None; }
    platform::app_icon_data_url(&path)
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
    /// Unsupported platforms do not report a foreground app.
    pub fn foreground_app() -> Option<AppRef> { None }
    /// Unsupported platforms cannot extract app icons.
    pub fn app_icon_data_url(_path: &str) -> Option<String> { None }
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
        let mut tracker = Tracker::new(DailyStats { keyboard_enabled: true, ..Default::default() }, vec![], now, 0, true, None);
        tracker.key(1, true, false, now, 0, true);
        tracker.key(1, true, false, now, 0, true);
        tracker.key(1, true, true, now, 0, true);
        tracker.key(2, true, false, now, 0, true);
        assert_eq!(tracker.stats.key_presses, 2);
        tracker.key(1, false, false, now, 0, true);
        tracker.key(1, true, false, now, 0, true);
        assert_eq!(tracker.stats.key_presses, 3);
        tracker.stats.keyboard_enabled = false;
        tracker.key(3, true, false, now, 0, true);
        assert_eq!(tracker.stats.key_presses, 3);
    }

    /// Count mouse downs only while input statistics are enabled.
    #[test]
    fn counts_mouse_clicks_when_enabled() {
        let now = at(13, 12, 0, 0);
        let mut tracker = Tracker::new(DailyStats { keyboard_enabled: true, ..Default::default() }, vec![], now, 0, true, None);
        tracker.mouse_click(now, 0, true);
        tracker.mouse_click(now, 0, true);
        assert_eq!(tracker.stats.mouse_clicks, 2);
        tracker.stats.keyboard_enabled = false;
        tracker.mouse_click(now, 0, true);
        assert_eq!(tracker.stats.mouse_clicks, 2);
    }

    /// Exclude locked, suspended, and exited intervals from companion time.
    #[test]
    fn excludes_lock_sleep_and_offline_time() {
        let now = at(13, 12, 0, 0);
        let mut tracker = Tracker::new(DailyStats::default(), vec![], now, 0, true, None);
        tracker.advance(at(13, 12, 0, 1), 1000, true, None);
        assert_eq!(tracker.stats.companion_ms, 1000);
        tracker.advance(at(13, 12, 0, 2), 2000, false, None);
        tracker.advance(at(13, 12, 30, 0), 1_800_000, false, None);
        tracker.advance(at(13, 12, 30, 1), 1_801_000, true, None);
        tracker.advance(at(13, 13, 30, 1), 1_802_000, true, None);
        assert_eq!(tracker.stats.companion_ms, 1000);
        tracker.advance(at(13, 13, 30, 2), 1_803_000, true, None);
        assert_eq!(tracker.stats.companion_ms, 2000);
        let restored = Tracker::new(tracker.stats, vec![], at(13, 15, 0, 0), 5_000_000, true, None);
        assert_eq!(restored.stats.companion_ms, 2000);
    }

    /// Split unlocked time into active vs idle using the two-minute input window.
    #[test]
    fn splits_active_and_idle_after_input_gap() {
        let now = at(13, 12, 0, 0);
        let mut tracker = Tracker::new(DailyStats { keyboard_enabled: true, ..Default::default() }, vec![], now, 0, true, None);
        tracker.key(1, true, false, now, 0, true);
        tracker.advance(at(13, 12, 0, 30), 30_000, true, None);
        assert_eq!(tracker.stats.active_ms, 30_000);
        assert_eq!(tracker.stats.idle_ms, 0);
        tracker.advance(at(13, 12, 3, 0), 180_000, true, None);
        assert_eq!(tracker.stats.active_ms, 30_000);
        assert_eq!(tracker.stats.idle_ms, 150_000);
        assert_eq!(tracker.stats.companion_ms, 180_000);
    }

    /// Attribute unlocked intervals to the previous foreground app path / name only.
    #[test]
    fn counts_foreground_app_dwell() {
        let now = at(13, 12, 0, 0);
        let mut tracker = Tracker::new(DailyStats { app_usage_enabled: true, ..Default::default() }, vec![], now, 0, true, None);
        tracker.advance(at(13, 12, 0, 1), 1000, true, Some(AppRef { name: "Code".into(), path: "C:\\Code.exe".into() }));
        assert!(tracker.stats.apps.is_empty());
        tracker.advance(at(13, 12, 0, 11), 11_000, true, Some(AppRef { name: "Chrome".into(), path: "C:\\Chrome.exe".into() }));
        assert_eq!(tracker.stats.apps, vec![AppUsage { name: "Code".into(), path: "C:\\Code.exe".into(), ms: 10_000 }]);
        tracker.advance(at(13, 12, 0, 21), 21_000, true, Some(AppRef { name: "Chrome".into(), path: "C:\\Chrome.exe".into() }));
        assert_eq!(tracker.stats.apps, vec![
            AppUsage { name: "Chrome".into(), path: "C:\\Chrome.exe".into(), ms: 10_000 },
            AppUsage { name: "Code".into(), path: "C:\\Code.exe".into(), ms: 10_000 },
        ]);
    }

    /// Keep today's totals and held-key deduplication correct across midnight.
    #[test]
    fn splits_midnight_and_preserves_held_keys() {
        let now = at(13, 23, 59, 59);
        let mut tracker = Tracker::new(
            DailyStats { date: "2026-11-13".into(), keyboard_enabled: true, companion_ms: 90_000, ..Default::default() },
            vec![],
            now,
            0,
            true,
            None,
        );
        tracker.key(1, true, false, now, 0, true);
        tracker.advance(at(14, 0, 0, 1), 2000, true, None);
        assert_eq!(tracker.stats.date, "2026-11-14");
        assert_eq!(tracker.stats.companion_ms, 1000);
        assert_eq!(tracker.stats.key_presses, 0);
        // Pre-midnight 1s must land on yesterday before rollover archives it.
        assert_eq!(tracker.history.last().map(|day| (day.date.as_str(), day.companion_ms)), Some(("2026-11-13", 91_000)));
        tracker.key(1, true, false, at(14, 0, 0, 1), 2000, true);
        assert_eq!(tracker.stats.key_presses, 0);
        tracker.key(1, false, false, at(14, 0, 0, 1), 2000, true);
        tracker.key(1, true, false, at(14, 0, 0, 1), 2000, true);
        assert_eq!(tracker.stats.key_presses, 1);
        let saved = serde_json::to_string(&tracker.stats).unwrap();
        let restored = Tracker::new(serde_json::from_str(&saved).unwrap(), tracker.history.clone(), at(14, 1, 0, 0), 10_000, true, None);
        assert_eq!(restored.stats.key_presses, 1);
        assert_eq!(restored.stats.companion_ms, 1000);
    }

    /// A tick spanning 23:59→00:01 must split companion time onto both calendar days.
    #[test]
    fn splits_midnight_interval_across_both_days() {
        let start = at(13, 23, 59, 0);
        let mut tracker = Tracker::new(
            DailyStats { date: "2026-11-13".into(), companion_ms: 10_000, ..Default::default() },
            vec![],
            start,
            0,
            true,
            None,
        );
        tracker.advance(at(14, 0, 1, 0), 120_000, true, None);
        assert_eq!(tracker.history.last().map(|day| (day.date.as_str(), day.companion_ms)), Some(("2026-11-13", 70_000)));
        assert_eq!(tracker.stats.date, "2026-11-14");
        assert_eq!(tracker.stats.companion_ms, 60_000);
        assert_eq!(tracker.total_companion_ms(), 130_000);
    }

    /// Settle the previous day before any key transition can roll input counters over.
    #[test]
    fn midnight_input_key_preserves_time_and_held_keys() {
        for (down, repeat) in [(true, false), (false, false), (true, true)] {
            let start = at(13, 23, 59, 59);
            let mut tracker = Tracker::new(
                DailyStats { date: "2026-11-13".into(), companion_ms: 90_000, keyboard_enabled: true, app_usage_enabled: true, ..Default::default() },
                vec![], start, 0, true, None,
            );
            let app = AppRef { name: "Code".into(), path: "C:\\Code.exe".into() };
            tracker.foreground_app = Some(app.clone());
            tracker.key(1, true, false, start, 0, true);
            tracker.key(1, down, repeat, at(14, 0, 0, 1), 2000, true);
            assert_eq!(tracker.history, vec![DayRecord { date: "2026-11-13".into(), companion_ms: 91_000 }]);
            assert_eq!(tracker.stats.date, "2026-11-14");
            assert_eq!(tracker.stats.companion_ms, 1000);
            assert_eq!(tracker.stats.key_presses, 0);
            assert_eq!(tracker.pressed.contains(&1), down);
            tracker.key(2, true, false, at(14, 0, 0, 1), 2000, true);
            tracker.advance(at(14, 0, 0, 2), 3000, true, Some(app.clone()));
            assert_eq!(tracker.stats.key_presses, 1);
            assert_eq!(tracker.total_companion_ms(), 93_000);
            assert_eq!(tracker.stats.apps, vec![AppUsage { name: app.name, path: app.path, ms: 2000 }]);
        }
    }

    /// Keep both days' time and today's click count when the mouse arrives before a tick.
    #[test]
    fn midnight_input_mouse_preserves_time_and_clicks() {
        let start = at(13, 23, 59, 59);
        let mut tracker = Tracker::new(
            DailyStats { date: "2026-11-13".into(), companion_ms: 90_000, keyboard_enabled: true, mouse_clicks: 9, ..Default::default() },
            vec![], start, 0, true, None,
        );
        tracker.mouse_click(start, 0, true);
        tracker.mouse_click(at(14, 0, 0, 1), 2000, true);
        assert_eq!(tracker.history, vec![DayRecord { date: "2026-11-13".into(), companion_ms: 91_000 }]);
        assert_eq!(tracker.stats.date, "2026-11-14");
        assert_eq!(tracker.stats.companion_ms, 1000);
        assert_eq!(tracker.stats.mouse_clicks, 1);
        tracker.advance(at(14, 0, 0, 2), 3000, true, None);
        assert_eq!(tracker.stats.active_ms, 1000);
        assert_eq!(tracker.stats.idle_ms, 1000);
        assert_eq!(tracker.total_companion_ms(), 93_000);
    }

    /// An input after midnight must not turn sleep or locked time into companion time.
    #[test]
    fn midnight_input_excludes_sleep_and_lock() {
        for mouse in [false, true] {
            for (awake_ms, active) in [(1000, true), (601_000, false)] {
                let mut tracker = Tracker::new(
                    DailyStats { date: "2026-11-13".into(), companion_ms: 90_000, keyboard_enabled: true, ..Default::default() },
                    vec![], at(13, 23, 59, 59), 0, true, None,
                );
                if mouse {
                    tracker.mouse_click(at(14, 0, 10, 0), awake_ms, active);
                } else {
                    tracker.key(1, true, false, at(14, 0, 10, 0), awake_ms, active);
                }
                assert_eq!(tracker.stats.date, "2026-11-14");
                assert_eq!(tracker.history, vec![DayRecord { date: "2026-11-13".into(), companion_ms: 90_000 }]);
                assert_eq!(tracker.stats.companion_ms, 0);
                assert_eq!(tracker.total_companion_ms(), 90_000);
                assert_eq!(tracker.stats.key_presses + tracker.stats.mouse_clicks, if active { 1 } else { 0 });
            }
        }
    }

    /// Reset stale totals on restart while preserving the input opt-in and archiving history.
    #[test]
    fn resets_previous_day_on_restart() {
        let saved = DailyStats {
            date: "2026-11-13".into(),
            companion_ms: 42_000,
            key_presses: 123,
            mouse_clicks: 9,
            keyboard_enabled: true,
            ..Default::default()
        };
        let tracker = Tracker::new(saved, vec![], at(14, 8, 0, 0), 100_000, true, None);
        assert_eq!(tracker.stats.date, "2026-11-14");
        assert_eq!(tracker.stats.companion_ms, 0);
        assert_eq!(tracker.stats.key_presses, 0);
        assert_eq!(tracker.stats.mouse_clicks, 0);
        assert!(tracker.stats.keyboard_enabled);
        assert_eq!(tracker.history, vec![DayRecord { date: "2026-11-13".into(), companion_ms: 42_000 }]);
    }

    /// Seed legacy lifetime totals once, then restore without counting archived days twice.
    #[test]
    fn migrates_lifetime_from_legacy_history_and_restarts() {
        let history = vec![
            DayRecord { date: "2026-11-12".into(), companion_ms: 30_000 },
            DayRecord { date: "2026-11-13".into(), companion_ms: 120_000 },
        ];
        let saved = DailyStats { date: "2026-11-14".into(), companion_ms: 60_000, ..Default::default() };
        let tracker = Tracker::new(saved, history, at(14, 8, 0, 0), 0, true, None);
        assert_eq!(tracker.total_companion_ms(), 210_000);
        assert_eq!(tracker.usage_days(), 2);
        let lifetime = serde_json::from_str(&serde_json::to_string(&tracker.lifetime).unwrap()).unwrap();
        let restored = Tracker::new(tracker.stats, tracker.history, at(15, 8, 0, 0), 0, true, Some(lifetime));
        assert_eq!(restored.total_companion_ms(), 210_000);
        assert_eq!(restored.usage_days(), 2);
        let restarted = Tracker::new(restored.stats, restored.history, at(15, 9, 0, 0), 0, true, Some(restored.lifetime));
        assert_eq!(restarted.total_companion_ms(), 210_000);
        assert_eq!(restarted.usage_days(), 2);
    }

    /// Pruning the 401st daily record must preserve all lifetime time and qualifying days.
    #[test]
    fn lifetime_survives_history_pruning_and_restart() {
        let now = at(14, 8, 0, 0);
        let history = (1..=HISTORY_MAX_DAYS).rev().map(|days| DayRecord {
            date: (now.date_naive() - chrono::Duration::days(days as i64)).to_string(),
            companion_ms: 60_000,
        }).collect();
        let saved = DailyStats { date: "2026-11-14".into(), companion_ms: 120_000, ..Default::default() };
        let mut tracker = Tracker::new(saved, history, now, 0, true, None);
        assert_eq!(tracker.usage_days(), 401);
        tracker.rollover(at(15, 8, 0, 0));
        assert_eq!(tracker.history.len(), HISTORY_MAX_DAYS);
        assert_eq!(tracker.total_companion_ms(), 24_120_000);
        let restored = Tracker::new(tracker.stats, tracker.history, at(15, 9, 0, 0), 0, true, Some(tracker.lifetime));
        assert_eq!(restored.total_companion_ms(), 24_120_000);
        assert_eq!(restored.usage_days(), 401);
    }

    /// Clearing retained daily details must not reset separately persisted lifetime totals.
    #[test]
    fn lifetime_survives_empty_history() {
        let lifetime = LifetimeStats { archived_companion_ms: 50_000_000, archived_usage_days: 700 };
        let tracker = Tracker::new(DailyStats::default(), vec![], at(14, 8, 0, 0), 0, true, Some(lifetime));
        assert_eq!(tracker.total_companion_ms(), 50_000_000);
        assert_eq!(tracker.usage_days(), 700);
    }

    /// Streak includes today only after the one-minute threshold; otherwise ends at yesterday.
    #[test]
    fn computes_streak_and_total() {
        let history = vec![
            DayRecord { date: "2026-11-12".into(), companion_ms: 60_000 },
            DayRecord { date: "2026-11-13".into(), companion_ms: 120_000 },
        ];
        let mut tracker = Tracker::new(
            DailyStats { date: "2026-11-14".into(), companion_ms: 30_000, ..Default::default() },
            history,
            at(14, 8, 0, 0),
            0,
            true,
            None,
        );
        assert_eq!(tracker.streak_days(at(14, 8, 0, 0)), 2);
        assert_eq!(tracker.total_companion_ms(), 210_000);
        assert_eq!(tracker.usage_days(), 2); // today 30s does not qualify
        tracker.stats.companion_ms = 60_000;
        assert_eq!(tracker.streak_days(at(14, 8, 0, 0)), 3);
        assert_eq!(tracker.total_companion_ms(), 240_000);
        assert_eq!(tracker.usage_days(), 3);
    }

}

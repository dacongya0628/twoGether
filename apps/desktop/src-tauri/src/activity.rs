use chrono::{DateTime, Duration as ChronoDuration, Local, NaiveDate, TimeZone};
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

/// No keyboard / mouse input within this window counts as idle (摸鱼).
const IDLE_AFTER_MS: i64 = 2 * 60 * 1000;
/// A calendar day counts toward the streak once companion time reaches this.
const DAY_QUALIFY_MS: u64 = 60 * 1000;
/// Keep roughly one year of archived days for streak and totals.
const HISTORY_KEEP: usize = 400;

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct DailyStats {
    date: String,
    companion_ms: u64,
    active_ms: u64,
    idle_ms: u64,
    key_presses: u64,
    mouse_clicks: u64,
    /// Opt-in for both keyboard and mouse counts (legacy JSON key retained).
    keyboard_enabled: bool,
}

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct DayRecord {
    date: String,
    companion_ms: u64,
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
    history_companion_ms: u64,
}

struct Tracker {
    stats: DailyStats,
    history: Vec<DayRecord>,
    pressed: HashSet<u16>,
    keyboard_status: KeyboardStatus,
    last_awake_ms: u64,
    last_wall_ms: i64,
    last_input_ms: Option<i64>,
    was_active: bool,
}

impl Tracker {
    /// Restore today's totals without adding time while the app was closed.
    fn new(stats: DailyStats, history: Vec<DayRecord>, now: DateTime<Local>, awake_ms: u64, active: bool) -> Self {
        let mut tracker = Self {
            stats,
            history: normalize_history(history),
            pressed: HashSet::new(),
            keyboard_status: KeyboardStatus::Disabled,
            last_awake_ms: awake_ms,
            last_wall_ms: now.timestamp_millis(),
            last_input_ms: None,
            was_active: active,
        };
        if tracker.stats.keyboard_enabled { tracker.keyboard_status = KeyboardStatus::Unavailable; }
        tracker.rollover(now);
        tracker
    }

    /// Archive yesterday when the local date changes; held keys stay pressed across midnight.
    fn rollover(&mut self, now: DateTime<Local>) {
        let date = now.format("%Y-%m-%d").to_string();
        if self.stats.date == date { return; }
        if !self.stats.date.is_empty() && self.stats.companion_ms > 0 {
            upsert_history(&mut self.history, DayRecord {
                date: self.stats.date.clone(),
                companion_ms: self.stats.companion_ms,
            });
        }
        let enabled = self.stats.keyboard_enabled;
        self.stats = DailyStats { date, keyboard_enabled: enabled, ..Default::default() };
        self.last_input_ms = None;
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
            let add = elapsed.min(today_ms);
            self.stats.companion_ms = self.stats.companion_ms.saturating_add(add);
            if self.is_input_active(now.timestamp_millis()) {
                self.stats.active_ms = self.stats.active_ms.saturating_add(add);
            } else {
                self.stats.idle_ms = self.stats.idle_ms.saturating_add(add);
            }
        }
        if !active || wall_elapsed.abs_diff(elapsed as i64) >= 2_000 { self.pressed.clear(); }
        self.last_awake_ms = awake_ms;
        self.last_wall_ms = now.timestamp_millis();
        self.was_active = active;
    }

    /// True when the last counted input was within the idle threshold.
    fn is_input_active(&self, now_ms: i64) -> bool {
        self.last_input_ms.is_some_and(|at| now_ms.saturating_sub(at) < IDLE_AFTER_MS)
    }

    /// Keep only transient key codes; count each down/up cycle once.
    fn key(&mut self, code: u16, down: bool, repeat: bool, now: DateTime<Local>) {
        self.rollover(now);
        if !down { self.pressed.remove(&code); return; }
        if !(self.stats.keyboard_enabled && self.was_active && !repeat && self.pressed.insert(code)) { return; }
        self.stats.key_presses = self.stats.key_presses.saturating_add(1);
        self.last_input_ms = Some(now.timestamp_millis());
    }

    /// Count one physical mouse button down; coordinates are never retained.
    fn mouse_click(&mut self, now: DateTime<Local>) {
        self.rollover(now);
        if !(self.stats.keyboard_enabled && self.was_active) { return; }
        self.stats.mouse_clicks = self.stats.mouse_clicks.saturating_add(1);
        self.last_input_ms = Some(now.timestamp_millis());
    }

    /// Sum archived days plus today's companion time.
    fn history_companion_ms(&self) -> u64 {
        self.history.iter().fold(self.stats.companion_ms, |sum, day| sum.saturating_add(day.companion_ms))
    }

    /// Walk backward from today across archived days that meet the qualify threshold.
    fn streak_days(&self, now: DateTime<Local>) -> u32 {
        let Some(mut cursor) = NaiveDate::parse_from_str(&self.stats.date, "%Y-%m-%d").ok()
            .or_else(|| Some(now.date_naive())) else { return 0; };
        let mut streak = 0u32;
        loop {
            let key = cursor.format("%Y-%m-%d").to_string();
            let ms = if key == self.stats.date {
                self.stats.companion_ms
            } else {
                self.history.iter().find(|day| day.date == key).map(|day| day.companion_ms).unwrap_or(0)
            };
            if ms < DAY_QUALIFY_MS { break; }
            streak = streak.saturating_add(1);
            let Some(previous) = cursor.checked_sub_signed(ChronoDuration::days(1)) else { break; };
            cursor = previous;
        }
        streak
    }
}

/// Merge one day into history and drop entries older than the keep window.
fn upsert_history(history: &mut Vec<DayRecord>, day: DayRecord) {
    if let Some(existing) = history.iter_mut().find(|item| item.date == day.date) {
        existing.companion_ms = day.companion_ms;
    } else {
        history.push(day);
    }
    *history = normalize_history(std::mem::take(history));
}

/// Sort by date, drop empty dates, and keep the newest HISTORY_KEEP rows.
fn normalize_history(mut history: Vec<DayRecord>) -> Vec<DayRecord> {
    history.retain(|day| !day.date.is_empty() && day.companion_ms > 0);
    history.sort_by(|left, right| left.date.cmp(&right.date));
    history.dedup_by(|left, right| left.date == right.date);
    if history.len() > HISTORY_KEEP {
        history.drain(0..history.len() - HISTORY_KEEP);
    }
    history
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

    /// Receive a native mouse button down without storing coordinates.
    pub(crate) fn mouse_click(&self) {
        self.tracker.lock().unwrap().mouse_click(Local::now());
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
        let tracker = self.tracker.lock().unwrap();
        self.store.set("today", serde_json::to_value(&tracker.stats).map_err(|error| error.to_string())?);
        self.store.set("history", serde_json::to_value(&tracker.history).map_err(|error| error.to_string())?);
        drop(tracker);
        self.store.save().map_err(|error| error.to_string())
    }
}

/// Start one native tracker for the process, independent of webview visibility.
pub(crate) fn init(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let store = app.store(if app.config().identifier.ends_with(".dev") { "activity-stats.dev.json" } else { "activity-stats.json" })?;
    let saved = store.get("today").and_then(|value| serde_json::from_value(value).ok()).unwrap_or_default();
    let history = store.get("history").and_then(|value| serde_json::from_value(value).ok()).unwrap_or_default();
    let activity = Arc::new(Activity {
        tracker: Mutex::new(Tracker::new(saved, history, Local::now(), platform::awake_ms(), platform::session_active())),
        store,
        saving: Mutex::new(()),
    });
    app.manage(activity.clone());
    let input = activity.clone();
    thread::spawn(move || platform::listen(input));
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
        history_companion_ms: tracker.history_companion_ms(),
    }
}

/// Save the input opt-in and request macOS permission only on user action.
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
    /// Unsupported platforms do not request input access.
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
        let mut tracker = Tracker::new(DailyStats { keyboard_enabled: true, ..Default::default() }, vec![], now, 0, true);
        tracker.key(1, true, false, now);
        tracker.key(1, true, false, now);
        tracker.key(1, true, true, now);
        tracker.key(2, true, false, now);
        assert_eq!(tracker.stats.key_presses, 2);
        tracker.key(1, false, false, now);
        tracker.key(1, true, false, now);
        assert_eq!(tracker.stats.key_presses, 3);
        tracker.mouse_click(now);
        assert_eq!(tracker.stats.mouse_clicks, 1);
        tracker.stats.keyboard_enabled = false;
        tracker.key(3, true, false, now);
        tracker.mouse_click(now);
        assert_eq!(tracker.stats.key_presses, 3);
        assert_eq!(tracker.stats.mouse_clicks, 1);
    }

    /// Exclude locked, suspended, and exited intervals from companion time.
    #[test]
    fn excludes_lock_sleep_and_offline_time() {
        let now = at(13, 12, 0, 0);
        let mut tracker = Tracker::new(DailyStats::default(), vec![], now, 0, true);
        tracker.advance(at(13, 12, 0, 1), 1000, true);
        assert_eq!(tracker.stats.companion_ms, 1000);
        tracker.advance(at(13, 12, 0, 2), 2000, false);
        tracker.advance(at(13, 12, 30, 0), 1_800_000, false);
        tracker.advance(at(13, 12, 30, 1), 1_801_000, true);
        tracker.advance(at(13, 13, 30, 1), 1_802_000, true);
        assert_eq!(tracker.stats.companion_ms, 1000);
        tracker.advance(at(13, 13, 30, 2), 1_803_000, true);
        assert_eq!(tracker.stats.companion_ms, 2000);
        let restored = Tracker::new(tracker.stats, vec![], at(13, 15, 0, 0), 5_000_000, true);
        assert_eq!(restored.stats.companion_ms, 2000);
    }

    /// Without recent input, companion time accumulates as idle; input flips later ticks to active.
    #[test]
    fn splits_active_and_idle_by_recent_input() {
        let now = at(13, 12, 0, 0);
        let mut tracker = Tracker::new(DailyStats { keyboard_enabled: true, ..Default::default() }, vec![], now, 0, true);
        tracker.advance(at(13, 12, 0, 1), 1000, true);
        assert_eq!(tracker.stats.idle_ms, 1000);
        assert_eq!(tracker.stats.active_ms, 0);
        tracker.key(1, true, false, at(13, 12, 0, 1));
        tracker.advance(at(13, 12, 0, 2), 2000, true);
        assert_eq!(tracker.stats.active_ms, 1000);
        tracker.advance(at(13, 12, 3, 2), 182_000, true);
        assert_eq!(tracker.stats.idle_ms, 181_000);
        assert_eq!(tracker.stats.active_ms, 1000);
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
        );
        tracker.key(1, true, false, now);
        tracker.advance(at(14, 0, 0, 1), 2000, true);
        assert_eq!(tracker.stats.date, "2026-11-14");
        assert_eq!(tracker.stats.companion_ms, 1000);
        assert_eq!(tracker.stats.key_presses, 0);
        assert_eq!(tracker.history.last().map(|day| day.companion_ms), Some(90_000));
        tracker.key(1, true, false, at(14, 0, 0, 1));
        assert_eq!(tracker.stats.key_presses, 0);
        tracker.key(1, false, false, at(14, 0, 0, 1));
        tracker.key(1, true, false, at(14, 0, 0, 1));
        assert_eq!(tracker.stats.key_presses, 1);
        let saved = serde_json::to_string(&tracker.stats).unwrap();
        let restored = Tracker::new(serde_json::from_str(&saved).unwrap(), tracker.history.clone(), at(14, 1, 0, 0), 10_000, true);
        assert_eq!(restored.stats.key_presses, 1);
        assert_eq!(restored.stats.companion_ms, 1000);
        assert_eq!(restored.history_companion_ms(), 91_000);
    }

    /// Reset stale totals on restart while preserving the input opt-in and history.
    #[test]
    fn resets_previous_day_on_restart() {
        let saved = DailyStats { date: "2026-11-13".into(), companion_ms: 42_000,
            key_presses: 123, mouse_clicks: 9, keyboard_enabled: true, ..Default::default() };
        let tracker = Tracker::new(saved, vec![], at(14, 8, 0, 0), 100_000, true);
        assert_eq!(tracker.stats.date, "2026-11-14");
        assert_eq!(tracker.stats.companion_ms, 0);
        assert_eq!(tracker.stats.key_presses, 0);
        assert_eq!(tracker.stats.mouse_clicks, 0);
        assert!(tracker.stats.keyboard_enabled);
        assert_eq!(tracker.history.last().map(|day| (day.date.as_str(), day.companion_ms)), Some(("2026-11-13", 42_000)));
    }

    /// Streak requires at least one minute and walks contiguous calendar days.
    #[test]
    fn computes_streak_with_one_minute_threshold() {
        let now = at(14, 8, 0, 0);
        let history = vec![
            DayRecord { date: "2026-11-12".into(), companion_ms: 60_000 },
            DayRecord { date: "2026-11-13".into(), companion_ms: 59_999 },
        ];
        let mut tracker = Tracker::new(
            DailyStats { date: "2026-11-14".into(), companion_ms: 60_000, ..Default::default() },
            history,
            now,
            0,
            true,
        );
        assert_eq!(tracker.streak_days(now), 1);
        tracker.history.push(DayRecord { date: "2026-11-13".into(), companion_ms: 60_000 });
        tracker.history = normalize_history(std::mem::take(&mut tracker.history));
        assert_eq!(tracker.streak_days(now), 3);
    }
}

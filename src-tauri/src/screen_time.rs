//! Opt-in foreground time, independent of performance sampling. No input hooks,
//! window titles, history, report export, tray snapshots or remote interfaces.
use chrono::{Local, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    path::PathBuf,
    sync::{Arc, Mutex},
    thread,
    time::Duration,
};
use tauri::{Manager, State, WebviewWindow};
use windows_sys::Win32::System::WindowsProgramming::QueryUnbiasedInterruptTime;

use crate::{
    screen_browser::{self as browser, BrowserEvent},
    screen_foreground::{self, Focus},
    screen_store::{Row, Store},
};

const FRESH_MS: i64 = 4500;
const FAILED: &str = "screenTimeUnavailable";
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Prefs {
    enabled: bool,
    paused: bool,
    sites: bool,
    retention_days: u32,
}
impl Default for Prefs {
    fn default() -> Self {
        Self {
            enabled: false,
            paused: false,
            sites: false,
            retention_days: 365,
        }
    }
}
impl Prefs {
    fn active(self) -> bool {
        self.enabled && !self.paused
    }
    fn valid(self) -> bool {
        matches!(self.retention_days, 7 | 30 | 90 | 365 | 730)
            && (self.enabled || (!self.paused && !self.sites))
    }
}

#[derive(Clone, Copy, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Settings {
    prefs: Prefs,
    started_at: Option<i64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    prefs: Prefs,
    started_at: Option<i64>,
    rows: Vec<Row>,
    registered: bool,
    connected: bool,
    error: bool,
}

fn now() -> i64 {
    Utc::now().timestamp_millis()
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Target {
    focus: Focus,
    site: Option<String>,
    revision: u64,
}

struct Stamp {
    wall: i64,
    awake: i64,
    confirmed: i64,
    target: Target,
}

#[derive(Default)]
struct Timeline {
    previous: Option<Stamp>,
    credited_until: i64,
}

impl Timeline {
    // Credit only intervals bracketed by two matching observations. A missing
    // sample interrupts continuity. Never reconstruct the gap following restart.
    fn observe(&mut self, sample: Option<Stamp>) -> Option<(i64, i64, Target)> {
        let before = std::mem::replace(&mut self.previous, sample);
        let after = self.previous.as_ref()?;
        let Some(before) = before else {
            self.credited_until = after.wall;
            return None;
        };
        let elapsed = after.wall.checked_sub(before.wall)?;
        let awake = after.awake.checked_sub(before.awake)?;
        if before.target != after.target
            || !(1..=2500).contains(&elapsed)
            || awake <= 0
            || awake.abs_diff(elapsed) > 100
        {
            self.credited_until = after.wall;
            return None;
        }
        // The browser heartbeat and the foreground poll have different cadences.
        // Defer site time until another affirmative heartbeat brackets it. Blur,
        // a private tab, a changed hostname, a stalled worker or lock loses the
        // unconfirmed tail, even if the browser PID stays the same.
        let end = after.confirmed.min(after.wall);
        if end <= self.credited_until {
            return None;
        }
        let start = std::mem::replace(&mut self.credited_until, end);
        (end - start <= 5000).then_some((start, end, before.target))
    }
}

struct Tab {
    host: Option<String>,
    at: i64,
    revision: u64,
}
#[derive(Default)]
struct Sites {
    after: i64,
    tabs: HashMap<u32, Tab>,
    rev: u64,
}

impl Sites {
    fn accept(&mut self, event: BrowserEvent, wall: i64) -> bool {
        let Ok(at) = i64::try_from(event.at_ms) else {
            return false;
        };
        let pid = event.browser_pid;
        // A broken native port must not look like an idle, connected window.
        if event.disconnected {
            self.tabs.remove(&pid);
            return true;
        }
        if pid == 0 || at <= self.after || at > wall || wall - at > FRESH_MS {
            return false;
        }
        self.tabs.retain(|_, tab| wall - tab.at <= FRESH_MS);
        let old = self.tabs.get(&pid);
        if old.is_some_and(|v| at <= v.at) || (old.is_none() && self.tabs.len() >= 8) {
            return false;
        }
        let revision = match old {
            Some(v) if v.host == event.host => v.revision,
            _ => {
                self.rev = self.rev.wrapping_add(1);
                self.rev
            }
        };
        self.tabs.insert(
            pid,
            Tab {
                host: event.host,
                at,
                revision,
            },
        );
        true
    }
    fn fresh(&self, wall: i64) -> bool {
        self.tabs
            .values()
            .any(|v| (0..=FRESH_MS).contains(&(wall - v.at)))
    }
    fn target(&self, focus: Focus, wall: i64, sites: bool) -> Option<Target> {
        // Do not infer public/private browsing from a title. An unconfirmed
        // browser interval contributes neither an app nor a site duration.
        match focus.app.as_str() {
            "chrome.exe" | "msedge.exe" if sites => {
                let tab = self.tabs.get(&focus.pid)?;
                if !(0..=FRESH_MS).contains(&(wall - tab.at)) {
                    return None;
                }
                Some(Target {
                    focus,
                    site: Some(tab.host.clone()?),
                    revision: tab.revision,
                })
            }
            "chrome.exe" | "msedge.exe" | "firefox.exe" | "brave.exe" | "opera.exe"
            | "vivaldi.exe" | "iexplore.exe" | "arc.exe" | "chromium.exe" | "waterfox.exe"
            | "librewolf.exe" | "browser.exe" | "zen.exe" | "floorp.exe" | "thorium.exe" => None,
            _ => Some(Target {
                focus,
                site: None,
                revision: 0,
            }),
        }
    }
}

struct Engine {
    dir: PathBuf,
    settings: Settings,
    store: Option<Store>,
    last_day: Option<NaiveDate>,
    timeline: Timeline,
    descriptions: screen_foreground::Descriptions,
    sites: Arc<Mutex<Sites>>,
    listener: Option<browser::Listener>,
    fault: bool,
    unknown_retention: bool,
    stopping: bool,
}

impl Engine {
    fn open(dir: PathBuf) -> Self {
        let file = dir.join("consent.json");
        let decoded = fs::read(&file)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Settings>(&bytes).ok())
            .filter(|cfg| cfg.prefs.valid() && (!cfg.prefs.enabled || cfg.started_at.is_some()));
        // Never prune existing records based on a guessed policy. Stay off
        // and prompt for confirmation before selecting a shorter window.
        let unknown_retention = decoded.is_none()
            && (file.try_exists().unwrap_or(true)
                || dir.join("hours.sqlite3").try_exists().unwrap_or(true));
        let mut settings = decoded.unwrap_or_default();
        if unknown_retention {
            settings.prefs.retention_days = 730;
        }
        let mut engine = Self {
            fault: unknown_retention,
            unknown_retention,
            dir,
            settings,
            store: None,
            last_day: None,
            timeline: Timeline::default(),
            descriptions: Default::default(),
            sites: Arc::default(),
            listener: None,
            stopping: false,
        };
        if engine.prepare().is_err() {
            engine.fault = true;
        }
        engine
    }

    fn db_path(&self) -> PathBuf {
        self.dir.join("hours.sqlite3")
    }

    fn prepare(&mut self) -> Result<()> {
        if self.settings.prefs.enabled || self.db_path().try_exists().map_err(|_| FAILED)? {
            self.open_db()?;
        }
        self.prune()?;
        self.connect()
    }

    fn open_db(&mut self) -> Result<()> {
        if self.store.is_none() {
            fs::create_dir_all(&self.dir).map_err(|_| FAILED)?;
            self.store = Some(Store::open(&self.db_path()).map_err(|_| FAILED)?);
        }
        Ok(())
    }

    fn prune(&mut self) -> Result<()> {
        if self.unknown_retention {
            return Ok(());
        }
        let date = Local::now().date_naive();
        if self.last_day != Some(date) {
            if let Some(store) = &mut self.store {
                store
                    .prune(&date.to_string(), self.settings.prefs.retention_days)
                    .map_err(|_| FAILED)?;
                self.descriptions = Default::default();
                self.last_day = Some(date);
            }
        }
        Ok(())
    }

    fn persist(&mut self, next: Settings) -> Result<()> {
        fs::create_dir_all(&self.dir).map_err(|_| FAILED)?;
        let tmp = self.dir.join("consent.tmp");
        fs::write(&tmp, serde_json::to_vec(&next).map_err(|_| FAILED)?).map_err(|_| FAILED)?;
        fs::rename(tmp, self.dir.join("consent.json")).map_err(|_| FAILED)?;
        self.settings = next;
        self.unknown_retention = false;
        Ok(())
    }

    fn disconnect(&mut self) {
        self.listener = None;
        self.timeline = Timeline::default();
        self.descriptions = Default::default();
        // A late message on an old port can only touch the old buffer.
        self.sites = Arc::new(Mutex::new(Sites {
            after: now(),
            ..Sites::default()
        }));
    }

    fn connect(&mut self) -> Result<()> {
        let prefs = self.settings.prefs;
        if prefs.active() && prefs.sites && browser::registered(&self.dir) {
            let sites = self.sites.clone();
            self.listener = Some(
                browser::listen(move |e| sites.lock().is_ok_and(|mut s| s.accept(e, now())))
                    .map_err(|_| FAILED)?,
            );
        }
        Ok(())
    }

    fn configure(&mut self, mut prefs: Prefs) -> Result<()> {
        if !prefs.enabled {
            prefs.paused = false;
            prefs.sites = false;
        }
        if !prefs.valid() {
            return Err(FAILED);
        }
        let old = self.settings;
        self.disconnect();
        let result = (|| {
            if prefs.enabled {
                self.open_db()?;
            }
            // Commit the user's preference before permitting any observations.
            // Registration is a separate explicit action, never done on startup.
            let started_at = old.started_at.or_else(|| prefs.enabled.then(now));
            self.persist(Settings { prefs, started_at })?;
            if let Some(store) = &mut self.store {
                store.flush().map_err(|_| FAILED)?;
            }
            self.last_day = None;
            self.prune()?;
            if prefs.sites != old.prefs.sites {
                if browser::set_registered(&self.dir, prefs.sites).is_err() {
                    if prefs.sites {
                        let mut next = self.settings;
                        next.prefs.sites = false;
                        self.persist(next)?;
                    }
                    return Err(FAILED);
                }
            }
            self.connect()
        })();
        self.fault = result.is_err();
        result
    }

    fn clear(&mut self, sites_only: bool) -> Result<()> {
        self.disconnect();
        let result = (|| {
            if self.db_path().try_exists().map_err(|_| FAILED)? {
                self.open_db()?;
            }
            if let Some(store) = &mut self.store {
                if sites_only {
                    store.clear_sites()
                } else {
                    store.clear()
                }
                .map_err(|_| FAILED)?;
            }
            if !sites_only {
                let prefs = self.settings.prefs;
                self.persist(Settings {
                    prefs,
                    started_at: prefs.enabled.then(now),
                })?;
            }
            self.connect()
        })();
        self.fault = result.is_err();
        result
    }

    fn report(&mut self, start: &str, end: &str) -> Result<Report> {
        let parse = |s: &str| NaiveDate::parse_from_str(s, "%Y-%m-%d").map_err(|_| FAILED);
        if !(1..=366).contains(&(parse(end)? - parse(start)?).num_days()) {
            return Err(FAILED);
        }
        self.prune()?;
        let rows = match &self.store {
            None => vec![],
            Some(store) => store.rows(start, end).map_err(|_| FAILED)?,
        };
        let Settings { prefs, started_at } = self.settings;
        let registered = prefs.sites && browser::registered(&self.dir);
        let connected = registered
            && self.listener.is_some()
            && self.sites.lock().is_ok_and(|s| s.fresh(now()));
        Ok(Report {
            prefs,
            started_at,
            rows,
            registered,
            connected,
            error: self.fault || self.unknown_retention,
        })
    }

    fn today(&self) -> Option<i64> {
        if !self.settings.prefs.enabled || self.fault || self.stopping || self.unknown_retention {
            return None;
        }
        self.store
            .as_ref()?
            .day_total(Local::now().date_naive())
            .ok()
            .flatten()
    }

    fn tick(&mut self) -> Result<()> {
        self.prune()?;
        let prefs = self.settings.prefs;
        if !prefs.active() || self.fault {
            return Ok(());
        }
        let foreground = screen_foreground::foreground();
        let wall = now();
        let mut ticks = 0;
        // Unbiased interrupt time excludes sleep, unlike the wall clock.
        let sample = if unsafe { QueryUnbiasedInterruptTime(&mut ticks) } != 0 {
            foreground.as_ref().and_then(|(focus, _)| {
                let sites = self.sites.lock().ok()?;
                let target = sites.target(focus.clone(), wall, prefs.sites)?;
                let confirmed = if target.site.is_some() {
                    sites.tabs.get(&target.focus.pid)?.at
                } else {
                    wall
                };
                Some(Stamp {
                    wall,
                    awake: (ticks / 10000) as i64,
                    confirmed,
                    target,
                })
            })
        } else {
            None
        };
        if let Some((start, end, target)) = self.timeline.observe(sample) {
            let label = foreground.and_then(|(_, read)| read(&mut self.descriptions));
            self.store
                .as_mut()
                .ok_or(FAILED)?
                .record(
                    start,
                    end,
                    &target.focus.app,
                    target.site.as_deref(),
                    label.as_deref(),
                )
                .map_err(|_| FAILED)?;
        }
        Ok(())
    }
}

pub struct Service {
    engine: Arc<Mutex<Engine>>,
    worker: Option<thread::JoinHandle<()>>,
}

impl Service {
    pub fn new(dir: PathBuf) -> Self {
        let engine = Arc::new(Mutex::new(Engine::open(dir)));
        let weak = Arc::downgrade(&engine);
        let worker = thread::Builder::new()
            .name("screen-time".into())
            .spawn(move || {
                while let Some(state) = weak.upgrade() {
                    let Ok(mut inner) = state.lock() else { break };
                    if inner.stopping {
                        break;
                    }
                    if inner.tick().is_err() {
                        inner.disconnect();
                        inner.fault = true;
                    }
                    let delay = if inner.settings.prefs.active() && !inner.fault {
                        1
                    } else {
                        900
                    };
                    drop(inner);
                    drop(state);
                    thread::park_timeout(Duration::from_secs(delay));
                }
            })
            .ok();
        if worker.is_none() {
            if let Ok(mut inner) = engine.lock() {
                inner.fault = true;
                inner.disconnect();
            }
        }
        Self { engine, worker }
    }

    fn update(&self, f: impl FnOnce(&mut Engine) -> Result<()>) -> Result<()> {
        let mut inner = self.engine.lock().map_err(|_| FAILED)?;
        if inner.stopping {
            return Err(FAILED);
        }
        let result = f(&mut inner);
        if let Some(worker) = &self.worker {
            worker.thread().unpark();
        } else {
            inner.fault = true;
            inner.disconnect();
            return Err(FAILED);
        }
        result
    }

    pub fn stop(&self) {
        if let Ok(mut inner) = self.engine.lock() {
            inner.stopping = true;
            inner.disconnect();
            if let Some(store) = &mut inner.store {
                let _ = store.flush();
            }
        }
        if let Some(worker) = &self.worker {
            worker.thread().unpark();
        }
    }
}

fn main_only(window: &WebviewWindow) -> Result<()> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err(FAILED)
    }
}
#[tauri::command(async)]
pub fn screen_status(window: WebviewWindow, state: State<'_, Service>) -> Result<Prefs> {
    main_only(&window)?;
    Ok(state.engine.lock().map_err(|_| FAILED)?.settings.prefs)
}
/// Only a single aggregate for the sidebar. An unavailable total is unknown,
/// even when the user has enabled recording. Pausing keeps the recorded total.
#[tauri::command(async)]
pub fn screen_today(window: WebviewWindow, state: State<'_, Service>) -> Result<Option<i64>> {
    main_only(&window)?;
    Ok(state.engine.lock().ok().and_then(|engine| engine.today()))
}
#[tauri::command(async)]
pub fn screen_report(
    window: WebviewWindow,
    state: State<'_, Service>,
    start: String,
    end: String,
) -> Result<Report> {
    main_only(&window)?;
    state
        .engine
        .lock()
        .map_err(|_| FAILED)?
        .report(&start, &end)
}
#[tauri::command(async)]
pub fn screen_configure(
    window: WebviewWindow,
    state: State<'_, Service>,
    prefs: Prefs,
) -> Result<()> {
    main_only(&window)?;
    state.update(|engine| engine.configure(prefs))
}
#[tauri::command(async)]
pub fn screen_clear(
    window: WebviewWindow,
    state: State<'_, Service>,
    sites_only: bool,
) -> Result<()> {
    main_only(&window)?;
    state.update(|engine| engine.clear(sites_only))
}
#[tauri::command(async)]
pub fn screen_extension(window: WebviewWindow) -> Result<()> {
    main_only(&window)?;
    let dir = window
        .path()
        .resource_dir()
        .map_err(|_| FAILED)?
        .join("browser/screen-time/extension");
    #[cfg(debug_assertions)]
    let dir = if dir.join("manifest.json").is_file() {
        dir
    } else {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../browser/screen-time/extension")
    };
    if !dir.join("manifest.json").is_file() {
        return Err(FAILED);
    }
    std::process::Command::new("explorer.exe")
        .arg(dir)
        .spawn()
        .map_err(|_| FAILED)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn exe(name: &str, pid: u32) -> Focus {
        Focus {
            pid,
            app: name.into(),
        }
    }
    fn tick(wall: i64, awake: i64, name: &str) -> Option<Stamp> {
        Some(Stamp {
            wall,
            awake,
            confirmed: wall,
            target: Target {
                focus: exe(name, 1),
                site: None,
                revision: 0,
            },
        })
    }
    fn event(pid: u32, host: Option<&str>, at: u64) -> BrowserEvent {
        BrowserEvent {
            browser_pid: pid,
            disconnected: false,
            host: host.map(str::to_owned),
            at_ms: at,
        }
    }

    #[test]
    fn no_credits_across_focus_lock_idle_sleep_restarts_and_clock_jumps() {
        let mut line = Timeline::default();
        assert!(line.observe(tick(1000, 0, "a.exe")).is_none());
        let (start, end, _) = line.observe(tick(2000, 1000, "a.exe")).unwrap();
        assert_eq!(end - start, 1000);
        assert!(line.observe(tick(2000, 1000, "a.exe")).is_none());
        assert!(line.observe(tick(3000, 2000, "b.exe")).is_none());
        assert!(line.observe(None).is_none());
        assert!(line.observe(tick(5000, 4000, "b.exe")).is_none());
        assert!(line.observe(tick(6000, 4100, "b.exe")).is_none());
        assert!(line.observe(tick(16000, 14100, "b.exe")).is_none());
        assert!(line.observe(tick(7000, 15100, "b.exe")).is_none());
        assert!(Timeline::default()
            .observe(tick(8000, 16100, "b.exe"))
            .is_none());
    }

    #[test]
    fn a_single_site_ping_cannot_credit_an_unconfirmed_private_or_blurred_tab() {
        let mut line = Timeline::default();
        let sample = |wall, confirmed, revision| {
            Some(Stamp {
                wall,
                awake: wall,
                confirmed,
                target: Target {
                    focus: exe("chrome.exe", 42),
                    site: Some("example.test".into()),
                    revision,
                },
            })
        };
        assert!(line.observe(sample(1100, 1000, 1)).is_none());
        assert!(line.observe(sample(2100, 1000, 1)).is_none());
        assert!(line.observe(sample(3100, 1000, 1)).is_none());
        assert!(line.observe(None).is_none());
        assert!(line.observe(sample(5200, 4900, 2)).is_none());
        assert!(line.observe(sample(6200, 4900, 2)).is_none());
        let (start, end, _) = line.observe(sample(7200, 6900, 2)).unwrap();
        assert_eq!((start, end), (5200, 6900));
        assert!(line.observe(sample(8200, 6900, 2)).is_none());
        assert!(line.observe(sample(9200, 9000, 3)).is_none());
        let mut sites = Sites::default();
        assert!(sites.accept(event(42, Some("demo.test"), 9900), 9900));
        assert!(sites.accept(
            BrowserEvent {
                disconnected: true,
                ..event(42, None, 9901)
            },
            9900
        ));
        assert!(!sites.fresh(9900));
        assert!(sites.target(exe("chrome.exe", 42), 9950, true).is_none());
    }

    #[test]
    fn public_browser_time_is_nested_under_the_matching_foreground_process() {
        let mut sites = Sites {
            after: 1000,
            ..Sites::default()
        };
        let browser = || exe("msedge.exe", 88);
        assert!(!sites.accept(event(88, Some("prior.test"), 1000), 1100));
        assert!(sites.accept(event(88, None, 1200), 1300));
        assert!(sites.target(browser(), 1400, true).is_none());
        assert!(sites.accept(event(88, Some("demo.test"), 1500), 1500));
        let current = sites.target(browser(), 1500, true).unwrap();
        assert_eq!(current.site.as_deref(), Some("demo.test"));
        assert!(sites.target(browser(), 1500, false).is_none());
        assert!(sites.target(exe("chrome.exe", 89), 1500, true).is_none());
        assert!(sites.target(exe("firefox.exe", 88), 1500, true).is_none());
        assert_eq!(
            sites.target(exe("edit.exe", 88), 1500, true).unwrap().site,
            None
        );
        assert!(!sites.accept(event(88, Some("late.test"), 1480), 1600));
        assert!(!sites.accept(event(88, Some("duplicate.test"), 1500), 1600));
        assert!(!sites.accept(event(88, None, 2100), 1600));
        assert!(sites.accept(event(88, None, 1700), 1700));
        assert!(sites.target(browser(), 1800, true).is_none());
        assert!(sites.accept(event(88, Some("demo.test"), 1900), 1900));
        assert_ne!(sites.target(browser(), 2000, true).unwrap(), current);
        assert!(sites.target(browser(), 6800, true).is_none());
        assert!(!sites.accept(event(88, Some("late.test"), 2200), 7000));
    }

    #[test]
    fn missing_or_invalid_consent_cannot_prune_a_preexisting_database() {
        let dir = std::env::temp_dir().join(format!(
            "meerkat-screen-missing-{}-{}",
            std::process::id(),
            now()
        ));
        fs::create_dir(&dir).unwrap();
        let t = now() - 400 * 86_400_000_i64;
        let date = chrono::DateTime::from_timestamp_millis(t)
            .unwrap()
            .with_timezone(&Local)
            .date_naive();
        let start = date.pred_opt().unwrap().to_string();
        let end = date.succ_opt().unwrap().to_string();
        {
            let mut store = Store::open(&dir.join("hours.sqlite3")).unwrap();
            store.record(t - 1000, t, "test.exe", None, None).unwrap();
            store.flush().unwrap();
        }
        for invalid in [false, true] {
            if invalid {
                fs::write(dir.join("consent.json"), b"{").unwrap();
            }
            let mut engine = Engine::open(dir.clone());
            engine.tick().unwrap();
            let report = engine.report(&start, &end).unwrap();
            assert!(report.error && !report.prefs.enabled);
            assert_eq!(report.prefs.retention_days, 730);
            assert_eq!(report.rows.iter().map(|r| r.ms).sum::<i64>(), 1000);
            if invalid {
                engine.configure(Prefs::default()).unwrap();
                assert!(engine.report(&start, &end).unwrap().rows.is_empty());
            }
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn sidebar_total_is_optional_local_and_respects_recording_state() {
        let dir =
            std::env::temp_dir().join(format!("meerkat-today-{}-{}", std::process::id(), now()));
        let mut engine = Engine::open(dir.clone());
        assert_eq!(engine.today(), None);
        assert!(!dir.exists());
        let prefs = Prefs {
            enabled: true,
            ..Prefs::default()
        };
        engine.configure(prefs).unwrap();
        assert_eq!(engine.today(), None);
        // A fixed local noon avoids crossing a date boundary near midnight.
        let noon = Local::now()
            .date_naive()
            .and_hms_opt(12, 0, 0)
            .unwrap()
            .and_local_timezone(Local)
            .earliest()
            .unwrap()
            .timestamp_millis();
        let db = engine.store.as_mut().unwrap();
        db.record(noon - 86_400_000, noon - 86_399_000, "old.exe", None, None)
            .unwrap();
        db.record(noon, noon + 1000, "app.exe", None, Some("Example App"))
            .unwrap();
        db.record(
            noon + 1000,
            noon + 3000,
            "chrome.exe",
            Some("example.test"),
            Some("Browser"),
        )
        .unwrap();
        assert_eq!(engine.today(), Some(3000));
        engine
            .configure(Prefs {
                paused: true,
                ..prefs
            })
            .unwrap();
        assert_eq!(engine.today(), Some(3000));
        engine.clear(true).unwrap();
        assert_eq!(engine.today(), Some(3000));
        engine.fault = true;
        assert_eq!(engine.today(), None);
        engine.configure(Prefs::default()).unwrap();
        assert_eq!(engine.today(), None);
        engine.configure(prefs).unwrap();
        assert_eq!(engine.today(), Some(3000));
        engine.clear(false).unwrap();
        assert_eq!(engine.today(), None);
        drop(engine);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn default_off_pause_clear_restart_and_retention_are_local_only() {
        let dir =
            std::env::temp_dir().join(format!("meerkat-screen-{}-{}", std::process::id(), now()));
        assert!(!dir.exists());
        let mut engine = Engine::open(dir.clone());
        assert!(!engine.settings.prefs.active());
        engine.tick().unwrap();
        assert!(!dir.exists());
        let p = Prefs {
            enabled: true,
            paused: true,
            ..Default::default()
        };
        assert!(engine
            .configure(Prefs {
                retention_days: 2,
                ..p
            })
            .is_err());
        engine.configure(p).unwrap();
        engine.tick().unwrap();
        assert!(!engine.settings.prefs.active());
        let date = Local::now().date_naive();
        let start = date.pred_opt().unwrap().to_string();
        let end = date.succ_opt().unwrap().to_string();
        let t = now();
        engine
            .store
            .as_mut()
            .unwrap()
            .record(
                t - 1000,
                t,
                "chrome.exe",
                Some("example.test"),
                Some("Browser"),
            )
            .unwrap();
        engine.clear(true).unwrap();
        let report = engine.report(&start, &end).unwrap();
        assert!(report.rows.iter().all(|r| r.site.is_none()));
        assert_eq!(report.rows.iter().map(|r| r.ms).sum::<i64>(), 1000);
        assert!(engine.report("2020-01-01", "2025-01-01").is_err());
        engine.clear(false).unwrap();
        drop(engine);
        let mut reopened = Engine::open(dir.clone());
        assert_eq!(reopened.settings.prefs, p);
        assert!(reopened.report(&start, &end).unwrap().rows.is_empty());
        drop(reopened);
        fs::remove_dir_all(dir).unwrap();
    }
}

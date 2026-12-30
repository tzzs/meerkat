//! IPC surface. Everything the UI can ask for, and the shared state the sampler thread
//! publishes into.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};

use tauri::{AppHandle, Emitter, Manager, State};

use crate::alerts::Watcher;
use crate::history::History;
use crate::menu::{self, PanelAnchor};
use crate::models::{
    Insight, PerfReport, PerfSession, PerfSessionSummary, PerfStatus, PerfTargetMode, QuitResult,
    RunawayVerdict, Snapshot,
};
use crate::settings::{Settings, SettingsStore};
use crate::tray::TrayManager;

pub struct AppState {
    pub latest: RwLock<Option<Snapshot>>,
    pub settings: SettingsStore,
    /// Held for the whole of a `settings_set`, so two saves cannot interleave their "was it
    /// changed" comparison, the tray rebuild and the event. Taken on worker threads only: it is
    /// held while waiting for the main thread, which therefore must never ask for it.
    pub settings_saving: Mutex<()>,
    pub history: Mutex<History>,
    /// Bytes per local day, which is what "today", the last 7 and the last 30 add up.
    pub daily: Mutex<crate::daily::Daily>,
    /// Every process of the last tick; the snapshot only carries them grouped into apps.
    pub processes: RwLock<Arc<Vec<crate::metrics::grouping::ProcSample>>>,
    /// What each app did, minute by minute (apphistory.rs).
    pub app_history: Mutex<crate::apphistory::AppHistory>,
    /// How each app should run, and which of them are paused.
    pub rules: Mutex<crate::rules::Rules>,
    /// The runaway dev-process watchdog: its live list and the day's dismissals.
    pub watchdog: Mutex<crate::watchdog::Watchdog>,
    /// Performance sessions: one recording at a time, and the reports of finished ones.
    pub perf: Mutex<crate::perf::Store>,
    /// Startup entries and their recoverable backups. One lock serializes every mutation.
    pub startup: Mutex<crate::startup::Store>,
    /// The last event-log reading, when it was taken and how far back it reached.
    pub events: Mutex<Option<(std::time::Instant, u64, Vec<crate::events::SystemEvent>)>>,
    pub watcher: Mutex<Watcher>,
    pub tray: Mutex<TrayManager>,
    /// Whether anyone can look at the window: shown, and not minimised. Kept per window so the
    /// sampler sends a tick only where it can be seen; `interface_visible` is "either".
    pub main_visible: AtomicBool,
    pub panel_visible: AtomicBool,
    pub interface_visible: AtomicBool,
    pub panel_pinned: AtomicBool,
    pub main_thread_id: std::thread::ThreadId,
    pub window_lifecycle: Mutex<menu::WindowLifecycle>,
    /// What the panel was last opened against (the icon and the work area around it), so a
    /// resize while it is open can keep the edge beside the icon attached.
    pub panel_anchor: Mutex<Option<PanelAnchor>>,
    /// The last size, in logical pixels, the panel's webview asked for.
    pub panel_size: Mutex<Option<(u32, u32)>>,
    /// `menu::now_ms()` when the panel was last hidden by losing focus; 0 = never.
    pub panel_blurred_at: AtomicU64,
    /// Whether AI assistants may read Meerkat over MCP (mcp.rs). Off until the user turns it on.
    pub mcp_enabled: std::sync::atomic::AtomicBool,
    pub data_dir: PathBuf,
    /// Real icons for app rows; the sampler never touches it.
    pub icons: crate::icons::Icons,
    pub app: OnceLock<AppHandle>,
}

impl AppState {
    /// Something is on screen: the sampler ticks at its normal pace and sends full snapshots.
    pub fn visible(&self) -> bool {
        self.interface_visible.load(Ordering::Relaxed)
    }

    pub fn on_screen(&self) -> OnScreen {
        OnScreen {
            main: self.main_visible.load(Ordering::Relaxed),
            panel: self.panel_visible.load(Ordering::Relaxed),
        }
    }
}

/// Which of Meerkat's two windows somebody can look at right now.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct OnScreen {
    pub main: bool,
    pub panel: bool,
}

/// Who a tick of metrics is for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Audience {
    Nobody,
    /// One window, by label.
    Only(&'static str),
    /// Both windows. One broadcast, not one send each: a listener registered without a target
    /// hears every `emit_to`, so two sends would deliver the tick twice to it.
    Everyone,
}

impl OnScreen {
    pub fn audience(self) -> Audience {
        match (self.main, self.panel) {
            (false, false) => Audience::Nobody,
            (true, false) => Audience::Only("main"),
            (false, true) => Audience::Only("panel"),
            (true, true) => Audience::Everyone,
        }
    }
}

/// A window somebody can see: shown, and not minimised. A minimised window is still "visible" as
/// far as Windows is concerned, and used to be sent a full snapshot a second for nobody.
pub fn is_on_screen(shown: bool, minimised: bool) -> bool {
    shown && !minimised
}

pub fn compute_visibility(
    main_on_screen: bool,
    panel_on_screen: bool,
    main_closing: bool,
    panel_closing: bool,
    destroyed_label: Option<&str>,
) -> OnScreen {
    OnScreen {
        main: main_on_screen && !main_closing && destroyed_label != Some("main"),
        panel: panel_on_screen && !panel_closing && destroyed_label != Some("panel"),
    }
}

/// The sampler only pushes full snapshots while something is on screen, so every path that shows,
/// hides, minimises or restores a window has to run this. It also says "window-shown" to the main
/// window the moment it comes back, wherever that came from (the tray, a second launch, the
/// taskbar button): the frontend refetches the snapshot and settings, which it could not have been
/// kept current on while nothing was sent.
pub fn refresh_visibility(app: &AppHandle) {
    refresh_visibility_except(app, None);
}

/// Like [`refresh_visibility`], while immediately clearing `destroyed_label`'s visibility flag
/// inside `WindowEvent::Destroyed` without waiting for `get_webview_window` to drop the handle.
pub fn refresh_visibility_except(app: &AppHandle, destroyed_label: Option<&str>) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let (main_closing, panel_closing) = {
        let lifecycle = state.window_lifecycle.lock().unwrap_or_else(|p| p.into_inner());
        (lifecycle.main.closing, lifecycle.panel.closing)
    };
    let look = |label: &str, skip: bool| {
        if skip {
            return false;
        }
        app.get_webview_window(label).is_some_and(|window| {
            is_on_screen(window.is_visible().unwrap_or(false), window.is_minimized().unwrap_or(false))
        })
    };
    let next = compute_visibility(
        look("main", main_closing || destroyed_label == Some("main")),
        look("panel", panel_closing || destroyed_label == Some("panel")),
        main_closing,
        panel_closing,
        destroyed_label,
    );
    let main_was = state.main_visible.swap(next.main, Ordering::Relaxed);
    state.panel_visible.store(next.panel, Ordering::Relaxed);
    state.interface_visible.store(next.main || next.panel, Ordering::Relaxed);
    if next.main && !main_was {
        let _ = app.emit_to("main", "window-shown", ());
    }
}

/// One tick's snapshot to the windows that are on screen, serialised once. `emit_to` with a label
/// reaches the listeners registered for that window; a listener registered without a target
/// hears every window's events, so until the frontend registers with its window's label the
/// hidden window still gets what is sent to the visible one.
pub fn publish_metrics(app: &AppHandle, state: &AppState, snapshot: &Snapshot) {
    let audience = state.on_screen().audience();
    if audience == Audience::Nobody {
        return;
    }
    let Ok(json) = serde_json::to_string(snapshot) else {
        return;
    };
    let _ = match audience {
        Audience::Nobody => return,
        Audience::Only(label) => app.emit_str_to(label, "metrics", json),
        Audience::Everyone => app.emit_str("metrics", json),
    };
}

// A plain `fn` command runs on the main thread, which is also the one that paints and takes input:
// anything that locks, reads a file or talks to COM goes through `command(async)`, which hands it
// to the runtime's workers instead. Only the light window controls below stay on the main thread.
#[tauri::command(async)]
pub fn snapshot(state: State<'_, AppState>) -> Option<Snapshot> {
    state.latest.read().unwrap_or_else(|p| p.into_inner()).clone()
}

#[tauri::command(async)]
pub fn settings_get(state: State<'_, AppState>) -> Settings {
    state.settings.get()
}

/// Saves, applies, announces, in that order: the file first, then the tray (which is rebuilt
/// from what the store holds and has repainted when this goes on), and only then the event, so a
/// window that reacts to it by reading the settings or the tray finds the new state.
#[tauri::command(async)]
pub fn settings_set(state: State<'_, AppState>, app: AppHandle, next: Settings) -> Result<Settings, String> {
    let _one_at_a_time = state.settings_saving.lock().unwrap_or_else(|p| p.into_inner());
    let previous = state.settings.get();
    let saved = state.settings.set(next).inspect_err(|error| {
        crate::diag::error(format!("settings: could not be saved: {error}"));
    })?;
    // Waits for the main thread, which does the icons. The store's own lock is long released;
    // `settings_saving` is held, and the main thread never takes it.
    crate::tray::rebuild(&app);
    // Only a change is acted on: every other save used to re-register the login item, which
    // is how a debug build ended up starting at sign-in.
    if previous.start_at_login != saved.start_at_login {
        crate::autostart::apply(&app, saved.start_at_login);
    }
    if previous.mcp_enabled != saved.mcp_enabled {
        state
            .mcp_enabled
            .store(saved.mcp_enabled, std::sync::atomic::Ordering::Relaxed);
        if saved.mcp_enabled {
            crate::mcp::start(app.clone());
        }
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_skip_taskbar(!saved.show_in_taskbar);
    }
    let _ = app.emit("settings-changed", ());
    Ok(saved)
}

#[tauri::command(async)]
pub fn history_series(
    state: State<'_, AppState>,
    metric: String,
    range_seconds: u64,
) -> crate::models::HistorySeries {
    let now = crate::history::now_seconds();
    let history = state.history.lock().unwrap_or_else(|p| p.into_inner());
    history.series(&metric, range_seconds, now)
}

#[tauri::command(async)]
pub fn history_ranking(state: State<'_, AppState>, hours: u64) -> Vec<crate::models::RankingRow> {
    let now = crate::history::now_seconds();
    let history = state.history.lock().unwrap_or_else(|p| p.into_inner());
    history.ranking(hours, now)
}

#[tauri::command(async)]
pub fn insights(state: State<'_, AppState>) -> Vec<Insight> {
    state.watcher.lock().unwrap_or_else(|p| p.into_inner()).list()
}

#[tauri::command(async)]
pub fn insight_dismiss(state: State<'_, AppState>, id: String) {
    state.watcher.lock().unwrap_or_else(|p| p.into_inner()).dismiss(&id);
}

/// The watchdog's current findings. Asked when a hidden window is shown again, which cannot have
/// kept up with the `runaway` events sent while nobody was looking.
#[tauri::command(async)]
pub fn runaway(state: State<'_, AppState>) -> Vec<RunawayVerdict> {
    state.watchdog.lock().unwrap_or_else(|p| p.into_inner()).list()
}

#[tauri::command(async)]
pub fn runaway_dismiss(state: State<'_, AppState>, id: String) {
    state.watchdog.lock().unwrap_or_else(|p| p.into_inner()).dismiss(&id);
}

/// Closes an application's windows, or ends its processes. What may be touched, and how a process
/// is recognised again before it is ended, is `quit`'s business; this only looks the row up and
/// answers with a code (`QuitError::code`) the frontend turns into words.
#[tauri::command(async)]
pub fn quit_app(state: State<'_, AppState>, key: String, force: bool) -> QuitResult {
    use crate::quit::{self, QuitError};

    // One row is copied out of the snapshot, not the snapshot.
    let (taken_at_ms, app) = {
        let latest = state.latest.read().unwrap_or_else(|p| p.into_inner());
        let Some(snapshot) = latest.as_ref() else {
            return QuitError::NoReading.refusal(force);
        };
        (snapshot.taken_at_ms, snapshot.apps.iter().find(|a| a.key == key).cloned())
    };
    let Some(app) = app else {
        return QuitError::Gone.refusal(force);
    };

    let family = quit::own_family();
    let result = match quit::quit_policy(&app, &family).permits(force) {
        Err(why) => why.refusal(force),
        Ok(()) if force => quit::force_quit(&app, taken_at_ms, &family),
        Ok(()) => quit::ask_to_close(&app, taken_at_ms),
    };
    // Counts and a code, never the application's name: this line ends up in a report.
    crate::diag::info(format!(
        "quit: {} asked {} of {} processes, {}",
        if force { "force" } else { "graceful" },
        result.asked,
        app.process_count,
        result.error.as_deref().unwrap_or("ok"),
    ));
    result
}

/// Closes or ends a single process belonging to an application in the latest snapshot.
#[tauri::command(async)]
pub fn quit_process(state: State<'_, AppState>, pid: u32, force: bool) -> QuitResult {
    use crate::quit::{self, QuitError};

    let (taken_at_ms, app) = {
        let latest = state.latest.read().unwrap_or_else(|p| p.into_inner());
        let Some(snapshot) = latest.as_ref() else {
            return QuitError::NoReading.refusal(force);
        };
        (
            snapshot.taken_at_ms,
            snapshot
                .apps
                .iter()
                .find(|a| a.pids.contains(&pid) || a.main_pid == pid)
                .cloned(),
        )
    };
    let Some(app) = app else {
        return QuitError::Gone.refusal(force);
    };
    let proc_exe = state
        .processes
        .read()
        .unwrap_or_else(|p| p.into_inner())
        .iter()
        .find(|p| p.pid == pid && !p.exe.is_empty())
        .map(|p| p.exe.clone());
    let expected_exe = proc_exe.as_deref().unwrap_or(&app.exe_path);

    let family = quit::own_family();
    let result = match quit::quit_policy(&app, &family).permits(force) {
        Err(why) => why.refusal(force),
        Ok(()) => quit::quit_one(&app, pid, expected_exe, taken_at_ms, force, &family),
    };
    crate::diag::info(format!(
        "quit_process: {} asked {}, {}",
        if force { "force" } else { "graceful" },
        result.asked,
        result.error.as_deref().unwrap_or("ok"),
    ));
    result
}

/// A clean exit for the window's own Quit: closing the window only hides it, so without this a
/// Meerkat whose tray icons are hidden by Windows could not be ended from where the user is.
#[tauri::command]
pub fn quit_meerkat(app: AppHandle) {
    app.exit(0);
}

#[tauri::command(async)]
pub fn hide_panel(app: AppHandle) {
    menu::close_panel(&app);
}

/// "Keep open" stops the panel from closing when it loses focus.
#[tauri::command]
pub fn set_panel_pinned(state: State<'_, AppState>, pinned: bool) {
    state.panel_pinned.store(pinned, Ordering::Relaxed);
}

#[tauri::command(async)]
pub fn show_window(app: AppHandle, destination: Option<String>) {
    menu::show_main(&app, destination.as_deref());
}

/// The webview reports its content size on every update; most of those are the size it already
/// has, and those never reach the window system.
#[tauri::command]
pub fn set_panel_size(app: AppHandle, state: State<'_, AppState>, width: u32, height: u32) -> Result<(), String> {
    let wanted = (width.max(1), height.max(1));
    {
        let mut last = state.panel_size.lock().unwrap_or_else(|p| p.into_inner());
        if *last == Some(wanted) {
            return Ok(());
        }
        *last = Some(wanted);
    }
    menu::resize_panel(&app, &state, wanted.0, wanted.1)
}

/// How many of the log's last lines the report carries.
const REPORT_LOG_LINES: usize = 40;

/// The report Settings → About copies: version, the machine's OS build and CPU, a few figures,
/// the settings, and the tail of Meerkat's own log. No host name, no user name (paths in the log
/// are scrubbed), no app names.
#[tauri::command(async)]
pub fn copy_report(state: State<'_, AppState>, app: AppHandle) -> String {
    let snapshot = state.latest.read().unwrap_or_else(|p| p.into_inner()).clone();
    let settings = state.settings.get();
    let build = if cfg!(debug_assertions) { "debug build" } else { "release build" };
    let mut lines = Vec::new();
    lines.push(format!("Meerkat {} ({build})", app.package_info().version));
    if let Some(snapshot) = snapshot.as_ref() {
        lines.push(format!(
            "{} | {} | {} logical cores | {} bytes RAM",
            snapshot.machine.os_version,
            snapshot.machine.chip_name,
            snapshot.machine.logical_cores,
            snapshot.machine.total_memory_bytes
        ));
        lines.push(format!(
            "cpu {}% | memory {}% | disk r/w {:.0}/{:.0} | net d/u {:.0}/{:.0} | apps {}",
            snapshot.cpu.total_percent.round(),
            snapshot.memory.pressure_percent.round(),
            snapshot.disk.read_bytes_per_second,
            snapshot.disk.write_bytes_per_second,
            snapshot.network.download_bytes_per_second,
            snapshot.network.upload_bytes_per_second,
            snapshot.apps.len()
        ));
        lines.push(format!("sampler cost {} µs", snapshot.sampler_cost_microseconds));
    }
    lines.push(serde_json::to_string(&settings).unwrap_or_default());
    lines.push(format!("--- last {REPORT_LOG_LINES} log lines"));
    let log = crate::diag::tail_for_report(REPORT_LOG_LINES);
    if log.is_empty() {
        lines.push("(the log is empty)".to_string());
    }
    lines.extend(log);
    lines.join("
")
}

/// A line from a window's own error handling, so a failure in the interface is in the same log
/// (and the same report) as the backend's. The level is "error", "warn" or "info"; the message is
/// cut at 2 KiB and at most 20 lines per 10 seconds are kept.
#[tauri::command(async)]
pub fn log_frontend(level: String, message: String) -> Result<(), String> {
    crate::diag::from_frontend(&level, &message)
}

#[tauri::command]
pub fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioState {
    output_endpoints: Vec<crate::audio::Endpoint>,
    input_endpoints: Vec<crate::audio::Endpoint>,
    render: Vec<crate::audio::AppSession>,
    capture: Vec<crate::audio::AppSession>,
}

/// Read the whole mixer in one pass. Also called from the sampler thread in debug builds,
/// which is what proves the COM initialisation works off the main thread.
pub fn snapshot_audio() -> Result<AudioState, String> {
    crate::audio::init_com()?;
    Ok(AudioState {
        output_endpoints: crate::audio::endpoints_of(crate::audio::Role::Render).unwrap_or_default(),
        input_endpoints: crate::audio::endpoints_of(crate::audio::Role::Capture).unwrap_or_default(),
        render: crate::audio::sessions(crate::audio::Role::Render).unwrap_or_default(),
        capture: crate::audio::sessions(crate::audio::Role::Capture).unwrap_or_default(),
    })
}

/// One application's real icon.
///
/// The first extraction loads the executable's shell module, so the work goes through
/// `spawn_blocking` and the icon service's own threads.
///
/// `pid` and `hwnd` are optional: when the row has them, a Store app can be resolved through
/// its package identity and a window's borrowed icon becomes the last fallback.
#[tauri::command]
pub async fn app_icon(
    state: State<'_, AppState>,
    exe_path: String,
    size: i32,
    pid: Option<u32>,
    hwnd: Option<isize>,
) -> Result<AppIconReply, String> {
    let icons = state.icons.clone();
    let ask = crate::icons::IconAsk::new(PathBuf::from(exe_path), pid, hwnd, size);
    match tauri::async_runtime::spawn_blocking(move || icons.resolve(ask)).await {
        Ok(status) => Ok(app_icon_reply(status)),
        Err(error) => {
            crate::diag::warn(format!("icon task failed: {error}"));
            Ok(AppIconReply::Unsupported)
        }
    }
}

fn leaf_name_matches(path: &str, needle_lower: &str) -> bool {
    path.trim()
        .rsplit(['\\', '/'])
        .next()
        .is_some_and(|leaf| leaf.eq_ignore_ascii_case(needle_lower))
}

fn normalize_icon_name(app_name: &str) -> Option<String> {
    let trimmed = app_name.trim();
    if trimmed.is_empty() || trimmed.contains(['\\', '/', ':']) || trimmed.chars().any(char::is_control) {
        return None;
    }
    Some(trimmed.to_lowercase())
}

fn resolve_icon_target(
    snapshot: Option<&Snapshot>,
    processes: &[crate::metrics::grouping::ProcSample],
    app_history: &Mutex<crate::apphistory::AppHistory>,
    lower: &str,
) -> Option<(String, Option<u32>, Option<isize>)> {
    // 1. Live snapshot apps (exact exe leaf match, or case-insensitive display name match).
    let live_target = snapshot.and_then(|snap| {
        let matched = snap
            .apps
            .iter()
            .find(|a| !a.exe_path.is_empty() && leaf_name_matches(&a.exe_path, lower))
            .or_else(|| {
                snap.apps
                    .iter()
                    .find(|a| !a.exe_path.is_empty() && a.name.eq_ignore_ascii_case(lower))
            })?;
        let hwnd = matched
            .windows
            .iter()
            .find(|w| w.visible && w.hwnd != 0)
            .map(|w| w.hwnd as isize);
        Some((matched.exe_path.clone(), Some(matched.main_pid), hwnd))
    });

    // 2. Live process list fallback (covers helper executables grouped under another app).
    let live_target = live_target.or_else(|| {
        processes
            .iter()
            .find(|p| !p.exe.is_empty() && leaf_name_matches(&p.exe, lower))
            .map(|p| (p.exe.clone(), Some(p.pid), None))
    });

    // 3. Historical apps.db path fallback (covers apps closed earlier today/this week).
    live_target.or_else(|| {
        let history = app_history.lock().unwrap_or_else(|p| p.into_inner());
        history.exe_path_for_name(lower).map(|exe| (exe, None, None))
    })
}

fn resolve_icon_by_name_blocking(
    icons: &crate::icons::Icons,
    target: Option<(String, Option<u32>, Option<isize>)>,
    lower: &str,
    size: i32,
) -> crate::icons::IconStatus {
    if let Some((exe, pid, hwnd)) = target {
        let status = icons.resolve(crate::icons::IconAsk::new(PathBuf::from(exe), pid, hwnd, size));
        if matches!(status, crate::icons::IconStatus::Ok(_)) {
            return status;
        }
    }
    if let Some(png) = icons.read_cached_by_name(lower) {
        return crate::icons::IconStatus::Ok(png);
    }
    crate::icons::IconStatus::PathMissing
}

/// Looks up an app icon by executable leaf filename (used by Screen Time, which stores only
/// executable names rather than full paths): checks live running apps, live processes, recent
/// app history on disk, and finally the persisted `<data_dir>/app-icons` cache.
#[tauri::command(async)]
pub async fn app_icon_by_name(
    state: State<'_, AppState>,
    app_name: String,
    size: i32,
) -> Result<AppIconReply, String> {
    let Some(lower) = normalize_icon_name(&app_name) else {
        return Ok(AppIconReply::Unsupported);
    };

    let target = {
        let guard = state.latest.read().unwrap_or_else(|p| p.into_inner());
        let procs = state.processes.read().unwrap_or_else(|p| p.into_inner()).clone();
        resolve_icon_target(guard.as_ref(), &procs, &state.app_history, &lower)
    };

    let icons = state.icons.clone();
    match tauri::async_runtime::spawn_blocking(move || {
        resolve_icon_by_name_blocking(&icons, target, &lower, size)
    })
    .await
    {
        Ok(status) => Ok(app_icon_reply(status)),
        Err(error) => {
            crate::diag::warn(format!("icon by name task failed: {error}"));
            Ok(AppIconReply::Unsupported)
        }
    }
}

#[derive(Debug, PartialEq, Eq, serde::Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum AppIconReply {
    Ok {
        #[serde(rename = "dataUrl")]
        data_url: String,
    },
    PermissionDenied,
    PathMissing,
    NoIconResource,
    Unsupported,
}

fn app_icon_reply(status: crate::icons::IconStatus) -> AppIconReply {
    use crate::icons::IconStatus;
    use base64::Engine;
    match status {
        IconStatus::Ok(png) => {
            let encoded = base64::engine::general_purpose::STANDARD.encode(png.bytes());
            AppIconReply::Ok {
                data_url: format!("data:image/png;base64,{encoded}"),
            }
        }
        IconStatus::PermissionDenied => AppIconReply::PermissionDenied,
        IconStatus::PathMissing => AppIconReply::PathMissing,
        IconStatus::NoIconResource => AppIconReply::NoIconResource,
        IconStatus::Unsupported => AppIconReply::Unsupported,
    }
}

/// The mixer's state. The Sound tab polls this four times a second.
// `_state` is only read by the dev mirror, which a release build does not have.
#[tauri::command(async)]
pub fn audio_state(_state: State<'_, AppState>) -> Result<AudioState, String> {
    let snapshot = snapshot_audio()?;
    #[cfg(debug_assertions)]
    crate::devmirror::audio(&_state);
    Ok(snapshot)
}

/// Windows restores a same-named app's volume within a login session on its own, so the
/// saved rules mostly earn their keep across a reboot or an audio-service restart.
#[tauri::command(async)]
pub fn audio_set_volume(
    state: State<'_, AppState>,
    role: String,
    id: u32,
    pid: u32,
    volume: f32,
    muted: bool,
) -> Result<(), String> {
    crate::audio::init_com()?;
    let role = parse_role(&role)?;
    crate::audio::set_session_volume(role, id, volume)?;
    crate::audio::set_session_mute(role, id, muted)?;
    if let Some(exe) = crate::audio::exe_name(pid) {
        let endpoint = crate::audio::endpoints_of(role)
            .ok()
            .and_then(|list| list.into_iter().find(|e| e.is_default).map(|e| e.id))
            .unwrap_or_default();
        crate::audio::remember_volume(&state.data_dir.join("audio-volumes.json"), &exe, &endpoint, volume, muted)?;
    }
    Ok(())
}

#[tauri::command(async)]
pub fn audio_set_endpoint(endpoint_id: String, volume: f32, muted: bool) -> Result<(), String> {
    crate::audio::init_com()?;
    crate::audio::set_endpoint_volume(&endpoint_id, volume)?;
    crate::audio::set_endpoint_mute(&endpoint_id, muted)
}

fn parse_role(role: &str) -> Result<crate::audio::Role, String> {
    match role {
        "render" => Ok(crate::audio::Role::Render),
        "capture" => Ok(crate::audio::Role::Capture),
        other => Err(format!("unknown audio role {other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn audience(main: bool, panel: bool) -> Audience {
        OnScreen { main, panel }.audience()
    }

    // The old code sent the same 125 KB to both webviews whenever either was shown, and counted a
    // minimised window as shown.
    #[test]
    fn a_tick_goes_only_to_the_windows_somebody_can_see() {
        assert_eq!(audience(false, false), Audience::Nobody);
        assert_eq!(audience(true, false), Audience::Only("main"));
        assert_eq!(audience(false, true), Audience::Only("panel"));
        assert_eq!(audience(true, true), Audience::Everyone, "one broadcast, not two sends");
        assert_eq!(OnScreen::default().audience(), Audience::Nobody);
    }

    #[test]
    fn a_minimised_window_is_not_on_screen() {
        assert!(is_on_screen(true, false));
        assert!(!is_on_screen(true, true), "visible to Windows, but nobody is looking at it");
        assert!(!is_on_screen(false, false));
        assert!(!is_on_screen(false, true));
    }

    #[test]
    fn closing_and_destroyed_windows_immediately_clear_visibility() {
        assert_eq!(
            compute_visibility(true, true, false, false, None),
            OnScreen { main: true, panel: true }
        );
        assert_eq!(
            compute_visibility(true, true, true, false, None),
            OnScreen { main: false, panel: true },
            "closing main must immediately drop main visibility"
        );
        assert_eq!(
            compute_visibility(true, true, false, false, Some("panel")),
            OnScreen { main: true, panel: false },
            "Destroyed event must clear panel visibility even before handle removal"
        );
        assert_eq!(
            compute_visibility(true, false, false, false, Some("main")),
            OnScreen { main: false, panel: false }
        );
    }

    #[test]
    fn normalize_icon_name_rejects_paths_drives_and_control_chars() {
        assert_eq!(normalize_icon_name("  Chrome.EXE "), Some("chrome.exe".into()));
        assert_eq!(normalize_icon_name(""), None);
        assert_eq!(normalize_icon_name("   "), None);
        assert_eq!(normalize_icon_name(r"a\b.exe"), None);
        assert_eq!(normalize_icon_name("a/b.exe"), None);
        assert_eq!(normalize_icon_name("C:app.exe"), None);
        assert_eq!(normalize_icon_name("app\0.exe"), None);
    }

    #[test]
    fn app_icon_by_name_resolves_live_process_history_and_disk_cache_fallbacks() {
        let dir = std::env::temp_dir().join(format!("meerkat-ipc-icon-by-name-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let root = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
        let cmd_src = root.join("System32").join("cmd.exe");
        let exe_live = dir.join("liveapp.exe");
        let exe_proc = dir.join("helperproc.exe");
        let exe_hist = dir.join("closedhist.exe");
        std::fs::copy(&cmd_src, &exe_live).unwrap();
        std::fs::copy(&cmd_src, &exe_proc).unwrap();
        std::fs::copy(&cmd_src, &exe_hist).unwrap();

        let icons = crate::icons::Icons::open(&dir);
        let history = Mutex::new(crate::apphistory::AppHistory::open(&dir));

        let snap = Snapshot {
            taken_at_ms: 1_800_000_000_000,
            machine: crate::models::MachineInfo {
                hostname: "h".into(),
                os_version: "w".into(),
                chip_name: "c".into(),
                physical_cores: Some(2),
                logical_cores: 4,
                total_memory_bytes: 8 << 30,
                uptime_seconds: 10,
            },
            cpu: Default::default(),
            memory: Default::default(),
            disk: Default::default(),
            network: Default::default(),
            gpu: Default::default(),
            battery: Default::default(),
            temperature: Default::default(),
            apps: vec![crate::models::AppInfo {
                key: "live".into(),
                name: "Live Display".into(),
                exe_path: exe_live.to_string_lossy().into_owned(),
                kind: crate::models::AppKind::App,
                main_pid: 101,
                process_count: 1,
                cpu_percent: 10.0,
                memory_bytes: 10 << 20,
                read_bytes_per_second: 0.0,
                write_bytes_per_second: 0.0,
                read_bytes_total: 0,
                write_bytes_total: 0,
                connections: 0,
                listening_ports: vec![],
                oldest_started_at_ms: None,
                windows: vec![crate::models::WindowInfo { hwnd: 42, pid: 101, title: "Live".into(), visible: true }],
                pids: vec![101],
                unmeasured_processes: 0,
                services: vec![],
                can_quit: true,
                control: Default::default(),
                project: None,
            }],
            process_count: 2,
            sampler_cost_microseconds: 0,
        };
        let procs = vec![crate::metrics::grouping::ProcSample {
            pid: 202,
            ppid: Some(101),
            name: "helperproc.exe".into(),
            exe: exe_proc.to_string_lossy().into_owned(),
            dir: dir.to_string_lossy().to_lowercase(),
            session: Some(1),
            args: vec![],
            cpu_percent: 0.0,
            memory_bytes: 1 << 20,
            read_total: 0,
            write_total: 0,
            started_at_ms: None,
            measurable: true,
            can_quit: true,
            private_bytes: 1 << 20,
            threads: 1,
            handles: 1,
            project: None,
        }];

        // Record closed app in history and flush it so it lives in SQLite.
        {
            let mut hist_snap = snap.clone();
            hist_snap.apps[0].key = "closed".into();
            hist_snap.apps[0].exe_path = exe_hist.to_string_lossy().into_owned();
            let mut h = history.lock().unwrap();
            h.record(&hist_snap, 2.0);
            h.flush();
        }

        // 1. Live snapshot match by exe leaf & display name.
        let t_live = resolve_icon_target(Some(&snap), &procs, &history, "liveapp.exe");
        assert_eq!(t_live.as_ref().map(|t| (t.1, t.2)), Some((Some(101), Some(42))));
        assert!(matches!(
            resolve_icon_by_name_blocking(&icons, t_live, "liveapp.exe", 32),
            crate::icons::IconStatus::Ok(_)
        ));
        let t_display = resolve_icon_target(Some(&snap), &procs, &history, "live display");
        assert!(t_display.is_some());

        // 2. Live process list match.
        let t_proc = resolve_icon_target(Some(&snap), &procs, &history, "helperproc.exe");
        assert_eq!(t_proc.as_ref().map(|t| t.1), Some(Some(202)));
        assert!(matches!(
            resolve_icon_by_name_blocking(&icons, t_proc, "helperproc.exe", 32),
            crate::icons::IconStatus::Ok(_)
        ));

        // 3. History match for closed app, and then delete its exe to verify cached-by-name fallback.
        let t_hist = resolve_icon_target(Some(&snap), &procs, &history, "closedhist.exe");
        assert!(t_hist.is_some());
        assert!(matches!(
            resolve_icon_by_name_blocking(&icons, t_hist.clone(), "closedhist.exe", 32),
            crate::icons::IconStatus::Ok(_)
        ));
        std::fs::remove_file(&exe_hist).unwrap();
        let fresh_icons = crate::icons::Icons::open(&dir);
        assert!(matches!(
            resolve_icon_by_name_blocking(&fresh_icons, t_hist, "closedhist.exe", 32),
            crate::icons::IconStatus::Ok(_)
        ));

        // 4. Unknown app returns PathMissing.
        let t_missing = resolve_icon_target(Some(&snap), &procs, &history, "unknown.exe");
        assert_eq!(t_missing, None);
        assert_eq!(
            resolve_icon_by_name_blocking(&fresh_icons, None, "unknown.exe", 32),
            crate::icons::IconStatus::PathMissing
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}
/// The connected Bluetooth devices and what their batteries can honestly say. Read on demand: a
/// GATT read can take seconds per device, so it never runs on a sampler tick.
#[tauri::command]
pub async fn bluetooth_devices(force: Option<bool>) -> Vec<crate::bluetooth::Device> {
    let force = force.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || crate::bluetooth::scan_with_force(force))
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub async fn wsl_memory() -> Option<crate::wsl::WslMemory> {
    tauri::async_runtime::spawn_blocking(crate::wsl::memory).await.ok().flatten()
}

/// The line that adds this Meerkat to Claude Code, with this copy of Meerkat's real path in it.
#[tauri::command]
pub fn mcp_command() -> String {
    let exe =
        std::env::current_exe().map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|_| "meerkat.exe".into());
    format!("claude mcp add meerkat -- \"{exe}\" --mcp")
}

use std::collections::HashSet;

/// The processes of one app as the last sample saw them.
fn running_of(state: &AppState, key: &str) -> Vec<crate::metrics::grouping::ProcSample> {
    let pids: HashSet<u32> = state
        .latest
        .read()
        .unwrap_or_else(|p| p.into_inner())
        .as_ref()
        .and_then(|snapshot| snapshot.apps.iter().find(|a| a.key == key).map(|a| a.pids.iter().copied().collect()))
        .unwrap_or_default();
    state
        .processes
        .read()
        .unwrap_or_else(|p| p.into_inner())
        .iter()
        .filter(|p| pids.contains(&p.pid))
        .cloned()
        .collect()
}

/// Meerkat and everything it started: its own WebView2 processes are grouped with every other
/// program's WebView2, and pausing that group must not freeze the window doing the pausing.
fn own_tree(state: &AppState) -> HashSet<u32> {
    let processes = Arc::clone(&state.processes.read().unwrap_or_else(|p| p.into_inner()));
    let mut tree: HashSet<u32> = [std::process::id()].into_iter().collect();
    loop {
        let before = tree.len();
        for process in processes.iter() {
            if process.ppid.is_some_and(|parent| tree.contains(&parent)) {
                tree.insert(process.pid);
            }
        }
        if tree.len() == before {
            return tree;
        }
    }
}

/// The processes of one app, one row each, heaviest first. The snapshot carries apps already
/// grouped, which is what every list needs; the detail view is the one place that opens a group.
#[tauri::command(async)]
pub fn app_processes(state: State<'_, AppState>, key: String) -> Vec<crate::models::ProcessRow> {
    let pids: HashSet<u32> = match state
        .latest
        .read()
        .unwrap_or_else(|p| p.into_inner())
        .as_ref()
        .and_then(|snapshot| snapshot.apps.iter().find(|a| a.key == key).map(|a| a.pids.iter().copied().collect()))
    {
        Some(pids) => pids,
        None => return Vec::new(),
    };
    let processes = Arc::clone(&state.processes.read().unwrap_or_else(|p| p.into_inner()));
    let mut rows: Vec<crate::models::ProcessRow> =
        processes.iter().filter(|p| pids.contains(&p.pid)).map(|p| p.row()).collect();
    rows.sort_by(|a, b| b.memory_bytes.cmp(&a.memory_bytes));
    rows
}

/// Brings one of an app's windows to the front, restoring it if it was minimised. Only windows
/// the last sample listed are accepted, so the page cannot be used to poke at arbitrary handles.
#[tauri::command]
pub fn focus_window(state: State<'_, AppState>, hwnd: isize) -> Result<(), String> {
    use windows::Win32::UI::WindowsAndMessaging::{IsIconic, IsWindow, SetForegroundWindow, ShowWindow, SW_RESTORE};
    let known = state
        .latest
        .read()
        .unwrap_or_else(|p| p.into_inner())
        .as_ref()
        .is_some_and(|snapshot| snapshot.apps.iter().any(|a| a.windows.iter().any(|w| w.hwnd == hwnd)));
    if !known {
        return Err("not a window Meerkat listed".into());
    }
    let handle = windows::Win32::Foundation::HWND(hwnd as *mut core::ffi::c_void);
    unsafe {
        if !IsWindow(Some(handle)).as_bool() {
            return Err("that window is gone".into());
        }
        if IsIconic(handle).as_bool() {
            let _ = ShowWindow(handle, SW_RESTORE);
        }
        // Meerkat is the foreground app at the moment of the click, which is what lets Windows
        // honour this rather than flashing the taskbar button instead.
        if !SetForegroundWindow(handle).as_bool() {
            return Err("Windows kept the current window in front".into());
        }
    }
    Ok(())
}

/// Opens Explorer on the folder holding an executable, with the file selected. The path must be
/// one Meerkat itself reported: it ends up on a command line, and only paths that came from the
/// process table are known to be plain file paths.
#[tauri::command(async)]
pub fn reveal_in_explorer(state: State<'_, AppState>, path: String) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    let known = state
        .processes
        .read()
        .unwrap_or_else(|p| p.into_inner())
        .iter()
        .any(|p| !p.exe.is_empty() && p.exe.eq_ignore_ascii_case(&path));
    if !known || path.contains('"') || !std::path::Path::new(&path).is_file() {
        return Err("not a file Meerkat listed".into());
    }
    std::process::Command::new("explorer.exe")
        // Explorer reads `/select,"C:\a b\c.exe"` itself; Rust's own quoting of the whole
        // argument would hand it a string it does not parse.
        .raw_arg(format!("/select,\"{path}\""))
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// Opens an app's project folder in Explorer. Looked up by app key, so the only folders this can
/// open are ones Meerkat itself worked out from a running process.
#[tauri::command(async)]
pub fn open_project(state: State<'_, AppState>, key: String) -> Result<(), String> {
    let folder = state
        .latest
        .read()
        .unwrap_or_else(|p| p.into_inner())
        .as_ref()
        .and_then(|snapshot| snapshot.apps.iter().find(|a| a.key == key).and_then(|a| a.project.clone()))
        .ok_or("no project for that app")?;
    if !std::path::Path::new(&folder).is_dir() {
        return Err("the folder is gone".into());
    }
    std::process::Command::new("explorer.exe").arg(&folder).spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// Bytes per local day for the last `days` days, oldest first, zero for days Meerkat did not run.
#[tauri::command(async)]
pub fn daily_totals(state: State<'_, AppState>, days: u32) -> Vec<crate::models::DailyTotal> {
    let today = crate::metrics::local_day(crate::history::now_seconds() * 1000);
    state
        .daily
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .recent(today, days.clamp(1, 120), crate::metrics::local_day_start_ms)
}

/// The heaviest apps over the last `range_seconds`, by one measure.
#[tauri::command(async)]
pub fn app_ranking(state: State<'_, AppState>, range_seconds: u64, by: crate::apphistory::RankBy) -> Vec<crate::apphistory::AppUsage> {
    let now = crate::history::now_seconds();
    let history = state.app_history.lock().unwrap_or_else(|p| p.into_inner());
    history.ranking(now.saturating_sub(range_seconds), now + 60, by, 25)
}

/// The heaviest apps since local midnight by one measure: "who wrote the most today".
#[tauri::command(async)]
pub fn app_ranking_today(state: State<'_, AppState>, by: crate::apphistory::RankBy) -> Vec<crate::apphistory::AppUsage> {
    let now = crate::history::now_seconds();
    let today = crate::metrics::local_day(now * 1000);
    let midnight = crate::metrics::local_day_start_ms(today) / 1000;
    let history = state.app_history.lock().unwrap_or_else(|p| p.into_inner());
    history.ranking(midnight, now + 60, by, 8)
}

/// What was running at one moment (Unix milliseconds), busiest first.
#[tauri::command(async)]
pub fn apps_at(state: State<'_, AppState>, at_ms: u64) -> Vec<crate::apphistory::AppUsage> {
    let history = state.app_history.lock().unwrap_or_else(|p| p.into_inner());
    history.at(at_ms / 1000, 12)
}

/// One app's history over the last `range_seconds`, in steps that keep a chart to a few hundred
/// points whatever the range.
#[tauri::command(async)]
pub fn app_series(state: State<'_, AppState>, key: String, range_seconds: u64) -> Vec<crate::apphistory::AppPoint> {
    let now = crate::history::now_seconds();
    let step = match range_seconds {
        0..=21_600 => 60,
        21_601..=86_400 => 300,
        86_401..=604_800 => 3_600,
        _ => 10_800,
    };
    let history = state.app_history.lock().unwrap_or_else(|p| p.into_inner());
    history.series(&key, now.saturating_sub(range_seconds), now + 60, step)
}

/// The event-log entries that explain the timeline, newest first. Reading the log takes a
/// moment, so it happens off the main thread and is kept for a minute.
#[tauri::command]
pub async fn system_events(app: AppHandle, range_seconds: u64) -> Vec<crate::events::SystemEvent> {
    let state = app.state::<AppState>();
    if let Some((at, range, events)) = state.events.lock().unwrap_or_else(|p| p.into_inner()).as_ref() {
        if *range >= range_seconds && at.elapsed().as_secs() < 60 {
            let from = crate::history::now_seconds().saturating_sub(range_seconds) * 1000;
            return events.iter().filter(|e| e.at_ms >= from).cloned().collect();
        }
    }
    let read = tauri::async_runtime::spawn_blocking(move || crate::events::recent(range_seconds * 1000, 2_000))
        .await
        .unwrap_or_default();
    *state.events.lock().unwrap_or_else(|p| p.into_inner()) = Some((std::time::Instant::now(), range_seconds, read.clone()));
    read
}

#[tauri::command(async)]
pub fn rules_list(state: State<'_, AppState>) -> Vec<crate::rules::AppRule> {
    state.rules.lock().unwrap_or_else(|p| p.into_inner()).list()
}

/// Stores an app's rule and applies it to what is running now; from then on every process the
/// app starts gets it too.
#[tauri::command(async)]
pub fn rule_set(state: State<'_, AppState>, rule: crate::rules::AppRule) -> Result<(), String> {
    let running = running_of(&state, &rule.key);
    let refs: Vec<&crate::metrics::grouping::ProcSample> = running.iter().collect();
    state.rules.lock().unwrap_or_else(|p| p.into_inner()).set(rule, &refs)
}

/// Pauses or resumes every process of an app this user may control. Returns how many changed.
#[tauri::command(async)]
pub fn app_pause(state: State<'_, AppState>, key: String, pause: bool) -> Result<usize, String> {
    let running = running_of(&state, &key);
    let refs: Vec<&crate::metrics::grouping::ProcSample> = running.iter().collect();
    let protected = own_tree(&state);
    let changed = state.rules.lock().unwrap_or_else(|p| p.into_inner()).pause(&key, pause, &refs, &protected)?;
    // The row's "paused" mark comes from the next sample; patch the current one so the button
    // does not flip back for a second.
    if let Some(snapshot) = state.latest.write().unwrap_or_else(|p| p.into_inner()).as_mut() {
        if let Some(app) = snapshot.apps.iter_mut().find(|a| a.key == key) {
            app.control.paused = pause && changed > 0;
        }
    }
    Ok(changed)
}

fn parse_perf_mode(mode: &str) -> Result<PerfTargetMode, String> {
    match mode {
        "foreground" => Ok(PerfTargetMode::Foreground),
        "app" => Ok(PerfTargetMode::App),
        other => Err(format!("unknown performance target mode {other}")),
    }
}

fn emit_perf_status(app: &AppHandle, state: &AppState) {
    let status = state.perf.lock().unwrap_or_else(|p| p.into_inner()).status();
    let _ = app.emit("perf-status", &status);
}

#[tauri::command(async)]
pub fn perf_start(
    app: AppHandle,
    state: State<'_, AppState>,
    mode: String,
    app_key: Option<String>,
) -> Result<String, String> {
    let mode = parse_perf_mode(&mode)?;
    let snapshot = state
        .latest
        .read()
        .unwrap_or_else(|p| p.into_inner())
        .clone()
        .ok_or("no metrics reading yet")?;
    let id = state
        .perf
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .start(mode, app_key, &snapshot)?;
    emit_perf_status(&app, &state);
    Ok(id)
}

#[tauri::command(async)]
pub fn perf_stop(app: AppHandle, state: State<'_, AppState>) -> Result<PerfReport, String> {
    let report = state.perf.lock().unwrap_or_else(|p| p.into_inner()).stop()?;
    emit_perf_status(&app, &state);
    Ok(report)
}

#[tauri::command(async)]
pub fn perf_status(state: State<'_, AppState>) -> PerfStatus {
    state.perf.lock().unwrap_or_else(|p| p.into_inner()).status()
}

#[tauri::command(async)]
pub fn perf_sessions(state: State<'_, AppState>) -> Vec<PerfSessionSummary> {
    state.perf.lock().unwrap_or_else(|p| p.into_inner()).sessions()
}

#[tauri::command(async)]
pub fn perf_report(state: State<'_, AppState>, id: String) -> Option<PerfSession> {
    state.perf.lock().unwrap_or_else(|p| p.into_inner()).session(&id)
}

#[tauri::command(async)]
pub fn perf_delete(app: AppHandle, state: State<'_, AppState>, id: String) {
    if state.perf.lock().unwrap_or_else(|p| p.into_inner()).delete(&id) {
        emit_perf_status(&app, &state);
    }
}

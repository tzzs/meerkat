//! Tray menu, and where the panel and the window open.

use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::OnceLock;
use std::time::Instant;

use tauri::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
use tauri::webview::PageLoadEvent;
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, Monitor, PhysicalPosition, PhysicalSize, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder, Wry,
};
use windows::Win32::UI::WindowsAndMessaging::{SetWindowPos, SWP_NOACTIVATE, SWP_NOZORDER};

use crate::i18n::{self, Lang, Text};
use crate::ipc::AppState;

pub fn tray_menu(app: &AppHandle, lang: Lang) -> Result<Menu<Wry>, String> {
    let open: MenuItem<Wry> = MenuItem::with_id(app, "open", i18n::text(lang, Text::OpenMeerkat), true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let settings: MenuItem<Wry> =
        MenuItem::with_id(app, "settings", i18n::text(lang, Text::Settings), true, None::<&str>)
            .map_err(|e| e.to_string())?;
    let separator: PredefinedMenuItem<Wry> =
        PredefinedMenuItem::separator(app).map_err(|e| e.to_string())?;
    let quit: MenuItem<Wry> =
        MenuItem::with_id(app, "quit", i18n::text(lang, Text::QuitMeerkat), true, None::<&str>)
            .map_err(|e| e.to_string())?;
    Menu::with_items(app, &[&open, &settings, &separator, &quit]).map_err(|e| e.to_string())
}

pub fn on_menu_event(app: &AppHandle, event: MenuEvent) {
    match event.id.as_ref() {
        "open" => show_main(app, None),
        "settings" => show_main(app, Some("settings")),
        "quit" => app.exit(0),
        _ => {}
    }
}

/// Lifecycle state for `"main"` and `"panel"` windows so async `WM_CLOSE` teardown never races
/// with reopen requests or concurrent `WebviewWindowBuilder::build()` calls.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct MainSlot {
    pub closing: bool,
    pub building: bool,
    pub loaded: bool,
    pub pending_open: Option<Option<String>>,
    pub pending_navigate: Option<String>,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct PanelSlot {
    pub closing: bool,
    pub building: bool,
    pub pending_close: bool,
    pub pending_open: Option<Rect>,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct WindowLifecycle {
    pub main: MainSlot,
    pub panel: PanelSlot,
}

#[derive(Debug, PartialEq, Eq)]
pub enum MainOpenAction {
    Proceed,
    Deferred,
}

#[derive(Debug, PartialEq, Eq)]
pub enum DestroyedAction {
    None,
    OpenMain(Option<String>),
    OpenPanel(Rect),
}

impl WindowLifecycle {
    pub fn begin_show_main(&mut self, dest: Option<&str>) -> MainOpenAction {
        self.panel.pending_open = None;
        if self.panel.building {
            self.panel.pending_close = true;
        }
        if self.main.closing || self.main.building {
            self.main.pending_open = Some(dest.map(str::to_string));
            MainOpenAction::Deferred
        } else {
            MainOpenAction::Proceed
        }
    }

    pub fn try_start_main_build(&mut self, dest: Option<&str>) -> bool {
        if self.main.closing || self.main.building {
            self.main.pending_open = Some(dest.map(str::to_string));
            false
        } else {
            self.main.building = true;
            self.main.loaded = false;
            self.main.pending_navigate = None;
            true
        }
    }

    pub fn finish_main_build(&mut self, initial_dest: Option<&str>, ok: bool) -> Option<String> {
        self.main.building = false;
        let deferred = self.main.pending_open.take();
        if !ok {
            self.main.loaded = false;
            self.main.pending_navigate = None;
            return None;
        }
        if let Some(Some(next_dest)) = deferred {
            if Some(next_dest.as_str()) != initial_dest {
                if self.main.loaded {
                    return Some(next_dest);
                }
                self.main.pending_navigate = Some(next_dest);
            }
        }
        None
    }

    pub fn queue_or_emit_main_navigate(&mut self, dest: &str) -> Option<String> {
        if self.main.loaded {
            Some(dest.to_string())
        } else {
            self.main.pending_navigate = Some(dest.to_string());
            None
        }
    }

    pub fn on_main_page_loaded(&mut self) -> Option<String> {
        self.main.loaded = true;
        self.main.pending_navigate.take()
    }

    pub fn cancel_panel_reopen(&mut self) {
        self.panel.pending_open = None;
        if self.panel.building {
            self.panel.pending_close = true;
        }
    }

    pub fn toggle_panel_while_busy(&mut self, icon: Rect) -> bool {
        if self.panel.closing {
            if self.panel.pending_open.is_some() {
                self.panel.pending_open = None;
            } else {
                self.panel.pending_open = Some(icon);
            }
            return true;
        }
        self.panel.building
    }

    pub fn try_start_panel_build(&mut self) -> bool {
        if self.panel.closing || self.panel.building {
            false
        } else {
            self.panel.building = true;
            self.panel.pending_close = false;
            true
        }
    }

    pub fn finish_panel_build(&mut self) -> bool {
        self.panel.building = false;
        let cancel = self.panel.pending_close;
        self.panel.pending_close = false;
        cancel
    }

    pub fn try_mark_closing(&mut self, label: &str) -> bool {
        match label {
            "main" => {
                if self.main.closing {
                    false
                } else {
                    self.main.closing = true;
                    true
                }
            }
            "panel" => {
                if self.panel.closing {
                    false
                } else {
                    self.panel.closing = true;
                    true
                }
            }
            _ => false,
        }
    }

    pub fn clear_closing(&mut self, label: &str) {
        match label {
            "main" => self.main.closing = false,
            "panel" => self.panel.closing = false,
            _ => {}
        }
    }

    pub fn on_destroyed(&mut self, label: &str) -> DestroyedAction {
        match label {
            "main" => {
                self.main.closing = false;
                self.main.building = false;
                self.main.loaded = false;
                self.main.pending_navigate = None;
                match self.main.pending_open.take() {
                    Some(dest) => DestroyedAction::OpenMain(dest),
                    None => DestroyedAction::None,
                }
            }
            "panel" => {
                self.panel.closing = false;
                self.panel.building = false;
                self.panel.pending_close = false;
                match self.panel.pending_open.take() {
                    Some(icon) => DestroyedAction::OpenPanel(icon),
                    None => DestroyedAction::None,
                }
            }
            _ => DestroyedAction::None,
        }
    }
}

/// Posts `work` onto the main thread event loop without re-entering synchronous Win32 menu,
/// tray, or window event callbacks.
fn post_to_main_thread(app: &AppHandle, work: impl FnOnce(AppHandle) + Send + 'static) {
    let on_main = app
        .try_state::<AppState>()
        .is_some_and(|state| state.main_thread_id == std::thread::current().id());
    let handle = app.clone();
    if on_main {
        let task_handle = handle.clone();
        tauri::async_runtime::spawn(async move {
            let _ = task_handle.run_on_main_thread(move || work(handle));
        });
    } else {
        let _ = app.run_on_main_thread(move || work(handle));
    }
}

pub fn try_mark_closing(app: &AppHandle, label: &str) -> bool {
    let Some(state) = app.try_state::<AppState>() else {
        return true;
    };
    let mut lifecycle = state.window_lifecycle.lock().unwrap_or_else(|p| p.into_inner());
    lifecycle.try_mark_closing(label)
}

pub fn clear_closing(app: &AppHandle, label: &str) {
    if let Some(state) = app.try_state::<AppState>() {
        let mut lifecycle = state.window_lifecycle.lock().unwrap_or_else(|p| p.into_inner());
        lifecycle.clear_closing(label);
    }
}

pub fn on_window_destroyed(app: &AppHandle, label: &str) {
    let action = if let Some(state) = app.try_state::<AppState>() {
        let mut lifecycle = state.window_lifecycle.lock().unwrap_or_else(|p| p.into_inner());
        lifecycle.on_destroyed(label)
    } else {
        DestroyedAction::None
    };
    match action {
        DestroyedAction::None => {}
        DestroyedAction::OpenMain(dest) => {
            post_to_main_thread(app, move |handle| {
                show_main_on_main(&handle, dest.as_deref());
            });
        }
        DestroyedAction::OpenPanel(icon) => {
            post_to_main_thread(app, move |handle| {
                open_panel_on_main(&handle, icon);
            });
        }
    }
}

/// Registered once for every tray icon (see `main`), so rebuilding the icons never stacks
/// handlers.
pub fn on_tray_event(app: &AppHandle, event: TrayIconEvent) {
    if let TrayIconEvent::Click {
        button: MouseButton::Left,
        button_state: MouseButtonState::Up,
        rect,
        ..
    } = event
    {
        // Pressing the icon moved focus off the panel, which closed it before this release
        // arrived; opening it again here would make the icon impossible to close the panel with.
        if let Some(state) = app.try_state::<AppState>() {
            if is_close_click(state.panel_blurred_at.load(Ordering::Relaxed), now_ms()) {
                return;
            }
        }
        toggle_panel(app, icon_rect(&rect));
    }
}

// ---------------------------------------------------------------------------------------------
// Geometry. Everything below is in physical pixels of the virtual screen, whose origin is the
// primary monitor's top-left corner, so a monitor to its left or above it has negative values.
// ---------------------------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

impl Rect {
    fn right(self) -> i32 {
        self.x + self.w
    }

    fn bottom(self) -> i32 {
        self.y + self.h
    }

    fn centre(self) -> (i32, i32) {
        (self.x + self.w / 2, self.y + self.h / 2)
    }
}

/// The screen edge the notification area is on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Edge {
    Top,
    Bottom,
    Left,
    Right,
}

/// Which edge of the monitor the clicked icon belongs to. The distance from the icon's centre to
/// each edge of the WORK area is signed: the taskbar is not part of the work area, so the icon is
/// outside it (a negative distance) on exactly the edge the taskbar sits on, however far along
/// that edge the icon is. With an auto-hiding taskbar the work area is the whole monitor and the
/// nearest edge wins. A tie goes to a horizontal bar, which is what Windows 11 offers.
pub fn taskbar_edge(work: Rect, icon: Rect) -> Edge {
    let (cx, cy) = icon.centre();
    [
        (Edge::Bottom, work.bottom() - cy),
        (Edge::Top, cy - work.y),
        (Edge::Left, cx - work.x),
        (Edge::Right, work.right() - cx),
    ]
    .into_iter()
    .min_by_key(|(_, distance)| *distance)
    .map(|(edge, _)| edge)
    .unwrap_or(Edge::Bottom)
}

/// Where the panel's top-left corner goes. The panel sits against the icon on the side away from
/// its taskbar (above a bottom bar, below a top bar, beside a vertical one), `gap` pixels clear
/// of it, centred on the icon along the bar, and is then pushed whole into the work area on both
/// axes. A panel larger than the work area keeps its top-left corner on screen.
pub fn place_panel(work: Rect, icon: Rect, panel: (i32, i32), gap: i32) -> Point {
    let (width, height) = panel;
    let (cx, cy) = icon.centre();
    let (x, y) = match taskbar_edge(work, icon) {
        Edge::Bottom => (cx - width / 2, icon.y - gap - height),
        Edge::Top => (cx - width / 2, icon.bottom() + gap),
        Edge::Left => (icon.right() + gap, cy - height / 2),
        Edge::Right => (icon.x - gap - width, cy - height / 2),
    };
    Point {
        x: x.min(work.right() - width).max(work.x),
        y: y.min(work.bottom() - height).max(work.y),
    }
}

/// What the panel was last opened against, kept so that a resize while it is open keeps the
/// edge next to the icon where it is.
#[derive(Clone, Copy, Debug)]
pub struct PanelAnchor {
    pub icon: Rect,
    pub work: Rect,
    pub scale: f64,
}

impl PanelAnchor {
    /// About 8 logical pixels of air between the icon and the panel.
    fn gap(&self) -> i32 {
        (8.0 * self.scale).round() as i32
    }

    /// The panel's whole rectangle for a requested size in logical pixels. The height is clamped
    /// to the work area: the webview asks for its own content height, and a short screen would
    /// otherwise push the tab strip off the bottom edge.
    pub fn panel_rect(&self, logical: (u32, u32)) -> Rect {
        let w = ((logical.0 as f64 * self.scale).round() as i32).max(1);
        let h = ((logical.1 as f64 * self.scale).round() as i32).max(1).min(self.work.h);
        let at = place_panel(self.work, self.icon, (w, h), self.gap());
        Rect { x: at.x, y: at.y, w, h }
    }
}

/// How long after a focus loss a left-click release still counts as the click that caused it.
const CLOSE_CLICK_MS: u64 = 300;

/// Milliseconds on a monotonic clock, never 0 (0 means "never" in the atomics that store it).
pub fn now_ms() -> u64 {
    static START: OnceLock<Instant> = OnceLock::new();
    START.get_or_init(Instant::now).elapsed().as_millis() as u64 + 1
}

/// `blurred_at` is when the panel was last hidden by losing focus (0 = never).
pub fn is_close_click(blurred_at: u64, now: u64) -> bool {
    blurred_at != 0 && now.saturating_sub(blurred_at) < CLOSE_CLICK_MS
}

/// Called when the panel was hidden because it lost focus.
pub fn note_panel_blur(app: &AppHandle) {
    if let Some(state) = app.try_state::<AppState>() {
        state.panel_blurred_at.store(now_ms(), Ordering::Relaxed);
    }
}

fn icon_rect(rect: &tauri::Rect) -> Rect {
    let (x, y) = match rect.position {
        tauri::Position::Physical(p) => (p.x, p.y),
        tauri::Position::Logical(p) => (p.x.round() as i32, p.y.round() as i32),
    };
    let (w, h) = match rect.size {
        tauri::Size::Physical(s) => (s.width as i32, s.height as i32),
        tauri::Size::Logical(s) => (s.width.round() as i32, s.height.round() as i32),
    };
    Rect { x, y, w: w.max(1), h: h.max(1) }
}

fn rect_of(monitor: &Monitor) -> Rect {
    let area = monitor.work_area();
    Rect {
        x: area.position.x,
        y: area.position.y,
        w: area.size.width as i32,
        h: area.size.height as i32,
    }
}

/// The work area and scale factor of the monitor the icon is on. A point outside every monitor
/// (an icon the shell has just moved) falls back to the nearest one.
fn monitor_of(app: &AppHandle, icon: Rect) -> Option<(Rect, f64)> {
    let (cx, cy) = icon.centre();
    let monitor = app
        .monitor_from_point(cx as f64, cy as f64)
        .ok()
        .flatten()
        .or_else(|| {
            let monitors = app.available_monitors().ok()?;
            monitors.into_iter().min_by_key(|m| {
                let position = m.position();
                let size = m.size();
                let dx = (position.x - cx).max(cx - (position.x + size.width as i32)).max(0) as i64;
                let dy = (position.y - cy).max(cy - (position.y + size.height as i32)).max(0) as i64;
                dx * dx + dy * dy
            })
        })
        .or_else(|| app.primary_monitor().ok().flatten())?;
    Some((rect_of(&monitor), monitor.scale_factor()))
}

/// The panel's rectangle as the window system has it now.
fn current_rect(panel: &WebviewWindow) -> Option<Rect> {
    let position = panel.outer_position().ok()?;
    let size = panel.outer_size().ok()?;
    Some(Rect { x: position.x, y: position.y, w: size.width as i32, h: size.height as i32 })
}

/// Moves and resizes the panel in a single call, so a panel that grows upward never has a frame
/// at the old size in the new place. Moving a window between monitors of different density can
/// make Windows rescale it as it lands, so the result is read back and applied once more.
fn apply_rect(panel: &WebviewWindow, rect: Rect) {
    let Ok(hwnd) = panel.hwnd() else {
        let _ = panel.set_size(PhysicalSize::new(rect.w.max(1) as u32, rect.h.max(1) as u32));
        let _ = panel.set_position(PhysicalPosition::new(rect.x, rect.y));
        return;
    };
    for _ in 0..2 {
        let _ = unsafe { SetWindowPos(hwnd, None, rect.x, rect.y, rect.w, rect.h, SWP_NOZORDER | SWP_NOACTIVATE) };
        if current_rect(panel) == Some(rect) {
            break;
        }
    }
}

/// Destroys the panel WebView so zero WebView2 memory stays resident in the background.
pub fn close_panel(app: &AppHandle) {
    if let Some(state) = app.try_state::<AppState>() {
        state.panel_pinned.store(false, Ordering::Relaxed);
        state
            .window_lifecycle
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .cancel_panel_reopen();
    }
    post_to_main_thread(app, |handle| {
        close_panel_on_main(&handle);
    });
}

fn close_panel_on_main(app: &AppHandle) {
    if let Some(state) = app.try_state::<AppState>() {
        state.panel_pinned.store(false, Ordering::Relaxed);
        state
            .window_lifecycle
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .cancel_panel_reopen();
    }
    if let Some(panel) = app.get_webview_window("panel") {
        if try_mark_closing(app, "panel") {
            if panel.close().is_err() {
                clear_closing(app, "panel");
            }
        }
    }
    crate::ipc::refresh_visibility(app);
}

fn encode_query_value(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char);
            }
            _ => {
                use std::fmt::Write;
                let _ = write!(&mut out, "%{byte:02X}");
            }
        }
    }
    out
}

pub(crate) fn cold_launch_dest_script(dest: &str) -> String {
    let json = serde_json::to_string(dest)
        .unwrap_or_else(|_| "\"\"".to_string())
        .replace('<', "\\u003c");
    format!("window.__MEERKAT_DEST__ = {json};")
}

/// Opens the panel next to the icon that was clicked (creating its WebView on demand),
/// or closes & destroys it if it is already open.
fn toggle_panel(app: &AppHandle, icon: Rect) {
    post_to_main_thread(app, move |handle| {
        toggle_panel_on_main(&handle, icon);
    });
}

fn toggle_panel_on_main(app: &AppHandle, icon: Rect) {
    if let Some(state) = app.try_state::<AppState>() {
        let handled = state
            .window_lifecycle
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .toggle_panel_while_busy(icon);
        if handled {
            return;
        }
    }
    if app.get_webview_window("panel").is_some() {
        close_panel_on_main(app);
        return;
    }
    open_panel_on_main(app, icon);
}

fn open_panel_on_main(app: &AppHandle, icon: Rect) {
    if let Some(state) = app.try_state::<AppState>() {
        let mut lifecycle = state.window_lifecycle.lock().unwrap_or_else(|p| p.into_inner());
        if !lifecycle.try_start_panel_build() {
            return;
        }
    }
    if app.get_webview_window("panel").is_some() {
        if let Some(state) = app.try_state::<AppState>() {
            state
                .window_lifecycle
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .finish_panel_build();
        }
        return;
    }

    let (work, scale) = monitor_of(app, icon).unwrap_or_else(|| {
        // No monitor information at all: behave as if the bar were at the bottom of a screen that
        // reaches as far as it needs to, so the panel still opens beside the icon.
        let work = Rect { x: icon.x - 10_000, y: icon.y - 10_000, w: 20_000, h: 10_000 + icon.h };
        (work, 1.0)
    });
    let anchor = PanelAnchor { icon, work, scale };

    let logical = app
        .try_state::<AppState>()
        .and_then(|state| {
            state.panel_pinned.store(false, Ordering::Relaxed);
            *state.panel_anchor.lock().unwrap_or_else(|p| p.into_inner()) = Some(anchor);
            *state.panel_size.lock().unwrap_or_else(|p| p.into_inner())
        })
        .unwrap_or((400, 580));

    let built = WebviewWindowBuilder::new(app, "panel", WebviewUrl::App(PathBuf::from("panel.html")))
        .title("Meerkat Panel")
        .inner_size(logical.0 as f64, logical.1 as f64)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .visible(false)
        .build();

    let cancel = app
        .try_state::<AppState>()
        .is_some_and(|state| {
            state
                .window_lifecycle
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .finish_panel_build()
        });

    let Ok(panel) = built else {
        crate::diag::warn("panel: failed to build webview window on demand");
        return;
    };

    if cancel {
        if try_mark_closing(app, "panel") {
            if panel.close().is_err() {
                clear_closing(app, "panel");
            }
        }
        crate::ipc::refresh_visibility(app);
        return;
    }

    apply_rect(&panel, anchor.panel_rect(logical));
    let _ = panel.show();
    let _ = panel.set_focus();
    let _ = app.emit_to("panel", "panel-shown", ());
    crate::ipc::refresh_visibility(app);
}

/// The webview measures its content after it is shown and on every update, and asks for a size
/// in logical pixels. While the panel is open next to an icon the new rectangle is computed from
/// the remembered anchor, so the edge beside the icon stays put and the panel grows away from it.
pub fn resize_panel(app: &AppHandle, state: &AppState, width: u32, height: u32) -> Result<(), String> {
    let panel = app.get_webview_window("panel").ok_or("no panel")?;
    let anchor = *state.panel_anchor.lock().unwrap_or_else(|p| p.into_inner());
    match anchor {
        Some(anchor) if panel.is_visible().unwrap_or(false) => {
            let rect = anchor.panel_rect((width, height));
            if current_rect(&panel) != Some(rect) {
                apply_rect(&panel, rect);
            }
            Ok(())
        }
        _ => panel
            .set_size(LogicalSize::new(width as f64, height as f64))
            .map_err(|e| e.to_string()),
    }
}

/// Brings the main window up, creating its WebView on demand if it was closed to the tray.
/// Every way in (the tray menu, a second launch, a toast, the panel) comes through here.
pub fn show_main(app: &AppHandle, destination: Option<&str>) {
    let dest_owned = destination.map(str::to_string);
    post_to_main_thread(app, move |handle| {
        show_main_on_main(&handle, dest_owned.as_deref());
    });
}

fn show_main_on_main(app: &AppHandle, destination: Option<&str>) {
    close_panel_on_main(app);

    if let Some(state) = app.try_state::<AppState>() {
        let action = state
            .window_lifecycle
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .begin_show_main(destination);
        if action == MainOpenAction::Deferred {
            return;
        }
    }

    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        if let Some(destination) = destination {
            let emit_now = match app.try_state::<AppState>() {
                Some(state) => state
                    .window_lifecycle
                    .lock()
                    .unwrap_or_else(|p| p.into_inner())
                    .queue_or_emit_main_navigate(destination),
                None => Some(destination.to_string()),
            };
            if let Some(dest) = emit_now {
                let _ = app.emit_to("main", "navigate", dest);
            }
        }
        crate::ipc::refresh_visibility(app);
        return;
    }

    if let Some(state) = app.try_state::<AppState>() {
        let started = state
            .window_lifecycle
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .try_start_main_build(destination);
        if !started {
            return;
        }
    }

    let clean_dest = destination.filter(|d| !d.is_empty());
    let url = match clean_dest {
        Some(dest) => format!("index.html?dest={}", encode_query_value(dest)),
        None => "index.html".to_string(),
    };
    let show_in_taskbar = app
        .try_state::<AppState>()
        .map(|state| state.settings.get().show_in_taskbar)
        .unwrap_or(false);

    let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App(PathBuf::from(url)))
        .title("Meerkat")
        .decorations(false)
        .inner_size(1120.0, 740.0)
        .min_inner_size(880.0, 560.0)
        .center()
        .resizable(true)
        .skip_taskbar(!show_in_taskbar)
        .visible(true)
        .on_page_load(|window, payload| {
            if matches!(payload.event(), PageLoadEvent::Finished) {
                let app = window.app_handle();
                let pending = app.try_state::<AppState>().and_then(|state| {
                    state
                        .window_lifecycle
                        .lock()
                        .unwrap_or_else(|p| p.into_inner())
                        .on_main_page_loaded()
                });
                if let Some(dest) = pending {
                    let _ = app.emit_to("main", "navigate", dest);
                }
            }
        });
    if let Some(dest) = clean_dest {
        builder = builder.initialization_script(cold_launch_dest_script(dest));
    }

    let built = builder.build();
    let ok = built.is_ok();
    let immediate_navigate = app.try_state::<AppState>().and_then(|state| {
        state
            .window_lifecycle
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .finish_main_build(destination, ok)
    });

    match built {
        Ok(window) => {
            let _ = window.set_focus();
            if let Some(next_dest) = immediate_navigate {
                let _ = app.emit_to("main", "navigate", next_dest);
            }
        }
        Err(error) => {
            crate::diag::warn(format!("main window: failed to build on demand: {error}"));
        }
    }
    crate::ipc::refresh_visibility(app);
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn rect(x: i32, y: i32, w: i32, h: i32) -> Rect {
        Rect { x, y, w, h }
    }

    // The reported machine: a 2560x1440 primary monitor at 125%, so the 48 px (logical) taskbar
    // is 60 physical pixels and the work area ends at 1380. The panel is about 440x692 physical.
    const PRIMARY_WORK: Rect = rect(0, 0, 2560, 1380);
    const PANEL: (i32, i32) = (440, 692);
    const GAP: i32 = 10;

    #[test]
    fn a_bottom_taskbar_opens_the_panel_above_the_icon_not_below_the_work_area() {
        // The old code put the top at cursor.y + icon height, which on this machine left the panel
        // 6 px above the bottom of the screen, under the taskbar.
        let icon = rect(2300, 1392, 24, 24);
        assert_eq!(taskbar_edge(PRIMARY_WORK, icon), Edge::Bottom);
        let at = place_panel(PRIMARY_WORK, icon, PANEL, GAP);
        assert_eq!(at, Point { x: 2312 - 220, y: 1380 - 692 }, "bottom edge flush with the work area");
        assert!(at.y + PANEL.1 <= PRIMARY_WORK.bottom());
    }

    #[test]
    fn an_icon_in_a_flyout_above_the_bar_keeps_the_panel_attached_to_the_icon() {
        let icon = rect(2200, 1100, 24, 24);
        let at = place_panel(PRIMARY_WORK, icon, PANEL, GAP);
        assert_eq!(at.y + PANEL.1, icon.y - GAP, "the panel's bottom is just above the icon");
        assert_eq!(at.x, 2212 - 220);
    }

    #[test]
    fn a_top_taskbar_opens_the_panel_below_the_icon() {
        let work = rect(0, 60, 2560, 1380);
        let icon = rect(2300, 18, 24, 24);
        assert_eq!(taskbar_edge(work, icon), Edge::Top);
        let at = place_panel(work, icon, PANEL, GAP);
        assert_eq!(at, Point { x: 2092, y: 60 }, "pushed down to the work area, never under the bar");
        let flyout = rect(2300, 200, 24, 24);
        assert_eq!(place_panel(work, flyout, PANEL, GAP).y, 200 + 24 + GAP);
    }

    #[test]
    fn a_left_taskbar_opens_the_panel_to_the_right_of_the_icon() {
        let work = rect(60, 0, 2500, 1440);
        let icon = rect(18, 1380, 24, 24);
        assert_eq!(taskbar_edge(work, icon), Edge::Left);
        let at = place_panel(work, icon, PANEL, GAP);
        assert_eq!(at.x, 60, "beside the bar, inside the work area");
        assert_eq!(at.y + PANEL.1, 1440, "an icon at the bottom of the bar pushes the panel up to fit");
    }

    #[test]
    fn a_right_taskbar_opens_the_panel_to_the_left_of_the_icon() {
        let work = rect(0, 0, 2500, 1440);
        let icon = rect(2518, 1380, 24, 24);
        assert_eq!(taskbar_edge(work, icon), Edge::Right);
        let at = place_panel(work, icon, PANEL, GAP);
        assert_eq!(at.x + PANEL.0, 2500, "flush with the work area's right edge");
        assert_eq!(at.y + PANEL.1, 1440);
    }

    #[test]
    fn a_monitor_left_of_the_primary_has_negative_coordinates_and_is_clamped_to_itself() {
        // 1920x1080 at 100% to the left of the primary, taskbar 48 px at its bottom.
        let work = rect(-1920, 0, 1920, 1032);
        let icon = rect(-60, 1044, 20, 20);
        assert_eq!(taskbar_edge(work, icon), Edge::Bottom);
        let panel = (400, 600);
        let at = place_panel(work, icon, panel, 8);
        assert_eq!(at.x + panel.0, 0, "clamped against this monitor's right edge, not the primary's");
        assert_eq!(at.y + panel.1, 1032);
        assert!(at.x >= -1920);

        let far_left = rect(-1900, 1044, 20, 20);
        assert_eq!(place_panel(work, far_left, panel, 8).x, -1920);
    }

    #[test]
    fn a_panel_taller_than_the_work_area_keeps_its_top_edge_on_screen() {
        let icon = rect(2300, 1392, 24, 24);
        let at = place_panel(PRIMARY_WORK, icon, (440, 1500), GAP);
        assert_eq!(at.y, 0);
        let wide = place_panel(PRIMARY_WORK, icon, (3000, 600), GAP);
        assert_eq!(wide.x, 0);
    }

    #[test]
    fn an_icon_at_the_far_right_edge_still_gets_a_whole_panel() {
        let icon = rect(2536, 1392, 24, 24);
        // 24 px from the right edge and 12 below the work area: the bar is the bottom one.
        assert_eq!(taskbar_edge(PRIMARY_WORK, icon), Edge::Bottom);
        let at = place_panel(PRIMARY_WORK, icon, PANEL, GAP);
        assert_eq!(at.x, 2560 - 440);
    }

    #[test]
    fn an_auto_hiding_taskbar_is_told_by_the_nearest_edge() {
        // The work area is the whole monitor; the icon sits in the bar that has slid in.
        let work = rect(0, 0, 2560, 1440);
        assert_eq!(taskbar_edge(work, rect(2300, 1410, 24, 24)), Edge::Bottom);
        assert_eq!(taskbar_edge(work, rect(2300, 6, 24, 24)), Edge::Top);
        assert_eq!(taskbar_edge(work, rect(6, 700, 24, 24)), Edge::Left);
        assert_eq!(taskbar_edge(work, rect(2530, 700, 24, 24)), Edge::Right);
    }

    // The webview asks for its size after it is shown. An upward-opened panel must grow upward:
    // the bottom edge, beside the icon, stays where it was.
    #[test]
    fn a_resize_keeps_the_edge_next_to_the_icon_attached() {
        let anchor = PanelAnchor { icon: rect(2300, 1392, 24, 24), work: PRIMARY_WORK, scale: 1.25 };
        let small = anchor.panel_rect((352, 400));
        let tall = anchor.panel_rect((352, 554));
        assert_eq!(small.h, 500);
        assert_eq!(tall.h, 693); // 554 * 1.25 = 692.5, rounded
        assert_eq!(small.y + small.h, PRIMARY_WORK.bottom());
        assert_eq!(tall.y + tall.h, PRIMARY_WORK.bottom());
        assert_eq!(small.x, tall.x);
        assert_eq!(small.w, 440);

        let top = PanelAnchor { icon: rect(2300, 18, 24, 24), work: rect(0, 60, 2560, 1380), scale: 1.25 };
        assert_eq!(top.panel_rect((352, 400)).y, 60);
        assert_eq!(top.panel_rect((352, 554)).y, 60, "a panel below a top bar grows downward");
    }

    // The webview sizes the window to its own content, which a short work area cannot hold; the
    // height is capped so the tab strip stays on screen.
    #[test]
    fn a_panel_rect_never_exceeds_the_work_area() {
        // A 1366x768 laptop at 125%: 582 logical pixels of work area is 728 physical.
        let anchor = PanelAnchor { icon: rect(2300, 740, 24, 24), work: rect(0, 0, 2560, 728), scale: 1.25 };
        let full = anchor.panel_rect((400, 760));
        assert_eq!(full.h, 728, "clamped to the work area, not the 950 physical pixels requested");
        assert_eq!(full.y + full.h, 728, "still placed whole inside it");
    }

    #[test]
    fn the_gap_scales_with_the_monitor() {
        let anchor = |scale| PanelAnchor { icon: rect(1000, 1000, 24, 24), work: rect(0, 0, 2000, 1000), scale };
        assert_eq!(anchor(1.0).gap(), 8);
        assert_eq!(anchor(1.25).gap(), 10);
        assert_eq!(anchor(2.0).gap(), 16);
    }

    // Pressing the icon while the panel is open takes focus (which hides the panel) before the
    // release arrives. That release must not open it again.
    #[test]
    fn a_release_just_after_the_panel_lost_focus_is_the_click_that_closed_it() {
        assert!(!is_close_click(0, 10_000), "never blurred");
        assert!(is_close_click(5_000, 5_010));
        assert!(is_close_click(5_000, 5_299));
        assert!(!is_close_click(5_000, 5_300), "a later click is a new click");
        assert!(!is_close_click(5_000, 60_000));
        assert!(is_close_click(5_000, 4_000), "a clock that did not advance is still the same click");
    }

    #[test]
    fn encode_query_value_escapes_reserved_and_non_ascii_bytes() {
        assert_eq!(encode_query_value("settings"), "settings");
        assert_eq!(encode_query_value("app:code.exe"), "app%3Acode.exe");
        assert_eq!(
            encode_query_value(r"quit:C:\Program Files\App\app.exe&x=1"),
            "quit%3AC%3A%5CProgram%20Files%5CApp%5Capp.exe%26x%3D1"
        );
        assert_eq!(encode_query_value("unreserved-_.~AZ09"), "unreserved-_.~AZ09");
    }

    #[test]
    fn cold_launch_dest_script_serializes_safely() {
        assert_eq!(
            cold_launch_dest_script("settings"),
            "window.__MEERKAT_DEST__ = \"settings\";"
        );
        assert_eq!(
            cold_launch_dest_script(r#"quit:C:\app"test"</script>"#),
            r#"window.__MEERKAT_DEST__ = "quit:C:\\app\"test\"\u003c/script>";"#
        );
    }

    #[test]
    fn window_lifecycle_defers_reopen_while_closing_and_replays_on_destroyed() {
        let mut lc = WindowLifecycle::default();
        assert!(lc.try_mark_closing("main"));
        assert!(!lc.try_mark_closing("main"), "idempotent while already closing");

        assert_eq!(lc.begin_show_main(Some("overview")), MainOpenAction::Deferred);
        assert_eq!(lc.begin_show_main(Some("settings")), MainOpenAction::Deferred);
        assert_eq!(
            lc.on_destroyed("main"),
            DestroyedAction::OpenMain(Some("settings".into())),
            "latest destination wins once destruction finishes"
        );
        assert!(!lc.main.closing);
        assert_eq!(lc.on_destroyed("main"), DestroyedAction::None);
    }

    #[test]
    fn window_lifecycle_prevents_concurrent_main_build_and_cancels_panel_during_show_main() {
        let mut lc = WindowLifecycle::default();
        let icon = rect(100, 100, 24, 24);

        assert!(lc.try_start_panel_build());
        assert_eq!(lc.begin_show_main(Some("startup")), MainOpenAction::Proceed);
        assert!(lc.panel.pending_close, "opening main cancels in-flight panel build");
        assert!(lc.finish_panel_build());

        assert!(lc.try_start_main_build(Some("startup")));
        assert!(!lc.try_start_main_build(Some("settings")), "cannot build twice concurrently");
        assert_eq!(
            lc.finish_main_build(Some("startup"), true),
            None,
            "deferred navigate waits until PageLoadEvent::Finished before emitting"
        );
        assert_eq!(lc.main.pending_navigate.as_deref(), Some("settings"));
        // Another show_main while still loading updates pending_navigate without dropping.
        assert_eq!(lc.queue_or_emit_main_navigate("tools"), None);
        assert_eq!(lc.on_main_page_loaded(), Some("tools".into()));
        // Once loaded, subsequent navigation emits immediately.
        assert_eq!(lc.queue_or_emit_main_navigate("overview"), Some("overview".into()));

        // Toggle panel while closing queues reopen, and a second toggle cancels it.
        assert!(lc.try_mark_closing("panel"));
        assert!(lc.toggle_panel_while_busy(icon));
        assert_eq!(lc.panel.pending_open, Some(icon));
        assert!(lc.toggle_panel_while_busy(icon));
        assert_eq!(lc.panel.pending_open, None);

        assert!(lc.toggle_panel_while_busy(icon));
        assert_eq!(lc.on_destroyed("panel"), DestroyedAction::OpenPanel(icon));
        assert!(!lc.panel.closing);
    }
}

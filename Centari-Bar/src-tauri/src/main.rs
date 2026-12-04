// Don't spawn an extra console window on release builds on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod apps;
mod clipboard;
mod config;
mod media;
mod openwin;
mod power;
mod system;
mod taskbar;
mod tray;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use std::sync::Mutex;
use tauri::{Manager, State, WebviewWindow};

/// The dock's base (no-panel) height in physical pixels, measured from the
/// real taskbar at startup. Shared so `resize_dock` can grow/shrink the
/// window for panels without the frontend needing any window-API access.
struct DockState(Mutex<u32>);

/// Tallest popup (gallery / panel / menu) the dock ever has to draw above
/// the bar, in logical pixels. The window is made this much taller ONCE and
/// never resized again; opening a menu only changes which part of it is
/// visible (see `set_visible_region`). Resizing a transparent WebView2
/// window on every right-click is what made the bar jump up and back down.
const MAX_PANEL_LOGICAL: f64 = 700.0;

/// The part of the (tall, fixed) window that is currently drawn and
/// clickable, as (left, top, right, bottom) in window pixels.
#[cfg(target_os = "windows")]
static LAST_REGION: Mutex<Option<(i32, i32, i32, i32)>> = Mutex::new(None);

/// Clips the window to `rect`. Everything outside it is neither drawn nor
/// clickable, so clicks fall through to the apps underneath. Unlike moving
/// or resizing the window, this doesn't make the web page re-layout, so
/// nothing shifts.
#[cfg(target_os = "windows")]
fn set_visible_region(window: &WebviewWindow, rect: (i32, i32, i32, i32)) -> Result<(), String> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Gdi::{CreateRectRgn, SetWindowRgn};
    {
        let mut last = LAST_REGION.lock().unwrap();
        if *last == Some(rect) {
            return Ok(());
        }
        *last = Some(rect);
    }
    let h = window.hwnd().map_err(|e| e.to_string())?;
    let hwnd = HWND(h.0 as *mut std::ffi::c_void);
    unsafe {
        let rgn = CreateRectRgn(rect.0, rect.1, rect.2, rect.3);
        // The system owns the region after this call.
        SetWindowRgn(hwnd, Some(rgn), true);
    }
    Ok(())
}

/// Sizes and positions the dock for the given taskbar mode.
///
/// * "replace" — exactly the real taskbar's measured height, full width,
///   flush with the edge, so the dock sits in the strip Windows already
///   reserved and never overlaps an app. (Measured, not hardcoded, so it
///   copes with any DPI scale or taskbar-size setting.)
/// * "floating" — a taller 72px window; the pill floats inside it and apps
///   use the whole screen (see `taskbar::floating_on`).
///
/// Call this BEFORE hiding the real taskbar on first run: it reads that
/// taskbar's height to match it.
fn position_dock(window: &WebviewWindow, mode: &str) {
    let Ok(Some(monitor)) = window.primary_monitor() else {
        return;
    };
    let screen = monitor.size();
    let scale = monitor.scale_factor();

    let fallback = (48.0 * scale) as u32;
    let height = if mode == "floating" {
        (72.0 * scale) as u32
    } else {
        taskbar::rect().map(|(_, _, _, h)| h as u32).unwrap_or(fallback)
    };

    if let Some(state) = window.try_state::<DockState>() {
        *state.0.lock().unwrap() = height;
    }

    // The window itself is full screen width and tall enough for the biggest
    // popup, and stays that size. Only the visible region changes.
    let win_h = (height + (MAX_PANEL_LOGICAL * scale) as u32).min(screen.height);
    let edge = config::load_config().dock_edge;
    let _ = window.set_size(tauri::PhysicalSize::new(screen.width, win_h));
    let y = if edge == "top" { 0 } else { screen.height as i32 - win_h as i32 };
    let _ = window.set_position(tauri::PhysicalPosition::new(0, y));
    #[cfg(target_os = "windows")]
    {
        // Until the page reports its real width, show just the bar strip.
        let (top, bottom) = if edge == "top" { (0, height as i32) } else { (win_h as i32 - height as i32, win_h as i32) };
        let _ = set_visible_region(window, (0, top, screen.width as i32, bottom));
    }
}

/// Hides the real taskbar, and in floating mode also frees its strip.
fn apply_taskbar_mode(window: &WebviewWindow, mode: &str) {
    taskbar::hide();
    if mode == "floating" {
        if let Ok(Some(monitor)) = window.primary_monitor() {
            let s = monitor.size();
            taskbar::floating_on((0, 0, s.width as i32, s.height as i32));
        }
    } else {
        taskbar::floating_off();
    }
}

/// Switches between "replace" and "floating" live. Returns the dock's new
/// base height in logical pixels so the UI can re-fit itself.
#[tauri::command]
fn set_taskbar_mode(window: WebviewWindow, state: State<DockState>, mode: String) -> f64 {
    // Measure first (the hidden taskbar still reports its size), then apply.
    position_dock(&window, &mode);
    apply_taskbar_mode(&window, &mode);
    let scale = window.scale_factor().unwrap_or(1.0);
    *state.0.lock().unwrap() as f64 / scale
}

/// Reveals room for an open panel (or hides it again with
/// `panel_height_logical = 0`), keeping the docked edge fixed. On Windows
/// this only changes the window's visible region; the window itself never
/// moves or resizes.
///
/// `width_logical`: in floating mode only the pill's width (centred) is
/// visible/clickable so the empty space beside it never blocks clicks on
/// the apps underneath; pass 0 (replace mode) for full screen width.
#[tauri::command]
fn resize_dock(
    window: WebviewWindow,
    state: State<DockState>,
    panel_height_logical: f64,
    edge: String,
    width_logical: Option<f64>,
) -> Result<(), String> {
    let monitor = window
        .primary_monitor()
        .map_err(|e| e.to_string())?
        .ok_or("no primary monitor")?;
    let screen = monitor.size();
    let scale = monitor.scale_factor();
    let base = *state.0.lock().unwrap();
    let total = base + (panel_height_logical * scale).round() as u32;

    let width = match width_logical {
        Some(w) if w > 0.0 => ((w * scale).round() as u32).clamp(1, screen.width),
        _ => screen.width,
    };
    let x = ((screen.width - width) / 2) as i32;

    // The window never moves or resizes (see MAX_PANEL_LOGICAL); we just
    // choose how much of it is visible. `x` is the left edge of the visible
    // part, centred, which is where the pill sits in floating mode.
    #[cfg(target_os = "windows")]
    {
        let win_h = window.outer_size().map_err(|e| e.to_string())?.height;
        let total = total.min(win_h);
        let (top, bottom) = if edge == "top" {
            (0, total as i32)
        } else {
            (win_h as i32 - total as i32, win_h as i32)
        };
        return set_visible_region(&window, (x, top, x + width as i32, bottom));
    }

    #[cfg(not(target_os = "windows"))]
    {
        let y = if edge == "top" { 0 } else { screen.height as i32 - total as i32 };
        window
            .set_size(tauri::PhysicalSize::new(width, total))
            .map_err(|e| e.to_string())?;
        window
            .set_position(tauri::PhysicalPosition::new(x, y))
            .map_err(|e| e.to_string())
    }
}

/// "Close Centari Bar" from the right-click menu. Same clean exit as the
/// tray's Quit: give the real taskbar (and the screen's work area) back
/// first.
#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    taskbar::show();
    app.exit(0);
}

/// The dock's base height in logical (CSS) pixels.
#[tauri::command]
fn get_dock_height(window: WebviewWindow, state: State<DockState>) -> f64 {
    let scale = window.scale_factor().unwrap_or(1.0);
    *state.0.lock().unwrap() as f64 / scale
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(DockState(Mutex::new(48)))
        .manage(system::MonitorState::new())
        .manage(clipboard::ClipboardState::new())
        .invoke_handler(tauri::generate_handler![
            system::get_system_stats,
            config::load_config,
            config::save_config,
            apps::launch_app,
            apps::pick_app,
            apps::scan_apps,
            apps::open_task_manager,
            quit_app,
            apps::resolve_apps,
            apps::get_running_apps,
            openwin::list_windows,
            openwin::activate_window,
            openwin::minimize_window,
            openwin::close_window,
            openwin::open_start_menu,
            resize_dock,
            set_taskbar_mode,
            get_dock_height,
            taskbar::hide_real_taskbar,
            taskbar::show_real_taskbar,
            power::lock_pc,
            power::sleep_pc,
            power::restart_pc,
            power::shutdown_pc,
            power::volume_mute,
            power::volume_down,
            power::volume_up,
            power::media_next,
            power::media_prev,
            power::media_play_pause,
            power::open_quick_settings,
            power::show_desktop,
            power::open_notifications,
            power::switch_language,
            power::open_osk,
            tray::get_tray_apps,
            media::get_now_playing,
            clipboard::get_clipboard_history,
            clipboard::copy_to_clipboard,
            clipboard::clear_clipboard_history,
        ])
        .setup(|app| {
            let window = app
                .get_webview_window("dock")
                .expect("dock window is defined in tauri.conf.json");

            // Measure + match the real taskbar's size BEFORE hiding it —
            // see position_dock's own comment for why the order matters.
            let cfg = config::load_config();
            position_dock(&window, &cfg.taskbar_mode);
            apply_taskbar_mode(&window, &cfg.taskbar_mode);
            taskbar::spawn_watcher();
            openwin::spawn_start_watcher();

            window.show()?;

            // Safety net: if the window is ever destroyed some way other
            // than the tray's own Quit item (which already restores the
            // taskbar below), make sure the real taskbar doesn't stay
            // hidden behind it. Harmless to call even if it's already
            // showing.
            window.on_window_event(|event| {
                if let tauri::WindowEvent::Destroyed = event {
                    taskbar::show();
                }
            });

            clipboard::ClipboardState::spawn_watcher(app.handle().clone());

            // Tray icon: left-click toggles the dock, menu gives Show/Hide/Quit.
            // This is the normal way to keep a dock like this reachable even
            // when you've clicked "Hide" or it's covered by a fullscreen app.
            let show_item = MenuItem::with_id(app, "show", "Show dock", true, None::<&str>)?;
            let hide_item = MenuItem::with_id(app, "hide", "Hide dock", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit Centari Bar", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_item, &hide_item, &quit_item])?;

            TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .menu(&menu)
                .tooltip("Centari Bar")
                .on_menu_event(move |app, event| match event.id().as_ref() {
                    "show" => {
                        if let Some(w) = app.get_webview_window("dock") {
                            let _ = w.show();
                        }
                    }
                    "hide" => {
                        if let Some(w) = app.get_webview_window("dock") {
                            let _ = w.hide();
                        }
                    }
                    "quit" => {
                        // Restore the real taskbar before exiting — the
                        // normal, expected quit path.
                        taskbar::show();
                        app.exit(0);
                    }
                    _ => {}
                })
                .build(app)?;

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Centari Bar");
}

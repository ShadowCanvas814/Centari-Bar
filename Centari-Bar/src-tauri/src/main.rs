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

use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use std::sync::Mutex;
use tauri::{Manager, State, WebviewWindow};

/// The dock's base (no-panel) height in physical pixels, measured from the
/// real taskbar at startup. Shared so `resize_dock` can grow/shrink the
/// window for panels without the frontend needing any window-API access.
struct DockState(Mutex<u32>);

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

    let edge = config::load_config().dock_edge;
    let _ = window.set_size(tauri::PhysicalSize::new(screen.width, height));
    let y = if edge == "top" { 0 } else { screen.height as i32 - height as i32 };
    let _ = window.set_position(tauri::PhysicalPosition::new(0, y));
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

/// Grows the dock window to fit an open panel (or shrinks it back with
/// `panel_height_logical = 0`), keeping the docked edge fixed.
///
/// `width_logical`: in floating mode the window is only as wide as the pill
/// (centred) so the empty space beside it never blocks clicks on the apps
/// underneath; pass 0 (replace mode) for full screen width.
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

    let y = if edge == "top" { 0 } else { screen.height as i32 - total as i32 };

    // Nothing to do if it's already exactly there (stops needless redraws).
    if let (Ok(pos), Ok(size)) = (window.outer_position(), window.outer_size()) {
        if pos.x == x && pos.y == y && size.width == width && size.height == total {
            return Ok(());
        }
    }

    // Size and position in ONE call. Doing them separately made the window
    // briefly sit in the wrong place, which showed as a flash whenever a
    // menu or panel opened.
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, SWP_NOACTIVATE, SWP_NOZORDER,
        };
        if let Ok(h) = window.hwnd() {
            let hwnd = HWND(h.0 as *mut std::ffi::c_void);
            return unsafe {
                SetWindowPos(hwnd, None, x, y, width as i32, total as i32, SWP_NOZORDER | SWP_NOACTIVATE)
            }
            .map_err(|e| e.to_string());
        }
    }
    window
        .set_size(tauri::PhysicalSize::new(width, total))
        .map_err(|e| e.to_string())?;
    window
        .set_position(tauri::PhysicalPosition::new(x, y))
        .map_err(|e| e.to_string())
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

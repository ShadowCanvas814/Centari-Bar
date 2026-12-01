// Don't spawn an extra console window on release builds on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod apps;
mod clipboard;
mod config;
mod media;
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

/// Sizes and positions the dock to exactly cover the real Windows taskbar's
/// spot — full screen width, flush with the bottom edge, same height as the
/// real thing — so that hiding the real taskbar (see `taskbar::hide`, called
/// right after this in `setup`) reads as "replaced" rather than leaving a
/// gap or a mismatched floating bar. Call this BEFORE hiding the real
/// taskbar: it reads that taskbar's own height to match it exactly, which
/// only works while it's still there to measure.
fn position_dock(window: &WebviewWindow) {
    let Ok(Some(monitor)) = window.primary_monitor() else {
        return;
    };
    let screen = monitor.size();
    let scale = monitor.scale_factor();

    // Matching the real taskbar's measured height (rather than a hardcoded
    // number) covers different DPI scales and Windows' own "taskbar size"
    // setting. 48 logical pixels is Windows' long-standing default, used
    // only as a fallback if the real taskbar can't be found at all (e.g.
    // this build somehow runs on a non-Windows OS).
    // The real taskbar is hidden anyway, so the window is allowed to be
    // taller than it (72 logical px minimum) to fit the tile-style dock.
    let min_height = (72.0 * scale) as u32;
    let height = taskbar::rect()
        .map(|(_, _, _, h)| h as u32)
        .unwrap_or(min_height)
        .max(min_height);

    if let Some(state) = window.try_state::<DockState>() {
        *state.0.lock().unwrap() = height;
    }

    let edge = config::load_config().dock_edge;
    let _ = window.set_size(tauri::PhysicalSize::new(screen.width, height));
    let y = if edge == "top" { 0 } else { screen.height as i32 - height as i32 };
    let _ = window.set_position(tauri::PhysicalPosition::new(0, y));
}

/// Grows the dock window to fit an open panel (or shrinks it back with
/// `panel_height_logical = 0`), keeping the docked edge fixed. Done in Rust
/// because the JS window API has no primary-monitor getter on the window
/// object, which is what made the Settings button appear to do nothing.
#[tauri::command]
fn resize_dock(
    window: WebviewWindow,
    state: State<DockState>,
    panel_height_logical: f64,
    edge: String,
) -> Result<(), String> {
    let monitor = window
        .primary_monitor()
        .map_err(|e| e.to_string())?
        .ok_or("no primary monitor")?;
    let screen = monitor.size();
    let scale = monitor.scale_factor();
    let base = *state.0.lock().unwrap();
    let total = base + (panel_height_logical * scale).round() as u32;

    window
        .set_size(tauri::PhysicalSize::new(screen.width, total))
        .map_err(|e| e.to_string())?;
    let y = if edge == "top" { 0 } else { screen.height as i32 - total as i32 };
    window
        .set_position(tauri::PhysicalPosition::new(0, y))
        .map_err(|e| e.to_string())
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
            apps::resolve_apps,
            apps::get_running_apps,
            resize_dock,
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
            position_dock(&window);

            let cfg = config::load_config();
            if cfg.replace_taskbar {
                taskbar::hide();
            }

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

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

#[derive(Serialize, Deserialize, Clone)]
pub struct PinnedApp {
    pub name: String,
    pub path: String,
    /// A short user-chosen label (a couple of characters, or an emoji) shown
    /// on the dock instead of the auto-derived first letter of `name`.
    /// `None` until the user sets one in Settings.
    #[serde(default)]
    pub icon_glyph: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct WeatherLoc {
    pub name: String,
    pub lat: f64,
    pub lon: f64,
    /// IANA zone of this place (e.g. "Europe/London"), used by the world
    /// clock in Auto mode. Optional so configs saved by older builds load.
    #[serde(default)]
    pub timezone: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct TodoItem {
    pub text: String,
    pub done: bool,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct AgendaItem {
    pub text: String,
    /// A `datetime-local` string straight from the HTML input, e.g.
    /// "2026-12-05T14:00". Kept as the browser gave it rather than parsed
    /// on the Rust side — the frontend already needs a JS `Date` to compute
    /// "next" and relative time, so that's where parsing happens too.
    pub when: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct AppConfig {
    /// Widget ids in display order, e.g. ["clock", "system", "weather", ...].
    /// Dragging a widget in the settings panel just reorders this list.
    pub widget_order: Vec<String>,
    /// Which widget ids are currently shown.
    pub enabled_widgets: Vec<String>,
    pub pinned_apps: Vec<PinnedApp>,
    pub todos: Vec<TodoItem>,
    #[serde(default)]
    pub agenda: Vec<AgendaItem>,
    pub dock_edge: String, // "bottom" | "top"
    pub accent: String,    // hex color for the one accent used across the UI
    /// Whether Centari Bar hides the real Windows taskbar while it's
    /// running, to actually replace it rather than just float above it.
    #[serde(default = "default_true")]
    pub replace_taskbar: bool,
    #[serde(default)]
    pub notes: String,
    /// The zone used when `world_clock_mode` is "manual".
    #[serde(default = "default_world_clock_tz")]
    pub world_clock_tz: String,
    /// "auto" = follow the detected / chosen location's timezone;
    /// "manual" = always show `world_clock_tz`, never overridden.
    #[serde(default = "default_world_clock_mode")]
    pub world_clock_mode: String,
    /// System tray widget: start from whichever icons Windows itself has
    /// pinned to the taskbar corner (Windows 11).
    #[serde(default = "default_true")]
    pub tray_mirror: bool,
    /// Exe paths (lower-case) the user pinned to the tray widget by hand.
    #[serde(default)]
    pub tray_pinned: Vec<String>,
    /// Exe paths (lower-case) the user unpinned, even if Windows pins them.
    #[serde(default)]
    pub tray_hidden: Vec<String>,
    #[serde(default)]
    pub now_playing_moved: bool,
    /// "glass" | "ios_glass" | "midnight" | "black" | "white"
    #[serde(default = "default_dock_style")]
    pub dock_style: String,
    /// "pill" (floating, content-width) | "full" (edge to edge)
    #[serde(default = "default_dock_shape")]
    pub dock_shape: String,
    /// `None` = detect the location automatically; `Some` = a city the user
    /// picked in Settings.
    #[serde(default)]
    pub weather_loc: Option<WeatherLoc>,
    /// "replace" = the dock takes over the taskbar's strip (apps stop above
    /// it); "floating" = the taskbar is gone, apps use the full screen and
    /// the pill floats over them.
    #[serde(default)]
    pub taskbar_mode: String,
    /// "Lock the bar": stops tiles being dragged or removed by accident
    /// (like Windows' "Lock the taskbar").
    #[serde(default)]
    pub bar_locked: bool,
    /// Which drive the Storage widget shows, picked from its right-click
    /// menu. The mount point (e.g. "C:\\"), or `None` for the original
    /// "all drives summed" behaviour.
    #[serde(default)]
    pub disk_drive: Option<String>,
}

fn default_dock_style() -> String {
    "glass".to_string()
}

fn default_dock_shape() -> String {
    "pill".to_string()
}

fn default_world_clock_tz() -> String {
    "America/New_York".to_string()
}

fn default_world_clock_mode() -> String {
    "auto".to_string()
}

fn default_true() -> bool {
    true
}

/// Every widget id the dock knows about, in a sensible default order. Kept
/// as one list so load_config (below) can backfill it into an older saved
/// config instead of silently never showing newly added widgets.
fn all_widget_ids() -> Vec<String> {
    [
        "start",
        "clock",
        "now_playing",
        "system",
        "disk",
        "network",
        "battery",
        "cpu_temp",
        "uptime",
        "weather",
        "world_clock",
        "search",
        "screenshot",
        "todo",
        "notes",
        "agenda",
        "clipboard",
        "pomodoro",
        "power",
        "volume",
        "tray",
        "quick_settings",
        "day_progress",
        "month_progress",
        "year_progress",
        "recent_files",
        "recycle_bin",
        "show_desktop",
        "notifications",
        "osk",
        "weather_details",
        "weather_hourly",
        "weather_sunrise",
        "weather_forecast",
        "top_cpu",
        "top_ram",
        "now_playing_mini",
        "now_playing_bar",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect()
}

/// Shown out of the box; everything else in `all_widget_ids()` still shows
/// up in Settings to turn on, just not pre-enabled — 17 widgets all running
/// at once by default would make for a cluttered first impression.
fn default_enabled_widgets() -> Vec<String> {
    ["start", "clock", "now_playing", "system", "battery", "agenda", "weather"]
        .iter()
        .map(|s| s.to_string())
        .collect()
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            widget_order: all_widget_ids(),
            enabled_widgets: default_enabled_widgets(),
            pinned_apps: vec![],
            todos: vec![],
            agenda: vec![],
            dock_edge: "bottom".to_string(),
            accent: "#e8b960".to_string(), // warm starlight gold
            replace_taskbar: true,
            notes: String::new(),
            world_clock_tz: default_world_clock_tz(),
            world_clock_mode: default_world_clock_mode(),
            tray_mirror: true,
            tray_pinned: vec![],
            tray_hidden: vec![],
            now_playing_moved: true,
            dock_style: default_dock_style(),
            dock_shape: default_dock_shape(),
            weather_loc: None,
            taskbar_mode: "replace".to_string(),
            bar_locked: false,
            disk_drive: None,
        }
    }
}

fn config_path() -> PathBuf {
    let mut dir = dirs::config_dir().unwrap_or_else(std::env::temp_dir);
    dir.push("centari-bar");
    let _ = fs::create_dir_all(&dir);
    dir.push("config.json");
    dir
}

#[tauri::command]
pub fn load_config() -> AppConfig {
    let path = config_path();
    let mut config = match fs::read_to_string(&path) {
        Ok(contents) => match serde_json::from_str(&contents) {
            Ok(c) => c,
            Err(_) => {
                // Unreadable (hand-edited, truncated, ...). Keep a copy
                // instead of silently resetting every setting to default.
                let _ = fs::copy(&path, path.with_extension("json.bak"));
                AppConfig::default()
            }
        },
        Err(_) => AppConfig::default(),
    };

    // Backfill: if this config was saved by an older build that didn't know
    // about some widget yet, make it available in Settings (appended at the
    // end) rather than leaving it permanently invisible for an upgrading
    // user — but leave it off by default, same as a fresh install would.
    for id in all_widget_ids() {
        if !config.widget_order.contains(&id) {
            config.widget_order.push(id);
        }
    }

    // Migration: Now playing now lives right after the clock. Move it there
    // for configs saved before that change (only once — if it's already
    // directly after the clock, or the user has put it elsewhere on purpose
    // after migrating, `now_playing_moved` stops us doing it again).
    if !config.now_playing_moved {
        config.widget_order.retain(|w| w != "now_playing");
        let pos = config
            .widget_order
            .iter()
            .position(|w| w == "clock")
            .map(|i| i + 1)
            .unwrap_or(0);
        config.widget_order.insert(pos, "now_playing".to_string());
        config.now_playing_moved = true;
    }

    if config.world_clock_mode != "auto" && config.world_clock_mode != "manual" {
        config.world_clock_mode = default_world_clock_mode();
    }

    if config.taskbar_mode != "replace" && config.taskbar_mode != "floating" {
        config.taskbar_mode = "replace".to_string();
    }

    config
}

#[tauri::command]
pub fn save_config(config: AppConfig) -> Result<(), String> {
    let path = config_path();
    let json = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
    fs::write(&path, json).map_err(|e| e.to_string())
}

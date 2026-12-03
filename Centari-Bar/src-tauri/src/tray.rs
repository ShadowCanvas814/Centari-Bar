//! The system tray ("notification area"), mirrored from Windows.
//!
//! Windows has no public API that lists another app's tray icons, and on
//! Windows 11 the tray is drawn by the shell itself, so the old trick of
//! reading Explorer's toolbar is gone too. What Windows 11 (22H2+) does keep
//! is one registry key per app that has ever shown a tray icon:
//!
//!   HKCU\Control Panel\NotifyIconSettings\<id>
//!       ExecutablePath   the app's exe
//!       InitialTooltip   its tooltip
//!       IsPromoted       1 = "show on the taskbar" (pinned in the corner),
//!                        0 = lives in the hidden-icons overflow
//!
//! That is exactly the "which tray icons are pinned" list from
//! Settings > Personalization > Taskbar > Other system tray icons, so we read
//! it, keep the apps that are running right now, and hand the UI both groups.
//! Windows 10 has no such key (it uses an undocumented binary blob), so there
//! the list is simply empty and the tray widget says so.
//!
//! Icons come from the same cached extractor the pinned apps use
//! (`apps::resolve_apps`); clicking one is handled in the UI.

use serde::Serialize;
use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

#[derive(Serialize, Clone)]
pub struct TrayApp {
    /// Full path of the exe behind the tray icon.
    pub path: String,
    pub name: String,
    /// True if Windows itself shows this icon in the taskbar corner.
    pub promoted: bool,
}

#[derive(Clone)]
struct RegEntry {
    path: String,
    tooltip: String,
    promoted: bool,
}

/// Registry reads go through `reg.exe` (no extra crate, no PowerShell
/// start-up cost); the answer is cached because it almost never changes.
static REG_CACHE: Mutex<Option<(Instant, Vec<RegEntry>)>> = Mutex::new(None);
const REG_TTL: Duration = Duration::from_secs(10);

/// Windows stores some paths as `{KnownFolderGuid}\rest\of\path.exe`.
#[cfg(target_os = "windows")]
fn expand_known_folder(raw: &str) -> String {
    let Some(rest) = raw.strip_prefix('{') else {
        return raw.to_string();
    };
    let Some((guid, tail)) = rest.split_once('}') else {
        return raw.to_string();
    };
    let env = |k: &str| std::env::var(k).unwrap_or_default();
    let base = match guid.to_uppercase().as_str() {
        "905E63B6-C1BF-494E-B29C-65B732D3D21A" | "6D809377-6AF0-444B-8957-A3773F02200E" => {
            env("ProgramW6432")
        }
        "7C5A40EF-A0FB-4BFC-874A-C0F2E0B9FA8E" => env("ProgramFiles(x86)"),
        "F38BF404-1D43-42F2-9305-67DE0B28FC23" => env("SystemRoot"),
        "1AC14E77-02E7-4E5D-B744-2EB1AE5198B7" => format!(r"{}\System32", env("SystemRoot")),
        "D65231B0-B2F1-4857-A4CE-A8E7C6EA7D27" => format!(r"{}\SysWOW64", env("SystemRoot")),
        "F1B32785-6FBA-4FCF-9D55-7B8E7F157091" => env("LOCALAPPDATA"),
        "3EB685DB-65F9-4CF6-A03A-E3EF65729F3D" => env("APPDATA"),
        "62AB5D82-FDC1-4DC3-A9DD-070D1D495D97" => env("ProgramData"),
        "5E6C858F-0E22-4760-9AFE-EA3317B67173" => env("USERPROFILE"),
        _ => String::new(),
    };
    if base.is_empty() {
        return raw.to_string();
    }
    format!("{}{}", base, tail)
}

#[cfg(target_os = "windows")]
fn read_registry() -> Vec<RegEntry> {
    use std::os::windows::process::CommandExt;
    let out = std::process::Command::new("reg")
        .args(["query", r"HKCU\Control Panel\NotifyIconSettings", "/s"])
        .creation_flags(0x08000000) // CREATE_NO_WINDOW
        .output();
    let Ok(out) = out else { return vec![] };
    if !out.status.success() {
        return vec![]; // no such key: Windows 10 or older
    }
    let text = String::from_utf8_lossy(&out.stdout);

    // Output looks like:
    //   HKEY_CURRENT_USER\Control Panel\NotifyIconSettings\1234
    //       ExecutablePath    REG_SZ    C:\path\app.exe
    //       IsPromoted    REG_DWORD    0x1
    let mut entries = Vec::new();
    let mut cur: Option<RegEntry> = None;
    for line in text.lines() {
        if line.starts_with("HKEY_") {
            if let Some(e) = cur.take() {
                entries.push(e);
            }
            cur = Some(RegEntry { path: String::new(), tooltip: String::new(), promoted: false });
            continue;
        }
        let Some(e) = cur.as_mut() else { continue };
        let t = line.trim();
        let Some((name, rest)) = t.split_once("    ") else { continue };
        let Some((ty, data)) = rest.trim_start().split_once("    ") else { continue };
        let data = data.trim();
        match (name, ty) {
            ("ExecutablePath", "REG_SZ") => e.path = expand_known_folder(data),
            ("InitialTooltip", "REG_SZ") => e.tooltip = data.to_string(),
            ("IsPromoted", "REG_DWORD") => e.promoted = data == "0x1",
            _ => {}
        }
    }
    if let Some(e) = cur.take() {
        entries.push(e);
    }
    entries
}

#[cfg(not(target_os = "windows"))]
fn read_registry() -> Vec<RegEntry> {
    vec![]
}

fn registry_entries() -> Vec<RegEntry> {
    let mut cache = REG_CACHE.lock().unwrap();
    if let Some((at, list)) = cache.as_ref() {
        if at.elapsed() < REG_TTL {
            return list.clone();
        }
    }
    let fresh = read_registry();
    *cache = Some((Instant::now(), fresh.clone()));
    fresh
}

static PROCS: OnceLock<Mutex<sysinfo::System>> = OnceLock::new();

/// (lower-cased full exe paths of running processes, lower-cased names of the
/// running processes whose path Windows would not let us read, e.g. elevated
/// ones — those can only be matched by file name).
fn running() -> (HashSet<String>, HashSet<String>) {
    let sys = PROCS.get_or_init(|| Mutex::new(sysinfo::System::new()));
    let mut sys = sys.lock().unwrap();
    sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
    let mut paths = HashSet::new();
    let mut unknown = HashSet::new();
    for p in sys.processes().values() {
        match p.exe() {
            Some(exe) => {
                paths.insert(exe.to_string_lossy().to_lowercase());
            }
            None => {
                unknown.insert(p.name().to_string_lossy().to_lowercase());
            }
        }
    }
    (paths, unknown)
}

fn pretty_name(path: &str, tooltip: &str) -> String {
    // reg.exe prints in the console code page, so only trust plain ASCII.
    if !tooltip.is_empty() && tooltip.is_ascii() && tooltip.len() <= 40 {
        return tooltip.to_string();
    }
    let stem = std::path::Path::new(path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("App");
    let mut chars = stem.chars();
    match chars.next() {
        Some(c) => c.to_uppercase().collect::<String>() + chars.as_str(),
        None => "App".to_string(),
    }
}

fn collect() -> Vec<TrayApp> {
    let entries = registry_entries();
    if entries.is_empty() {
        return vec![];
    }
    let (paths, unknown) = running();

    let mut out: Vec<TrayApp> = Vec::new();
    for e in entries {
        if e.path.is_empty() {
            continue;
        }
        let lower = e.path.to_lowercase();
        let file = std::path::Path::new(&lower)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_string();
        let is_running = paths.contains(&lower) || (!file.is_empty() && unknown.contains(&file));
        if !is_running {
            continue;
        }
        // One app can own several tray icons: one tile, pinned if any is.
        if let Some(existing) = out.iter_mut().find(|a| a.path.to_lowercase() == lower) {
            existing.promoted |= e.promoted;
            continue;
        }
        out.push(TrayApp { name: pretty_name(&e.path, &e.tooltip), path: e.path, promoted: e.promoted });
    }
    out.sort_by(|a, b| b.promoted.cmp(&a.promoted).then(a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    out
}

/// Every app that currently has a tray icon, with whether Windows pins it.
#[tauri::command]
pub async fn get_tray_apps() -> Vec<TrayApp> {
    tauri::async_runtime::spawn_blocking(collect)
        .await
        .unwrap_or_default()
}

use std::process::Command;
use tauri_plugin_dialog::DialogExt;

/// Launches a pinned app (or any file) by handing the path to the OS shell,
/// the same way double-clicking it would. On Windows this correctly follows
/// `.lnk` shortcuts and opens documents in their default app, not just .exe.
///
/// TODO(windows-api): `cmd /C start "" <path>` is the portable way to do this
/// from Rust without extra crates. If you want elevated launches or jump-list
/// style "recent" tracking later, that's `ShellExecuteExW` directly via the
/// `windows` crate instead.
#[tauri::command]
pub fn launch_app(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        Command::new("cmd")
            .args(["/C", "start", "", &path])
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        Command::new("xdg-open")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Opens a native "pick a file" dialog so the user can add a pinned app
/// without typing a path. Returns the chosen path, or None if cancelled.
#[tauri::command]
pub async fn pick_app(app: tauri::AppHandle) -> Option<String> {
    let file = app.dialog().file().blocking_pick_file();
    file.map(|f| f.to_string())
}

#[derive(serde::Serialize)]
pub struct InstalledApp {
    pub name: String,
    pub path: String,
}

/// Recursively collects `.lnk` shortcuts under `dir` into `out`, keyed by
/// lowercase display name so the same app appearing in both the per-user
/// and all-users Start Menu is only listed once.
fn collect_shortcuts(
    dir: &std::path::Path,
    out: &mut std::collections::BTreeMap<String, InstalledApp>,
    depth: u8,
) {
    if depth > 4 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_shortcuts(&path, out, depth + 1);
            continue;
        }
        let is_lnk = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("lnk"))
            .unwrap_or(false);
        if !is_lnk {
            continue;
        }
        let Some(name) = path.file_stem().and_then(|n| n.to_str()) else {
            continue;
        };
        let lower = name.to_lowercase();
        // Skip uninstallers, readmes and other Start Menu clutter.
        if lower.contains("uninstall") || lower.contains("readme") || lower.contains("help") {
            continue;
        }
        out.entry(lower).or_insert(InstalledApp {
            name: name.to_string(),
            path: path.to_string_lossy().to_string(),
        });
    }
}

/// Scans the Start Menu (per-user + all-users) for installed apps so the
/// Settings panel can offer a clickable list instead of a file dialog.
/// Pinning stores the `.lnk` path, which `launch_app` already follows.
#[tauri::command]
pub fn scan_apps() -> Vec<InstalledApp> {
    let mut found = std::collections::BTreeMap::new();
    let mut roots: Vec<std::path::PathBuf> = vec![];

    if let Ok(appdata) = std::env::var("APPDATA") {
        roots.push(std::path::PathBuf::from(appdata).join(r"Microsoft\Windows\Start Menu\Programs"));
    }
    if let Ok(pd) = std::env::var("ProgramData") {
        roots.push(std::path::PathBuf::from(pd).join(r"Microsoft\Windows\Start Menu\Programs"));
    }

    for root in roots {
        collect_shortcuts(&root, &mut found, 0);
    }
    found.into_values().collect()
}

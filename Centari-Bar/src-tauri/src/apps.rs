use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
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
pub async fn scan_apps() -> Vec<InstalledApp> {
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

// ---------------------------------------------------------------------
// Real app icons + "is it running" detection
// ---------------------------------------------------------------------

#[derive(serde::Serialize, Clone)]
pub struct AppInfo {
    /// `data:image/png;base64,...`, or empty if no icon could be extracted
    /// (the UI falls back to a coloured letter badge).
    pub icon: String,
    /// The real executable behind a `.lnk` shortcut (or the path itself),
    /// used to tell whether the app is currently running.
    pub target: String,
}

fn icon_cache_dir() -> PathBuf {
    let mut dir = dirs::config_dir().unwrap_or_else(std::env::temp_dir);
    dir.push("centari-bar");
    dir.push("icons-v2"); // v2: old cache could hold mixed-up icons
    let _ = fs::create_dir_all(&dir);
    dir
}

/// FNV-1a, just to turn a path into a stable cache filename.
fn fnv(s: &str) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in s.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

fn data_url(b64: &str) -> String {
    if b64.trim().is_empty() {
        String::new()
    } else {
        format!("data:image/png;base64,{}", b64.trim())
    }
}

/// One PowerShell run for a whole batch: resolves each `.lnk` to its target
/// and pulls the associated icon as PNG via System.Drawing. Prints one line
/// per input: `index<TAB>target<TAB>base64png`.
#[cfg(target_os = "windows")]
const ICON_SCRIPT: &str = r#"
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Drawing
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$sh = New-Object -ComObject WScript.Shell
$paths = @(Get-Content -LiteralPath $args[0] -Encoding UTF8)
for ($i = 0; $i -lt $paths.Count; $i++) {
  $p = $paths[$i]
  $target = $p
  if ($p -like '*.lnk') {
    $t = $sh.CreateShortcut($p).TargetPath
    if ($t -and (Test-Path -LiteralPath $t)) { $target = $t }
  }
  $b64 = ''
  try {
    $ico = [System.Drawing.Icon]::ExtractAssociatedIcon($target)
    if ($ico) {
      $bmp = $ico.ToBitmap()
      $ms = New-Object System.IO.MemoryStream
      $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
      $b64 = [Convert]::ToBase64String($ms.ToArray())
    }
  } catch {}
  Write-Output ("{0}`t{1}`t{2}" -f $i, $target, $b64)
}
"#;

#[cfg(target_os = "windows")]
fn extract_with_powershell(paths: &[String]) -> Vec<(usize, String, String)> {
    use std::os::windows::process::CommandExt;
    // Every run gets its OWN temp files. Several batches can be in flight at
    // once (pinned apps + newly opened apps), and sharing one file let them
    // overwrite each other, which gave apps each other's icons.
    static RUN: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    let n = RUN.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let tag = format!("{}-{}", std::process::id(), n);
    let tmp = std::env::temp_dir();
    let list = tmp.join(format!("centari-icon-list-{tag}.txt"));
    let script = tmp.join(format!("centari-icon-extract-{tag}.ps1"));
    if fs::write(&list, paths.join("\n")).is_err() || fs::write(&script, ICON_SCRIPT).is_err() {
        return vec![];
    }
    let out = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"])
        .arg(&script)
        .arg(&list)
        .creation_flags(0x08000000) // CREATE_NO_WINDOW: no console flash
        .output();
    let _ = fs::remove_file(&list);
    let _ = fs::remove_file(&script);
    let Ok(out) = out else { return vec![] };
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|line| {
            let mut parts = line.splitn(3, '\t');
            let idx = parts.next()?.trim().parse::<usize>().ok()?;
            let target = parts.next()?.to_string();
            let b64 = parts.next().unwrap_or("").trim().to_string();
            Some((idx, target, b64))
        })
        .collect()
}

#[cfg(not(target_os = "windows"))]
fn extract_with_powershell(_paths: &[String]) -> Vec<(usize, String, String)> {
    vec![]
}

fn resolve_blocking(paths: Vec<String>) -> HashMap<String, AppInfo> {
    let dir = icon_cache_dir();
    let mut out = HashMap::new();
    let mut missing: Vec<String> = vec![];

    for p in &paths {
        let key = format!("{:016x}", fnv(p));
        let icon = fs::read_to_string(dir.join(format!("{key}.b64"))).ok();
        let target = fs::read_to_string(dir.join(format!("{key}.target"))).ok();
        match (icon, target) {
            (Some(i), Some(t)) => {
                out.insert(p.clone(), AppInfo { icon: data_url(&i), target: t });
            }
            _ => missing.push(p.clone()),
        }
    }

    if !missing.is_empty() {
        let results = extract_with_powershell(&missing);
        let mut done = vec![false; missing.len()];
        for (idx, target, b64) in results {
            let Some(path) = missing.get(idx) else { continue };
            let key = format!("{:016x}", fnv(path));
            let _ = fs::write(dir.join(format!("{key}.b64")), &b64);
            let _ = fs::write(dir.join(format!("{key}.target")), &target);
            out.insert(path.clone(), AppInfo { icon: data_url(&b64), target });
            done[idx] = true;
        }
        // Anything PowerShell never reported on: no icon, path as target
        // (not cached, so a later run can try again).
        for (i, path) in missing.iter().enumerate() {
            if !done[i] {
                out.insert(path.clone(), AppInfo { icon: String::new(), target: path.clone() });
            }
        }
    }
    out
}

/// Icons + real exe targets for a batch of pinned/installed apps. Results
/// are cached on disk, so only the first sighting of an app costs a
/// PowerShell run. Async so it never blocks the UI thread.
#[tauri::command]
pub async fn resolve_apps(paths: Vec<String>) -> HashMap<String, AppInfo> {
    tauri::async_runtime::spawn_blocking(move || resolve_blocking(paths))
        .await
        .unwrap_or_default()
}

static PROCS: OnceLock<Mutex<sysinfo::System>> = OnceLock::new();

/// Lower-cased names of every running process (e.g. "chrome.exe"), used to
/// show the "running" dot under pinned apps.
#[tauri::command]
pub async fn get_running_apps() -> Vec<String> {
    let sys = PROCS.get_or_init(|| Mutex::new(sysinfo::System::new()));
    let mut sys = sys.lock().unwrap();
    sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
    let mut names: Vec<String> = sys
        .processes()
        .values()
        .map(|p| p.name().to_string_lossy().to_lowercase())
        .collect();
    names.sort();
    names.dedup();
    names
}

/// Opens Task Manager. It goes through `cmd /C start` so the shell (not
/// us) handles any elevation prompt, the same way Win+R would.
#[tauri::command]
pub async fn open_task_manager() {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("cmd")
            .args(["/C", "start", "", "taskmgr.exe"])
            .creation_flags(0x08000000) // CREATE_NO_WINDOW: no console flash
            .spawn();
    }
}

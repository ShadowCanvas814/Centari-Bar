/// The real taskbar's rectangle, in physical pixels: (x, y, width, height).
/// `None` if it can't be found (not on Windows, or some future Windows
/// renames the class this relies on).
#[cfg(target_os = "windows")]
pub fn rect() -> Option<(i32, i32, i32, i32)> {
    platform::rect()
}
#[cfg(not(target_os = "windows"))]
pub fn rect() -> Option<(i32, i32, i32, i32)> {
    None
}

/// Hides the real taskbar outright so Centari Bar's own bar is the only
/// thing occupying that screen edge. Safe to call repeatedly.
#[cfg(target_os = "windows")]
pub fn hide() {
    platform::hide()
}
#[cfg(not(target_os = "windows"))]
pub fn hide() {}

/// Restores the real taskbar. Called on every normal quit path (see
/// main.rs), and as a safety net if the window is ever destroyed some other
/// way. If this never runs at all — the process gets killed outright rather
/// than exiting normally — the fix is to open Task Manager and restart
/// "Windows Explorer", or run `explorer.exe` from the Win+R Run dialog.
pub fn show() {
    floating_off();
    show_window();
}
#[cfg(target_os = "windows")]
fn show_window() {
    platform::show()
}
#[cfg(not(target_os = "windows"))]
fn show_window() {}

// ---------------------------------------------------------------------
// Floating mode: apps use the WHOLE screen and the dock floats over them.
//
// Just hiding the taskbar isn't enough for that — Windows keeps the strip
// it used to occupy reserved (the "work area"), so maximized windows stop
// short of the bottom. In floating mode we set the work area to the full
// screen ourselves, remember the original so it can be put back, and
// re-assert it every couple of seconds in case Explorer resets it.
// The work area is not saved to disk by Windows (we never pass
// SPIF_UPDATEINIFILE), so if the app is ever killed outright, restarting
// Explorer or signing out puts everything back.
// ---------------------------------------------------------------------
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

type Area = (i32, i32, i32, i32); // left, top, right, bottom

static FLOATING: AtomicBool = AtomicBool::new(false);
static TARGET: Mutex<Option<Area>> = Mutex::new(None);
static ORIGINAL: Mutex<Option<Area>> = Mutex::new(None);
/// What Windows actually reported right after we set the work area. It
/// doesn't always hand back exactly the rectangle we asked for, and
/// comparing against OUR rectangle instead of this is what made the watcher
/// think something had changed every 2 seconds and re-apply it — which
/// makes every maximized window visibly resize, over and over.
static APPLIED: Mutex<Option<Area>> = Mutex::new(None);

#[cfg(target_os = "windows")]
fn get_work_area() -> Option<Area> {
    platform::get_work_area()
}
#[cfg(not(target_os = "windows"))]
fn get_work_area() -> Option<Area> {
    None
}

#[cfg(target_os = "windows")]
fn set_work_area(a: Area) {
    platform::set_work_area(a)
}
#[cfg(not(target_os = "windows"))]
fn set_work_area(_a: Area) {}

/// Hides the taskbar and gives apps the full screen (`full` = the primary
/// monitor's rectangle in physical pixels).
pub fn floating_on(full: Area) {
    {
        let mut original = ORIGINAL.lock().unwrap();
        if original.is_none() {
            *original = get_work_area();
        }
    }
    *TARGET.lock().unwrap() = Some(full);
    FLOATING.store(true, Ordering::SeqCst);
    hide();
    apply_work_area(full);
}

/// Sets the work area (which makes Windows re-lay-out every maximized
/// window) and records what it ended up as.
fn apply_work_area(a: Area) {
    set_work_area(a);
    *APPLIED.lock().unwrap() = get_work_area();
}

/// Leaves floating mode and puts the original work area back.
pub fn floating_off() {
    FLOATING.store(false, Ordering::SeqCst);
    *APPLIED.lock().unwrap() = None;
    if let Some(original) = ORIGINAL.lock().unwrap().take() {
        set_work_area(original);
    }
}

/// Background thread that keeps floating mode in force if Explorer
/// restarts or resets the work area behind our back. It only acts when the
/// work area is different from BOTH what we asked for and what Windows
/// reported after we set it — and at most once every 15 seconds — so in
/// normal use it does nothing at all.
pub fn spawn_watcher() {
    std::thread::spawn(|| {
        let mut last_fix: Option<std::time::Instant> = None;
        loop {
            std::thread::sleep(std::time::Duration::from_secs(2));
            if !FLOATING.load(Ordering::SeqCst) {
                continue;
            }
            hide(); // a no-op unless the taskbar has reappeared
            let target = *TARGET.lock().unwrap();
            let applied = *APPLIED.lock().unwrap();
            let current = get_work_area();
            if let Some(t) = target {
                let drifted = current != applied && current != Some(t);
                let cooled = last_fix.map(|at| at.elapsed().as_secs() >= 15).unwrap_or(true);
                if drifted && cooled {
                    apply_work_area(t);
                    last_fix = Some(std::time::Instant::now());
                }
            }
        }
    });
}

#[tauri::command]
pub fn hide_real_taskbar() {
    hide();
}

#[tauri::command]
pub fn show_real_taskbar() {
    show();
}

#[cfg(target_os = "windows")]
mod platform {
    use super::Area;
    use std::ffi::c_void;
    use windows::core::w;
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::UI::WindowsAndMessaging::{
        FindWindowW, GetWindowRect, IsWindowVisible, ShowWindow, SystemParametersInfoW, SPIF_SENDCHANGE,
        SPI_GETWORKAREA, SPI_SETWORKAREA, SW_HIDE, SW_SHOW, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS,
    };

    pub fn get_work_area() -> Option<Area> {
        let mut r = RECT::default();
        unsafe {
            SystemParametersInfoW(
                SPI_GETWORKAREA,
                0,
                Some(&mut r as *mut RECT as *mut c_void),
                SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
            )
            .ok()?;
        }
        Some((r.left, r.top, r.right, r.bottom))
    }

    pub fn set_work_area((left, top, right, bottom): Area) {
        let mut r = RECT { left, top, right, bottom };
        let _ = unsafe {
            SystemParametersInfoW(
                SPI_SETWORKAREA,
                0,
                Some(&mut r as *mut RECT as *mut c_void),
                SPIF_SENDCHANGE,
            )
        };
    }

    /// The real taskbar's window class has been "Shell_TrayWnd" since
    /// Windows 95 — there's no public documented API for finding it, just
    /// this long-standing convention every taskbar-replacement tool relies
    /// on.
    fn find() -> Option<HWND> {
        unsafe { FindWindowW(w!("Shell_TrayWnd"), None).ok() }
    }

    pub fn rect() -> Option<(i32, i32, i32, i32)> {
        let hwnd = find()?;
        let mut r = RECT::default();
        unsafe { GetWindowRect(hwnd, &mut r).ok()? };
        Some((r.left, r.top, r.right - r.left, r.bottom - r.top))
    }

    pub fn hide() {
        if let Some(hwnd) = find() {
            // Only touch it if it's actually showing, so calling this
            // repeatedly never pokes the shell for no reason.
            if unsafe { IsWindowVisible(hwnd).as_bool() } {
                let _ = unsafe { ShowWindow(hwnd, SW_HIDE) };
            }
        }
    }

    pub fn show() {
        if let Some(hwnd) = find() {
            let _ = unsafe { ShowWindow(hwnd, SW_SHOW) };
        }
    }
}

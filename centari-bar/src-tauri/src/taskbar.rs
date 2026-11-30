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
#[cfg(target_os = "windows")]
pub fn show() {
    platform::show()
}
#[cfg(not(target_os = "windows"))]
pub fn show() {}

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
    use windows::core::w;
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::UI::WindowsAndMessaging::{
        FindWindowW, GetWindowRect, ShowWindow, SW_HIDE, SW_SHOW,
    };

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
            let _ = unsafe { ShowWindow(hwnd, SW_HIDE) };
        }
    }

    pub fn show() {
        if let Some(hwnd) = find() {
            let _ = unsafe { ShowWindow(hwnd, SW_SHOW) };
        }
    }
}

//! Which windows are open right now — the same set the Windows taskbar
//! would show a button for — plus focus / minimize / close for them.
//! Lets the dock behave like the real taskbar: clicking an app brings its
//! existing window forward instead of launching a second copy, and apps
//! that aren't pinned still appear while they're open.

use serde::Serialize;

#[derive(Serialize, Clone, Default)]
pub struct OpenWindow {
    /// The native window handle, as a plain integer so it round-trips
    /// through JSON.
    pub hwnd: isize,
    pub title: String,
    /// Full path of the owning program's exe ("" if it couldn't be read).
    pub exe: String,
    pub minimized: bool,
    /// True for the window that was in front the last time something other
    /// than Centari Bar was (clicking our own bar steals the real
    /// foreground, so "the app you were just in" is what counts).
    pub foreground: bool,
}

#[cfg(target_os = "windows")]
mod platform {
    use super::OpenWindow;
    use std::collections::HashMap;
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicIsize, Ordering};
    use std::sync::Mutex;
    use std::time::{Duration, Instant};
    use windows::core::{w, PWSTR};
    use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, WPARAM};
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        FindWindowExW, GetClassNameW, GetForegroundWindow, GetTopWindow, GetWindow,
        GetWindowLongPtrW, GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
        PostMessageW, SetForegroundWindow, ShowWindow, GWL_EXSTYLE, GW_HWNDNEXT, GW_OWNER,
        SW_MINIMIZE, SW_RESTORE, WM_CLOSE, WS_EX_APPWINDOW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
    };

    /// The last foreground window that wasn't ours.
    static LAST_FOREIGN_FG: AtomicIsize = AtomicIsize::new(0);

    fn to_isize(h: HWND) -> isize {
        h.0 as isize
    }

    fn from_isize(v: isize) -> HWND {
        HWND(v as *mut c_void)
    }

    fn pid_of(h: HWND) -> u32 {
        let mut pid = 0u32;
        unsafe {
            GetWindowThreadProcessId(h, Some(&mut pid));
        }
        pid
    }

    fn exe_of(pid: u32) -> String {
        unsafe {
            let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
                return String::new();
            };
            let mut buf = vec![0u16; 1024];
            let mut len = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(
                handle,
                PROCESS_NAME_WIN32,
                PWSTR(buf.as_mut_ptr()),
                &mut len,
            )
            .is_ok();
            let _ = CloseHandle(handle);
            if ok {
                String::from_utf16_lossy(&buf[..len as usize])
            } else {
                String::new()
            }
        }
    }

    fn class_of(h: HWND) -> String {
        let mut buf = [0u16; 256];
        let n = unsafe { GetClassNameW(h, &mut buf) };
        String::from_utf16_lossy(&buf[..n.max(0) as usize])
    }

    fn title_of(h: HWND) -> String {
        let mut buf = [0u16; 512];
        let n = unsafe { GetWindowTextW(h, &mut buf) };
        String::from_utf16_lossy(&buf[..n.max(0) as usize])
    }

    fn is_cloaked(h: HWND) -> bool {
        let mut cloaked = 0u32;
        let ok = unsafe {
            DwmGetWindowAttribute(
                h,
                DWMWA_CLOAKED,
                &mut cloaked as *mut u32 as *mut c_void,
                std::mem::size_of::<u32>() as u32,
            )
        }
        .is_ok();
        ok && cloaked != 0
    }

    /// Roughly the rule the taskbar / Alt-Tab use for "does this window get
    /// a button": visible, not cloaked (hidden UWP frames and windows on
    /// other virtual desktops are "cloaked"), titled, not a tool window,
    /// and not owned by another window.
    fn is_taskbar_window(h: HWND) -> bool {
        unsafe {
            if !IsWindowVisible(h).as_bool() || is_cloaked(h) {
                return false;
            }
            let ex = GetWindowLongPtrW(h, GWL_EXSTYLE) as u32;
            if ex & WS_EX_NOACTIVATE.0 != 0 && ex & WS_EX_APPWINDOW.0 == 0 {
                return false;
            }
            let tool = ex & WS_EX_TOOLWINDOW.0 != 0;
            let app = ex & WS_EX_APPWINDOW.0 != 0;
            if tool && !app {
                return false;
            }
            let has_owner = GetWindow(h, GW_OWNER).map(|o| !o.0.is_null()).unwrap_or(false);
            if has_owner && !app {
                return false;
            }
        }
        if title_of(h).is_empty() {
            return false;
        }
        !matches!(
            class_of(h).as_str(),
            "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
                | "Windows.UI.Core.CoreWindow"
        )
    }

    /// Some apps draw their window from a helper process. Steam's whole
    /// interface is rendered by steamwebhelper.exe, which would otherwise
    /// show up as a second, separate app. Treat it as the real program.
    fn fold_helper_exe(exe: String) -> String {
        let p = std::path::Path::new(&exe);
        let is_steam_helper = p
            .file_name()
            .and_then(|n| n.to_str())
            .map(|n| n.eq_ignore_ascii_case("steamwebhelper.exe"))
            .unwrap_or(false);
        if is_steam_helper {
            for dir in p.ancestors().skip(1) {
                let steam = dir.join("steam.exe");
                if steam.is_file() {
                    return steam.to_string_lossy().to_string();
                }
            }
        }
        exe
    }

    pub fn list() -> Vec<OpenWindow> {
        let own_pid = std::process::id();

        // Remember what was in front before our own bar took focus.
        let fg = unsafe { GetForegroundWindow() };
        if !fg.0.is_null() && pid_of(fg) != own_pid {
            LAST_FOREIGN_FG.store(to_isize(fg), Ordering::SeqCst);
        }
        let fg_hwnd = LAST_FOREIGN_FG.load(Ordering::SeqCst);

        let mut exe_cache: HashMap<u32, String> = HashMap::new();
        let mut out = Vec::new();
        let mut cur = unsafe { GetTopWindow(None).ok() }; // top of the z-order
        let mut guard = 0;

        while let Some(h) = cur {
            guard += 1;
            if guard > 5000 {
                break;
            }
            if is_taskbar_window(h) {
                let pid = pid_of(h);
                if pid != own_pid {
                    let mut real_pid = pid;
                    let mut exe = exe_cache
                        .entry(pid)
                        .or_insert_with(|| exe_of(pid))
                        .clone();
                    // Store apps (Calculator, Settings…) are all hosted by
                    // ApplicationFrameHost.exe; the real program lives in a
                    // child "CoreWindow", so use that one's process.
                    if exe.to_lowercase().ends_with("applicationframehost.exe") {
                        let child = unsafe {
                            FindWindowExW(Some(h), None, w!("Windows.UI.Core.CoreWindow"), None)
                        };
                        match child {
                            Ok(c) => {
                                real_pid = pid_of(c);
                                exe = exe_cache
                                    .entry(real_pid)
                                    .or_insert_with(|| exe_of(real_pid))
                                    .clone();
                            }
                            Err(_) => {
                                cur = unsafe { GetWindow(h, GW_HWNDNEXT).ok() };
                                continue;
                            }
                        }
                    }
                    let _ = real_pid;
                    let exe = fold_helper_exe(exe);
                    out.push(OpenWindow {
                        hwnd: to_isize(h),
                        title: title_of(h),
                        exe,
                        minimized: unsafe { IsIconic(h).as_bool() },
                        foreground: to_isize(h) == fg_hwnd,
                    });
                }
            }
            cur = unsafe { GetWindow(h, GW_HWNDNEXT).ok() };
        }
        out
    }

    pub fn activate(hwnd: isize) {
        let h = from_isize(hwnd);
        unsafe {
            if IsIconic(h).as_bool() {
                let _ = ShowWindow(h, SW_RESTORE);
            }
            let _ = SetForegroundWindow(h);
        }
    }

    fn start_menu_is_foreground(cache: &mut HashMap<u32, bool>) -> bool {
        let fg = unsafe { GetForegroundWindow() };
        if fg.0.is_null() {
            return false;
        }
        let pid = pid_of(fg);
        *cache.entry(pid).or_insert_with(|| {
            let exe = exe_of(pid).to_lowercase();
            exe.ends_with("startmenuexperiencehost.exe") || exe.ends_with("searchhost.exe")
        })
    }

    static START_SEEN: Mutex<Option<Instant>> = Mutex::new(None);

    /// Remembers when the Start menu was last in front. Clicking our bar
    /// makes Windows close Start (it closes whenever it loses focus), so by
    /// the time the click arrives it is already gone; this is how we tell
    /// "the user is closing it" from "the user wants to open it".
    pub fn spawn_start_watcher() {
        std::thread::spawn(|| {
            let mut cache: HashMap<u32, bool> = HashMap::new();
            loop {
                std::thread::sleep(Duration::from_millis(30));
                if cache.len() > 400 {
                    cache.clear();
                }
                if start_menu_is_foreground(&mut cache) {
                    *START_SEEN.lock().unwrap() = Some(Instant::now());
                }
            }
        });
    }

    pub fn toggle_start() {
        let mut cache = HashMap::new();
        let open_now = start_menu_is_foreground(&mut cache);
        let just_closed = START_SEEN
            .lock()
            .unwrap()
            .map(|t| t.elapsed() < Duration::from_millis(700))
            .unwrap_or(false);
        // Still in front: the key press closes it. Closed a moment ago (by
        // the click itself): leave it closed. Otherwise open it.
        if open_now || !just_closed {
            use windows::Win32::UI::Input::KeyboardAndMouse::{
                keybd_event, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP,
            };
            const VK_LWIN: u8 = 0x5B;
            unsafe {
                keybd_event(VK_LWIN, 0, KEYBD_EVENT_FLAGS(0), 0);
                keybd_event(VK_LWIN, 0, KEYEVENTF_KEYUP, 0);
            }
        }
    }

    pub fn minimize(hwnd: isize) {
        let _ = unsafe { ShowWindow(from_isize(hwnd), SW_MINIMIZE) };
    }

    pub fn close(hwnd: isize) {
        let _ = unsafe { PostMessageW(Some(from_isize(hwnd)), WM_CLOSE, WPARAM(0), LPARAM(0)) };
    }
}

#[cfg(not(target_os = "windows"))]
mod platform {
    use super::OpenWindow;
    pub fn list() -> Vec<OpenWindow> {
        vec![]
    }
    pub fn spawn_start_watcher() {}
    pub fn toggle_start() {}
    pub fn activate(_hwnd: isize) {}
    pub fn minimize(_hwnd: isize) {}
    pub fn close(_hwnd: isize) {}
}

/// All windows that would have a taskbar button, topmost first.
#[tauri::command]
pub async fn list_windows() -> Vec<OpenWindow> {
    tauri::async_runtime::spawn_blocking(platform::list)
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub async fn activate_window(hwnd: isize) {
    platform::activate(hwnd);
}

#[tauri::command]
pub async fn minimize_window(hwnd: isize) {
    platform::minimize(hwnd);
}

#[tauri::command]
pub async fn close_window(hwnd: isize) {
    platform::close(hwnd);
}

/// Starts the background watcher that notices when the Start menu is open.
pub fn spawn_start_watcher() {
    platform::spawn_start_watcher();
}

/// The Start button: opens the Start menu like pressing the Windows key,
/// and closes it again if it's already open (see `platform::toggle_start`).
#[tauri::command]
pub async fn open_start_menu() {
    platform::toggle_start();
}

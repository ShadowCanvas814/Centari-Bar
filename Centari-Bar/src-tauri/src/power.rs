use std::process::Command;

/// All of these fire a built-in Windows utility and return immediately —
/// none of them need an extra crate. They're intentionally "fire and
/// forget": the dock doesn't wait for or care about the exit code of a
/// command whose whole point is that the machine is about to lock/sleep/
/// restart/shut down anyway.
#[cfg(target_os = "windows")]
fn run(program: &str, args: &[&str]) -> Result<(), String> {
    Command::new(program)
        .args(args)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[cfg(not(target_os = "windows"))]
fn run(_program: &str, _args: &[&str]) -> Result<(), String> {
    Err("Power actions are only implemented for Windows.".into())
}

#[tauri::command]
pub fn lock_pc() -> Result<(), String> {
    run("rundll32.exe", &["user32.dll,LockWorkStation"])
}

#[tauri::command]
pub fn sleep_pc() -> Result<(), String> {
    // 0,1,0 = suspend (not hibernate), force apps closed, disable wake timers.
    run("rundll32.exe", &["powrprof.dll,SetSuspendState", "0,1,0"])
}

/// Destructive — the frontend confirms with the user before calling these.
#[tauri::command]
pub fn restart_pc() -> Result<(), String> {
    run("shutdown.exe", &["/r", "/t", "0"])
}

#[tauri::command]
pub fn shutdown_pc() -> Result<(), String> {
    run("shutdown.exe", &["/s", "/t", "0"])
}

/// Volume control without a native audio crate: PowerShell's WScript.Shell
/// COM object can send the same virtual multimedia keys a keyboard would.
/// This is a real, long-standing Windows trick — SendKeys with char codes
/// 173/174/175 map to the mute/volume-down/volume-up media keys — but it's
/// simulating a keypress, not setting an exact level, so it's a step below
/// the "real" fix.
///
/// TODO(windows-api): for setting an exact volume percentage (e.g. a
/// draggable slider widget) rather than nudging up/down, use the `windows`
/// crate's `IAudioEndpointVolume::SetMasterVolumeLevelScalar`.
#[cfg(target_os = "windows")]
fn send_media_key(char_code: u32) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    let script = format!(
        "(New-Object -ComObject WScript.Shell).SendKeys([char]{})",
        char_code
    );
    Command::new("powershell.exe")
        .args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &script])
        .creation_flags(0x08000000) // CREATE_NO_WINDOW
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[cfg(not(target_os = "windows"))]
fn send_media_key(_char_code: u32) -> Result<(), String> {
    Err("Volume control is only implemented for Windows.".into())
}

#[tauri::command]
pub fn volume_mute() -> Result<(), String> {
    send_media_key(173)
}

#[tauri::command]
pub fn volume_down() -> Result<(), String> {
    send_media_key(174)
}

#[tauri::command]
pub fn volume_up() -> Result<(), String> {
    send_media_key(175)
}

/// Transport controls for Now Playing — same media-key trick as volume
/// (SendKeys char codes 176 = next track, 177 = previous, 179 = play/pause),
/// so they work for any app that reports to Windows' media session.
#[tauri::command]
pub async fn media_next() -> Result<(), String> {
    send_media_key(176)
}

#[tauri::command]
pub async fn media_prev() -> Result<(), String> {
    send_media_key(177)
}

#[tauri::command]
pub async fn media_play_pause() -> Result<(), String> {
    send_media_key(179)
}

/// Presses Win + <key>. With the real taskbar hidden there is nothing to
/// click to open the right-hand "quick settings" flyout (Wi-Fi, volume,
/// brightness...), so the dock asks Windows for it with the same shortcut a
/// keyboard would (Win+A).
#[cfg(target_os = "windows")]
fn send_win_combo(key: u8) {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        keybd_event, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP,
    };
    const VK_LWIN: u8 = 0x5B;
    unsafe {
        keybd_event(VK_LWIN, 0, KEYBD_EVENT_FLAGS(0), 0);
        keybd_event(key, 0, KEYBD_EVENT_FLAGS(0), 0);
        keybd_event(key, 0, KEYEVENTF_KEYUP, 0);
        keybd_event(VK_LWIN, 0, KEYEVENTF_KEYUP, 0);
    }
}

#[cfg(not(target_os = "windows"))]
fn send_win_combo(_key: u8) {}

/// Opens (or closes, it is a toggle) Windows' quick-settings flyout: Wi-Fi,
/// Bluetooth, volume slider, brightness, battery saver... On Windows 10 the
/// same shortcut opens the Action Center instead.
#[tauri::command]
pub fn open_quick_settings() {
    send_win_combo(0x41); // 'A'
}

/// Show-desktop toggle, same as clicking the little sliver at the far right
/// of the real taskbar (which this dock hides) — Win+D minimizes everything,
/// pressing it again restores.
#[tauri::command]
pub fn show_desktop() {
    send_win_combo(0x44); // 'D'
}

/// Opens Windows 11's notification center / Focus assist flyout.
#[tauri::command]
pub fn open_notifications() {
    send_win_combo(0x4E); // 'N'
}

/// Cycles the keyboard's input language, the same shortcut the real
/// language indicator on the taskbar responds to. There's no plain Win32
/// call to read or set this reliably across every app's own input context,
/// so this is a nudge, not a picker — same spirit as the volume keys above.
///
/// TODO(windows-api): a real "ENG / FRA / …" readout for the widget's label
/// would need `GetKeyboardLayout` on the foreground thread's input context
/// (`Win32_UI_Input_KeyboardAndMouse`, already a dependency) plus a LANGID →
/// short-name table; left as a stub since it's more surface area than a
/// blind pass can verify without a Windows machine to test the mapping on.
#[tauri::command]
pub fn switch_language() {
    send_win_combo(0x20); // VK_SPACE
}

/// Launches the on-screen keyboard.
#[tauri::command]
pub fn open_osk() -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        Command::new("cmd")
            .args(["/C", "start", "", "osk.exe"])
            .creation_flags(0x08000000) // CREATE_NO_WINDOW
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("On-screen keyboard is only implemented for Windows.".into())
    }
}

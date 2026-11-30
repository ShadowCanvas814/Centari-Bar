use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::Duration;
use tauri::Manager;

const MAX_HISTORY: usize = 30;
const POLL_INTERVAL: Duration = Duration::from_millis(800);

/// Windows' own clipboard history (Win+V) isn't readable by third-party
/// apps — there's no public API for "give me the last 20 things copied".
/// So this widget keeps its own: a background thread polls the clipboard
/// contents and records changes, same approach every clipboard-manager app
/// takes. Text only (no images) to keep this simple and keep the history
/// file small — see config.rs, this is NOT persisted to disk, it's
/// in-memory only and clears on restart, which is the more private default
/// for something that can easily contain passwords and other sensitive text.
pub struct ClipboardState(Mutex<VecDeque<String>>);

impl ClipboardState {
    pub fn new() -> Self {
        Self(Mutex::new(VecDeque::new()))
    }

    /// Runs for the lifetime of the process on its own OS thread — never
    /// touches Tauri's async runtime or the webview, just reads the
    /// clipboard and writes into the shared history behind a Mutex.
    pub fn spawn_watcher(app: tauri::AppHandle) {
        std::thread::spawn(move || {
            let mut last_seen: Option<String> = None;
            loop {
                if let Ok(mut clipboard) = arboard::Clipboard::new() {
                    if let Ok(text) = clipboard.get_text() {
                        let trimmed = text.trim();
                        let changed = last_seen.as_deref() != Some(trimmed);
                        if !trimmed.is_empty() && changed {
                            last_seen = Some(trimmed.to_string());
                            if let Some(state) = app.try_state::<ClipboardState>() {
                                let mut history = state.0.lock().unwrap();
                                // If it's already in the history, move it to
                                // the front instead of duplicating it.
                                history.retain(|item| item != trimmed);
                                history.push_front(trimmed.to_string());
                                history.truncate(MAX_HISTORY);
                            }
                        }
                    }
                }
                std::thread::sleep(POLL_INTERVAL);
            }
        });
    }
}

#[tauri::command]
pub fn get_clipboard_history(state: tauri::State<ClipboardState>) -> Vec<String> {
    state.0.lock().unwrap().iter().cloned().collect()
}

#[tauri::command]
pub fn copy_to_clipboard(text: String) -> Result<(), String> {
    let mut clipboard = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    clipboard.set_text(text).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn clear_clipboard_history(state: tauri::State<ClipboardState>) {
    state.0.lock().unwrap().clear();
}

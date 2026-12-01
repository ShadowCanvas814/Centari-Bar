use serde::Serialize;

#[derive(Serialize, Clone, Default)]
pub struct NowPlaying {
    pub title: String,
    pub artist: String,
    pub is_playing: bool,
    /// `data:image/...;base64,...` album cover. Only present on the poll
    /// where a new track's art was just fetched (see `art_changed`), so the
    /// image isn't re-sent over IPC every 2 seconds.
    pub art: Option<String>,
    pub art_changed: bool,
}

/// Tiny base64 encoder so album art can be handed to the UI as a data URL
/// without pulling in another crate.
fn base64(bytes: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = ((b[0] as u32) << 16) | ((b[1] as u32) << 8) | b[2] as u32;
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    out
}

/// This is the trickiest widget in the app to get right blind (no Windows
/// machine to test against), because it's COM/WinRT interop rather than a
/// plain Win32 call. If it doesn't work as-is, the likely culprit is the
/// apartment-threading note on `join()` below — see the README.
#[cfg(target_os = "windows")]
mod platform {
    use super::{base64, NowPlaying};
    use std::sync::Mutex;
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSessionManager as SessionManager,
        GlobalSystemMediaTransportControlsSessionMediaProperties as MediaProperties,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as PlaybackStatus,
    };
    use windows::Storage::Streams::DataReader;
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

    use std::sync::atomic::{AtomicBool, Ordering};

    /// "title|artist" of the track whose cover was last delivered to the UI.
    static SENT_KEY: Mutex<String> = Mutex::new(String::new());
    /// A cover fetched in the background, waiting for the next poll to hand
    /// it over: (track key, data URL).
    static PENDING: Mutex<Option<(String, String)>> = Mutex::new(None);
    /// (track key, attempts) so a player that never publishes a thumbnail
    /// isn't retried forever.
    static TRIES: Mutex<(String, u32)> = Mutex::new((String::new(), 0));
    static ART_BUSY: AtomicBool = AtomicBool::new(false);

    /// Reads the session's thumbnail stream into a `data:` URL.
    fn read_thumbnail(props: &MediaProperties) -> Option<String> {
        let thumb = props.Thumbnail().ok()?;
        let stream = thumb.OpenReadAsync().ok()?.join().ok()?;
        let size = stream.Size().ok()?;
        if size == 0 || size > 6_000_000 {
            return None;
        }
        let reader = DataReader::CreateDataReader(&stream).ok()?;
        reader.LoadAsync(size as u32).ok()?.join().ok()?;
        let mut buf = vec![0u8; size as usize];
        reader.ReadBytes(&mut buf).ok()?;
        let mime = stream.ContentType().map(|s| s.to_string()).unwrap_or_default();
        let mime = if mime.starts_with("image/") { mime } else { "image/jpeg".to_string() };
        Some(format!("data:{};base64,{}", mime, base64(&buf)))
    }

    fn fetch_art_blocking() -> Option<String> {
        let manager = SessionManager::RequestAsync().ok()?.join().ok()?;
        let session = manager.GetCurrentSession().ok()?;
        let props = session.TryGetMediaPropertiesAsync().ok()?.join().ok()?;
        read_thumbnail(&props)
    }

    /// Cover art is fetched on its OWN thread, never inline with the
    /// title/artist poll. Reading a thumbnail stream is several chained
    /// blocking WinRT calls; doing them inline is what froze the whole
    /// window ("Not responding") whenever music was playing. If this thread
    /// ever stalls, only the cover is affected — everything else keeps going.
    fn spawn_art_fetch(key: String) {
        if ART_BUSY.swap(true, Ordering::SeqCst) {
            return;
        }
        std::thread::spawn(move || {
            unsafe {
                let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            }
            if let Some(art) = fetch_art_blocking() {
                *PENDING.lock().unwrap() = Some((key, art));
            }
            ART_BUSY.store(false, Ordering::SeqCst);
        });
    }

    fn try_get() -> windows::core::Result<NowPlaying> {
        // RequestAsync()/TryGetMediaPropertiesAsync() return a WinRT
        // IAsyncOperation; .join() blocks this thread until it resolves,
        // which is the standard way to consume one synchronously rather
        // than needing an async runtime wired through Tauri's command
        // system just for this one call. (Named `.get()` before the
        // `windows` 0.62 / windows-future 0.3 rename — same blocking wait.)
        let manager = SessionManager::RequestAsync()?.join()?;
        let session = manager.GetCurrentSession()?;
        let props = session.TryGetMediaPropertiesAsync()?.join()?;

        let title = props.Title()?.to_string();
        let artist = props.Artist()?.to_string();

        // Playback status is "nice to have" — if it fails for some reason,
        // fall back to "not playing" rather than losing the title/artist.
        let is_playing = session
            .GetPlaybackInfo()
            .and_then(|info| info.PlaybackStatus())
            .map(|status| status == PlaybackStatus::Playing)
            .unwrap_or(false);

        // Hand over a finished cover for this track, or (if none is ready
        // yet) kick off a background fetch — at most a few attempts per
        // track, since right after a track change the player often hasn't
        // published its thumbnail yet.
        let key = format!("{title}|{artist}");
        let mut art = None;
        if *SENT_KEY.lock().unwrap() != key {
            let ready = {
                let mut pending = PENDING.lock().unwrap();
                if pending.as_ref().map(|(k, _)| *k == key).unwrap_or(false) {
                    pending.take().map(|(_, a)| a)
                } else {
                    *pending = None; // stale cover from a previous track
                    None
                }
            };
            if let Some(a) = ready {
                art = Some(a);
                *SENT_KEY.lock().unwrap() = key.clone();
            } else {
                let mut tries = TRIES.lock().unwrap();
                if tries.0 != key {
                    *tries = (key.clone(), 0);
                }
                if tries.1 < 5 {
                    tries.1 += 1;
                    spawn_art_fetch(key.clone());
                }
            }
        }
        let art_changed = art.is_some();

        Ok(NowPlaying { title, artist, is_playing, art, art_changed })
    }

    pub fn get() -> Option<NowPlaying> {
        // WinRT calls need the calling thread to be COM-initialized, and
        // Tauri's command-dispatch threads aren't guaranteed to already be.
        // Calling this redundantly on an already-initialized thread just
        // returns S_FALSE, which is harmless — so it's simplest to always
        // call it here rather than track per-thread state.
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }

        match try_get() {
            // An empty title means "no session" even when every call
            // technically succeeded (some apps register a session with
            // blank metadata between tracks).
            Ok(np) if !np.title.is_empty() => Some(np),
            _ => {
                // Nothing playing: forget the last cover so the next
                // track's art gets sent even if it's the same song again.
                SENT_KEY.lock().unwrap().clear();
                None
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod platform {
    use super::NowPlaying;
    pub fn get() -> Option<NowPlaying> {
        None
    }
}

static BUSY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Runs on its own thread with a timeout instead of on Tauri's main/UI
/// thread. Blocking WinRT waits on the UI thread can deadlock the window
/// (the "Not responding" you'd see while music played). If a previous call
/// is still running, this one returns an error and the UI just keeps its
/// last state until the next poll.
#[tauri::command]
pub async fn get_now_playing() -> Result<Option<NowPlaying>, String> {
    use std::sync::atomic::Ordering;
    if BUSY.swap(true, Ordering::SeqCst) {
        return Err("busy".into());
    }
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let result = platform::get();
        BUSY.store(false, Ordering::SeqCst);
        let _ = tx.send(result);
    });
    tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(std::time::Duration::from_secs(6)))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|_| "timed out".to_string())
}

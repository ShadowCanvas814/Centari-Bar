use serde::Serialize;

#[derive(Serialize, Clone, Default)]
pub struct NowPlaying {
    pub title: String,
    pub artist: String,
    pub is_playing: bool,
}

/// This is the trickiest widget in the app to get right blind (no Windows
/// machine to test against), because it's COM/WinRT interop rather than a
/// plain Win32 call. If it doesn't work as-is, the likely culprit is the
/// apartment-threading note on `join()` below — see the README.
#[cfg(target_os = "windows")]
mod platform {
    use super::NowPlaying;
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSessionManager as SessionManager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as PlaybackStatus,
    };
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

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

        Ok(NowPlaying { title, artist, is_playing })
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
            _ => None,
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

#[tauri::command]
pub fn get_now_playing() -> Option<NowPlaying> {
    platform::get()
}

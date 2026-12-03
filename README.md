# Centari Bar

**A free, lightweight widget dock for Windows.** Pinned apps and live widgets in a glass bar that either replaces your taskbar or floats over your apps.

Built with Rust and [Tauri](https://tauri.app). It uses Windows' built-in WebView2 instead of bundling a browser, so it stays small and quiet. There are no accounts, no telemetry and no paid APIs.

> **More widgets are coming soon!** Centari Bar is under active development, and new widgets and features are added regularly. Star or watch the repo to follow along.

<!-- Add a screenshot or GIF here:
![Centari Bar](docs/screenshot.png)
-->

## Features

### A taskbar that works like a taskbar

- **Two modes**
  - **Replace**: the bar sits in the strip the real taskbar used and hides it.
  - **Floating**: apps use the whole screen and the pill floats over them.
- **Real app tiles.** Every pinned app is its own tile with its real icon.
  - Click to open, bring forward, minimize, or cycle through its windows.
  - Open apps that aren't pinned appear temporarily.
  - A line under a tile means the app is open.
  - Drag tiles to reorder, or drag one off the bar to unpin.
- **Hover window list.** Hover an open app to see its windows by title, jump to one, or close it.
- **Right-click menus.** Tiles have Pin/Unpin, Open new window and Close window. The bar has Task Manager, Settings, Lock the bar and Close Centari Bar.
- **Start button** that opens and closes the Start menu.
- **System tray** mirroring Windows 11's own tray icons, with the rest behind a ^ button.
- **Quick settings button** that opens the real Wi-Fi, Bluetooth and volume flyout.

### Widgets

| Widget | What it does |
| --- | --- |
| Clock | Time, date and current weather |
| World clock | A second timezone, auto or forced, with a city search |
| CPU and RAM | Live usage meters |
| Disk | Used and total space across local drives |
| Network | Combined upload and download speed |
| Battery | Percentage and charging state (hides on desktops) |
| CPU temperature | Where Windows exposes a sensor |
| Uptime | Time since boot |
| Weather | Auto-located or a city of your choice, no API key |
| Now playing | Title, artist, album cover and media controls |
| Web search | Type, press Enter, and it opens your browser |
| Screenshot | Opens Snip & Sketch |
| To-do list | Saved locally |
| Notes | Scratchpad, saved locally |
| Agenda | Local events with the next one shown on the bar |
| Clipboard history | Last 30 text items, kept in memory only |
| Pomodoro | Focus timer |
| Power row | Lock, sleep, restart, shut down |
| Volume | Mute, down, up |

Open the gear to get the **widget gallery**. Drag widgets onto the bar, reorder them, and drag them off to remove them. The gallery also has the **Apps** and **Settings** pages.

### Looks

- Five styles: **Glass**, **iOS Glass**, **Midnight**, **Black** and **White**
- **Pill** or **full width**, and a top or bottom edge
- **Lock the bar** so tiles can't be moved by accident

## Coming soon

More widgets are on the way. Planned ideas include:

- More widgets and styles
- Sharper app icons
- Real calendar sync for the agenda
- Widgets for services like GitHub and AI usage

Have an idea? [Open an issue](../../issues) and let me know.

## Privacy

- Settings, to-dos, notes, agenda and pinned apps are stored in a local JSON file.
- The only network calls are the free, keyless ones the weather widget makes (IP geolocation and Open-Meteo).
- Clipboard history is never written to disk and clears when the app closes.
- No telemetry, no accounts, no paid services.

## Requirements

- Windows 10 or 11 (the system tray widget needs Windows 11 22H2 or later)
- The [WebView2 runtime](https://developer.microsoft.com/microsoft-edge/webview2/), already included with Windows 11

## Build from source

You need [Rust](https://rustup.rs). There's no Node.js or npm, since the UI is plain HTML, CSS and JS.

```powershell
winget install Rustlang.Rustup
rustup default stable
cargo install tauri-cli --version "^2"

cargo tauri dev      # run in dev mode
cargo tauri build    # build the installers
```

Debug builds are large, so keep about 10 GB free. Don't build inside a OneDrive folder.

`cargo tauri build` produces both installers in `src-tauri/target/release/bundle/`:

- `msi/Centari Bar_0.1.0_x64_en-US.msi`
- `nsis/Centari Bar_0.1.0_x64-setup.exe`

The installers are unsigned, so Windows SmartScreen may show an "unknown publisher" warning on first run.

## If the real taskbar doesn't come back

Always quit with **Close Centari Bar** (right-click the bar) or the tray icon's **Quit**, which restores your taskbar. If the app is ever killed outright, open Task Manager and restart **Windows Explorer**, or run `explorer.exe` from Win+R.

## Project layout

```
centari-bar/
├─ ui/                  frontend: plain HTML/CSS/JS, no build step
└─ src-tauri/           Rust backend
   └─ src/
      ├─ main.rs        window, dock sizing, tray icon
      ├─ taskbar.rs     hide/restore the real taskbar, floating work area
      ├─ openwin.rs     open windows, focus/minimize/close, Start menu
      ├─ apps.rs        pinned apps, file picker, Start Menu app scan
      ├─ tray.rs        system tray icons
      ├─ system.rs      CPU/RAM/disk/network/battery/temp, one poll
      ├─ media.rs       now playing via Windows' media-session API
      ├─ clipboard.rs   local clipboard-history watcher
      ├─ power.rs       lock/sleep/restart/shutdown, volume keys
      └─ config.rs      load/save settings and layout as JSON
```

## Contributing

Issues and pull requests are welcome, especially widget ideas.

## Credits

Inspired by [Seelen UI](https://github.com/eythaann/Seelen-UI) and lumabar. Centari Bar is an independent implementation and doesn't copy code from either.

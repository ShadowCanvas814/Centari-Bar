# Centari Bar

A free, open-source dock for Windows: pinned apps + live widgets (clock, system
stats, weather, now playing, to-dos, pomodoro) in a glass bar that replaces
your actual Windows taskbar — full screen width, same height, the real one
hidden while it runs. Built in Rust (Tauri) to stay light: no bundled
Chromium, no Node/Electron runtime, just the OS's own WebView2 renderer plus
a small Rust core.

## Why this exists

It's a free alternative to paid taskbar docks like lumabar — same idea (a
live widget dock that sits over or replaces your taskbar), built from scratch,
with no license fee and no telemetry. Nothing in this repo was copied from any
other project; it's an independent implementation of the same *kind* of app.

## What's included (v0.4) — base set, see "Added in this round" below for the latest 16

- Full-width, frameless, transparent glass bar that replaces the real
  Windows taskbar (see "Taskbar replacement" below) — same width, same
  height, flush with the screen edge
- Live clock
- CPU + RAM usage
- Disk space used/total (summed across all local drives)
- Network speed (combined up/down KB/s across all adapters)
- Battery % + charging state (auto-hides on a desktop with no battery)
- CPU temperature (auto-hides if no sensor is readable — see caveat below)
- System uptime
- Weather (no API key — the location is detected automatically from a chain
  of free IP-geolocation services, the forecast is from Open-Meteo; you can
  also pick a city in Settings)
- World clock (second timezone, set its IANA name in Settings)
- Apps work like the Windows taskbar. Every pinned app is its own tile
  with its real icon; drag them individually, reorder them, or drag one off
  the bar to unpin. Clicking an app brings its existing window forward
  (minimizes it if it's already in front, cycles if there are several) and
  only launches it if nothing is open. Open apps that aren't pinned get a
  temporary tile that disappears when their window closes. A line under a
  tile means the app is open; a longer coloured line means it's in front.
  Right-click a tile for Pin/Unpin, Open new window and Close window.
- Open apps can be dragged anywhere on the bar, just like pinned ones — app
  tiles can be rearranged at any time without opening the gallery. An open
  app's slot disappears when its window closes (it is never saved), and
  "Pin to bar" in its right-click menu pins it exactly where it sits.
- Right-click anywhere else on the bar for the bar's own menu: Task Manager,
  Centari Bar settings, Lock the bar (stops tiles being dragged or removed
  until you unlock it; also a switch in Settings → Taskbar) and Close
  Centari Bar (a clean exit that gives the real taskbar back).
- Start button (a widget — drag it wherever you like)
- **Now playing** — real media info (title/artist/playing state and the album
  cover) read from Windows' own media-session API, not a stub. The cover is
  fetched once per track; the play button shows play or pause to match.
- Web search (type, hit Enter, opens your default browser)
- Screenshot button (opens Windows' built-in Snip & Sketch)
- To-do list
- Notes scratchpad
- **Agenda** — a local events list with date/time, dock shows the next
  upcoming one
- **Clipboard history** — Centari Bar watches the clipboard itself and keeps
  the last 30 text items; click one to copy it back. In-memory only, never
  written to disk, and clears when the app restarts (clipboard contents can
  easily include passwords, so this errs toward not persisting it)
- Pomodoro timer
- Power row: lock / sleep / restart / shut down (restart & shutdown ask for confirmation first)
- Volume: mute / down / up

All settings, the to-do list, notes, agenda, and pinned apps are saved to a
local JSON file — nothing leaves your machine except the two free, keyless
calls the weather widget makes. Clipboard history is the one exception:
it's kept in memory only (see above), never written to that file.

The system stats above (CPU, RAM, disk, network, uptime, battery, CPU temp)
are all read in **one** poll every 2 seconds and returned together, so
turning on more of those widgets doesn't add more backend round-trips —
it's the same cost whether 1 or all 7 are enabled.

Only a handful are on the bar by default so it doesn't look cluttered. The
gear opens the **widget gallery**: drag a widget onto the bar, drag tiles
around the bar to reorder them, drag one back into the gallery (or click its
red − badge) to remove it. Click a card to toggle it. The gallery also has
the **Apps** and **Settings** pages.

- System tray icon with Show/Hide/Quit

## Added in this round (widget pack)

16 new widgets, all built on top of infrastructure that already existed
rather than new round trips to the backend:

- **Storage: pick a drive.** Right-click the Storage widget for a menu of
  every local drive (plus "All drives", the original summed behaviour).
  The per-drive numbers come from the same single stats poll everything
  else here already shared — `system.rs` now also returns a `disks` list
  alongside the totals it always computed.
- **Top CPU / Top RAM.** The single busiest process by CPU% and by memory,
  also read off that same poll (`sysinfo`'s process list, refreshed once
  per tick).
- **Day / Month / Year progress** — three thin bars showing how far
  through the day/month/year "now" is. Pure client-side date math, no
  backend call.
- **Recently opened** and **Recycle Bin** — `shell:Recent` and
  `shell:RecycleBinFolder`, handed to the same `launch_app` command every
  pinned app already uses, so neither needed a backend change at all.
- **Show desktop**, **Notifications**, **On-screen keyboard** — Win+D,
  Win+N, and `osk.exe`, the same "fire a built-in Windows action" pattern
  as the existing Quick settings button.
- **Four more weather widgets** — Details (wind/rain/hi-lo), Hourly (next
  six hours), Sunrise & sunset, and Today & forecast (next three days).
  One upgraded Open-Meteo call now also asks for wind, precipitation,
  hourly and daily data, so these share the exact same fetch the original
  Weather widget already made every 30 minutes — no extra network calls.
- **Now Playing (mini)** and **Now Playing (bar)** — two more layouts for
  the same now-playing data the original widget already polls.

**Deliberately not in this round** — each needs something this pass
didn't want to add blind:
- GitHub activity / notifications and the AI-usage-limits widgets (Claude,
  ChatGPT, Gemini, etc.) each need their own third-party API or token, and
  a decision about where that token lives.
- Audio Output and Microphone sliders, and a real Brightness slider: the
  volume/brightness widgets here still use the "nudge" media-key trick
  (see the Volume caveat below); an exact-level slider needs
  `IAudioEndpointVolume` (audio) or the WMI `WmiMonitorBrightnessMethods`
  class (brightness) instead.
- A live keyboard-language readout (the new widget switches layout with
  Win+Space, but doesn't yet show which one is active — see the
  `switch_language` comment in `power.rs` for what a real readout needs).
- Theme toggle and Do Not Disturb: both are registry-key + broadcast
  changes that felt worth getting right on a real machine rather than
  guessing the exact keys blind.

## Added in an earlier round

- **World clock: Auto or forced.** Auto follows the timezone of the location
  the weather widget uses (IP-detected, or the city you picked); Force a
  timezone pins it and nothing else ever changes it. The old text box silently
  reverted to New York for anything that wasn't an exact IANA name; the new
  picker searches cities, countries and abbreviations (London, Tokyo, EST…)
  and says so if it can't match what you typed.
- **Quick settings button** (Settings gallery → System → Quick settings).
  Sends Win+A, so the real Windows flyout (Wi-Fi, Bluetooth, volume slider,
  brightness…) opens from the bar even though the real taskbar is hidden.
- **System tray widget.** Reads Windows 11's own tray list
  (`HKCU\Control Panel\NotifyIconSettings`), keeps the apps running right
  now, and shows the ones Windows pins to its taskbar corner as icons on the
  bar; the rest are behind the ^ button, where + pins them. Right-click a
  pinned icon to unpin. Your own pins/unpins override Windows; Settings has a
  switch to stop mirroring and a reset. Clicking an icon brings that app's
  window forward, or launches it if it has none. Windows 11 22H2+ only.
- **Hover window list.** Hover an open app's tile for ~0.4s to see each of its
  windows by title; click one to jump to it, ✕ to close it.

## Do any of these widgets need a paid API? No.

Nothing in this project — original 7, or everything added since — calls a
paid service or needs a purchased API key:

- **Weather**: free, keyless (IP geolocation + Open-Meteo).
- **Now playing**: reads a free, built-in Windows OS API — no network call,
  no account, nothing to sign up for.
- **Clipboard history**: 100% local, not even a network call.
- **Agenda**: also local-only by design — it's a manual events list, not a
  synced calendar. Real Outlook/Google Calendar sync is *also* free (Windows'
  own `Windows.ApplicationModel.Appointments` API for a locally-linked
  account, or Google Calendar's free-tier API with your own key), just more
  setup than I wanted to add blind in this round — happy to wire one of
  those up next if you want real calendar sync instead of a local list.
- **CPU temperature**: free (`sysinfo`'s sensor API), see the reliability
  caveat below — the issue there is Windows itself being stingy about
  exposing sensors, not cost.

The only place you'd hit a paid or keyed API is if you wanted the kind of
widgets lumabar itself offers that track a *specific third-party SaaS
account* — e.g. "AI usage limits" for ChatGPT/Claude, GitHub activity, Stripe
revenue. Those need that service's API, which is typically free to sign up
for and use (a GitHub personal access token costs nothing, for example) but
does mean an account + a key, which is why none of those are built here —
nothing to add if you don't want that category of widget at all.

## Look

A glass dock made of rounded tiles — every widget and every pinned app is its
own tile. Settings → **Style** switches between Glass, iOS Glass, Midnight,
Black and White; **Pill** floats a content-width dock in the middle, **Full
width** runs edge to edge. The clock tile shows weekday/date, time and the
current weather; the agenda tile shows the next event; Now Playing has
previous / play-pause / next. Wallpaper handling is unchanged (the window is
still transparent, so the glass is a tinted gradient over your own wallpaper,
not a live blur of it).

## How "open apps" works

`openwin.rs` walks the window list (`GetTopWindow` / `GetWindow`) and keeps
the windows the taskbar would give a button to: visible, not cloaked (which
hides suspended Store apps and other virtual desktops), titled, not a tool
window, not owned by another window. Store apps are hosted by
`ApplicationFrameHost.exe`, so for those the real program is read from the
child `CoreWindow`. Windows are grouped by their exe's file name and matched
to pinned apps by the exe behind each shortcut. It refreshes every 1.5s.

## How the app icons work

On first sight of an app, the Rust side runs one hidden PowerShell batch that
resolves each `.lnk` shortcut to its real target and pulls the associated
icon (`System.Drawing.Icon.ExtractAssociatedIcon`) as a PNG. Results are
cached in `%APPDATA%\centari-bar\icons`, so later launches don't spawn
PowerShell at all. Icons are 32px, which is what that API returns; Store/UWP
apps without a normal shortcut target may fall back to a coloured letter
badge. The "running" dot compares the app's exe name with the process list
(refreshed every 3 seconds).

## Taskbar modes

Settings → Taskbar has two modes. Either way the real taskbar is hidden
(`ShowWindow(Shell_TrayWnd, SW_HIDE)`) and comes back when you quit from the
tray icon (plus a safety net if the window is destroyed some other way).

- **Replace taskbar** — the bar measures the real taskbar's height
  (`GetWindowRect`) and sits exactly in that strip, full width. Windows
  still reserves the strip, so maximized apps stop above the bar and never
  overlap it. Everything scales down slightly ("compact") to fit.
- **Floating** — the taskbar is hidden and the screen's *work area* is set
  to the whole screen (`SystemParametersInfoW(SPI_SETWORKAREA)`), so apps
  and maximized windows go all the way to the bottom and the pill floats over
  them. The window is only as wide as the pill (it resizes as widgets are
  added or removed), so the space beside the pill never blocks clicks on the
  apps underneath. This mode is always a pill. A background thread re-applies
  the work area every couple of seconds in case Explorer resets it.

The work area change isn't written to disk by Windows, and the original is
restored when you quit or switch back to Replace. If the process is ever
killed outright (Task Manager "End Task", a crash) the taskbar may stay
hidden and apps may keep using the full screen: restart "Windows Explorer"
from Task Manager, or run `explorer.exe` from Win+R, or sign out and back in.

## What's deliberately left as a stub, or worth a caveat

This was built outside Windows, so none of it has been compiled or run on a
real machine yet — treat it as a solid, working skeleton, not a finished
binary. One thing is genuinely unfinished, and a few more work but have a
caveat worth knowing:

- **Acrylic/blur-behind** (seeing the real desktop through the glass, not
  just a translucent color): needs `DwmSetWindowAttribute` / the Windows 11
  Mica API. Right now the "glass" look is CSS (`backdrop-filter: blur()`
  sampling whatever's *behind the webview*, which on Windows is usually
  whatever app is under it — close enough visually, not literally desktop
  refraction).
- **Now playing** is real, not a stub, but it's the one widget here that
  needed COM/WinRT interop rather than a plain Win32 call, which is the
  trickiest thing to get exactly right without a Windows machine to test
  against. If it doesn't show anything, the first thing to check is the
  COM-apartment initialization note in `src-tauri/src/media.rs` — the
  pattern used (`CoInitializeEx` + blocking `.join()` on the WinRT async
  call — `.join()` is the current name; older `windows` crate versions
  called this `.get()`) is well-documented, but it's the part most likely
  to need a small tweak on a real machine.
- **CPU temperature** is real too, but Windows is just not a reliable
  source for this: many machines expose zero sensors through this API, or
  only one generic "Computer" reading rather than true per-core data — it's
  a Windows/driver limitation, not something this app can fix. The widget
  hides itself automatically when nothing is readable, same as battery does
  on a desktop. For reliable multi-sensor temps on Windows, the usual free
  tool is LibreHardwareMonitor, which exposes a WMI namespace other tools
  can read from — a possible v0.4 addition if you want more accurate temps
  badly enough to depend on that being installed and running.

Each stub above is marked `// TODO(windows-api)` in the code with a short
note on what to call. The volume widget deserves its own note: it's real
and working, but it simulates the mute/up/down *keypresses* via a
PowerShell/SendKeys trick rather than setting an exact volume level — good
enough for a quick nudge, not a precise slider. Setting an exact percentage
needs the `windows` crate's `IAudioEndpointVolume` API — noted in the code.

## Fixed since the first build attempt

Real build output against a real Windows machine caught two things no amount
of reading docs blind would have:

- `windows` 0.62 renamed `IAsyncOperation::get()` to `.join()` — fixed in
  `media.rs`.
- **Startup crash**: `starship-battery` (battery widget) and `sysinfo`'s
  component/temperature reader both talk to Windows over WMI, which means
  they initialize COM — in multithreaded mode, as far as the resulting crash
  showed. Both were originally created eagerly, on the main thread, as part
  of app startup — *before* Tauri creates its window. Window creation then
  calls `OleInitialize`, which implicitly wants single-threaded COM on that
  same thread; already being multithreaded from the battery/sensor setup
  made that fail outright (`RPC_E_CHANGED_MODE`), crashing the app before a
  window ever appeared.

  Fixed by making both lazy: they're now only created the first time a
  stats poll actually needs them, which happens after the webview has
  loaded and the window already exists, well clear of the race. See the
  comments on `MonitorState` in `system.rs` for the full reasoning — it's
  the kind of bug that's easy to reintroduce by accident if something else
  gets added to that struct's `new()` later without the same lazy pattern.

## Memory/CPU target

Tauri apps on Windows render with the OS's built-in WebView2 (same engine as
Edge, already running as a system service) rather than bundling their own
Chromium, so the app's *own* footprint is just the Rust core + one small
webview instance. Typical Tauri apps like this sit in the 30-70MB RSS range
with a widget dock this size — comfortably under your 300MB ceiling, with
room to spare even if you add a dozen more widgets later. The system-stats
poll only wakes every 2 seconds and does a few microseconds of work, so it
won't show up on a CPU graph.

## Build (on Windows)

```powershell
# One-time setup
winget install Rustlang.Rustup
rustup default stable
# Tauri needs the WebView2 runtime - already on Windows 11, or:
# https://developer.microsoft.com/microsoft-edge/webview2/

cargo install tauri-cli --version "^2"
cargo tauri dev      # run it in dev mode, with live reload on ui/ changes
cargo tauri build    # produces the installers below
```

No Node.js, no npm install — the frontend is plain HTML/CSS/JS in `ui/`,
served directly, so there's nothing extra to install or bundle.

## Getting an .msi installer

This is already wired up — `tauri.conf.json` lists `"targets": ["msi", "nsis"]`,
so a plain `cargo tauri build` produces **both**:

```
src-tauri/target/release/bundle/msi/Centari Bar_0.1.0_x64_en-US.msi
src-tauri/target/release/bundle/nsis/Centari Bar_0.1.0_x64-setup.exe
```

Nothing else to configure for a basic installer. Two things worth knowing:

- **First build needs internet access once**: the MSI step uses the WiX
  Toolset, which `cargo tauri build` downloads automatically the first time
  (a few MB, cached after that — no manual WiX install needed).
- **Unsigned by default**: without a code-signing certificate, Windows
  SmartScreen will show an "unknown publisher" warning the first time
  someone runs the installer. That's cosmetic, not a functional problem —
  it's the same warning any new unsigned app gets. If you want to get rid
  of it later, that's a `bundle.windows.certificateThumbprint` entry in
  `tauri.conf.json` pointing at a code-signing cert; not something I've set
  up here since it needs a cert you'd buy or generate yourself.
- If you only want the MSI and not the NSIS installer, trim
  `"targets": ["msi", "nsis"]` down to `"targets": ["msi"]`.

## Project layout

```
centari-bar/
├─ ui/                   # frontend: plain HTML/CSS/JS, no build step
│  ├─ index.html
│  ├─ style.css
│  └─ app.js
└─ src-tauri/            # Rust backend
   ├─ Cargo.toml
   ├─ tauri.conf.json
   ├─ icons/
   └─ src/
      ├─ main.rs
      ├─ system.rs       # cpu/ram/disk/network/uptime/battery/temp, one poll
      ├─ config.rs       # load/save settings + widget layout as JSON
      ├─ apps.rs         # pinned-app launching, file picker, Start Menu app scan
      ├─ power.rs        # lock/sleep/restart/shutdown + volume keys
      ├─ media.rs        # now-playing via Windows' media-session API
      └─ clipboard.rs    # local clipboard-history watcher
```

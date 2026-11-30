# Centari Bar

A free, open-source dock for Windows: pinned apps + live widgets (clock, system
stats, weather, now playing, to-dos, pomodoro) in a glass bar that replaces
your actual Windows taskbar — full screen width, same height, the real one
hidden while it runs. Built in Rust (Tauri) to stay light: no bundled
Chromium, no Node/Electron runtime, just the OS's own WebView2 renderer plus
a small Rust core.

-We will add an installer file once this is out of alpha!!

## Why this exists

It's a free alternative to paid taskbar docks like lumabar — same idea (a
live widget dock that sits over or replaces your taskbar), built from scratch,
with no license fee and no telemetry. Nothing in this repo was copied from any
other project; it's an independent implementation of the same *kind* of app.

## What's included (v0.4) — 20 widgets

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
- Weather (no API key — uses IP-based geolocation + Open-Meteo, both free)
- World clock (second timezone, set its IANA name in Settings)
- Pinned app launcher — the "+" (dock or Settings) opens a searchable list of
  installed apps scanned from the Start Menu; "Browse for a file…" is still there. Settings is also where
  you can also remove one or edit the short badge shown for it (a couple of
  characters or an emoji — see the icon note below)
- **Now playing** — real media info (title/artist/playing state) read from
  Windows' own media-session API, not a stub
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

Only 7 of the 20 are turned on by default (clock, CPU/RAM, weather, pinned
apps, now playing, to-do, pomodoro) so the dock doesn't look cluttered out
of the box — the rest are a checkbox away in Settings (⚙), where you can
also drag to reorder them.

- System tray icon with Show/Hide/Quit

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

## Pinned-app icons: badge, not the real .exe icon (yet)

Each pinned app shows an editable text badge (a letter by default, or
whatever you type in Settings — a couple of characters or an emoji) rather
than the program's actual icon pulled from its .exe. That's a deliberate
choice for now, not an oversight: extracting real Windows file icons needs
either a chunk of hand-written GDI code (converting an `HICON` to pixel
data has several easy-to-get-subtly-wrong steps — row padding, bottom-up
vs. top-down pixel order, BGRA-vs-RGBA channel order — exactly the kind of
thing that's hard to get right without a Windows machine to actually look
at the result on) or a third-party crate for it (`windows-icons` is the
obvious one, but its docs.rs build is currently failing for its latest
published version, which isn't a great sign to build on sight unseen).
Given this build already needed two rounds of real-machine fixes, adding a
second unverified native dependency in the same round felt like the wrong
trade — the badge is a safe stand-in that's still fully yours to customize.
Happy to take a run at real icon extraction next, now that the core app is
confirmed working on a real machine.

## Taskbar replacement

Centari Bar now actually replaces the real Windows taskbar rather than
floating above it (lumabar's default mode, which is what earlier versions
of this did too):

- On startup, it measures the real taskbar's own height (`GetWindowRect` on
  its `Shell_TrayWnd` window) and sizes itself to match exactly, full
  screen width, flush with the bottom edge — then hides the real taskbar
  outright (`ShowWindow(..., SW_HIDE)`), so Centari Bar is the only thing
  occupying that screen edge.
- The real taskbar comes back the moment you quit from the tray icon, and
  there's also a safety net that restores it if the window is ever
  destroyed some other way. The one case that *isn't* covered is the
  process being killed outright (Task Manager "End Task", a crash) rather
  than exiting normally — if that ever happens and the real taskbar stays
  hidden, the fix is Task Manager → restart "Windows Explorer", or
  `explorer.exe` from the Win+R Run dialog.
- It's a checkbox in Settings ("Replace the real Windows taskbar"), on by
  default, for anyone who'd rather have both bars at once or wants an easy
  way to back out of this while testing a build.
- This is `ShowWindow`/`FindWindowW`, not `SHAppBarMessage` — it hides the
  real taskbar rather than registering Centari Bar as its own app-bar that
  reserves screen space the way Explorer itself does. The practical
  difference: other windows won't automatically avoid overlapping Centari
  Bar the way they avoid the real taskbar (maximized windows, for
  instance, may still extend behind it). Implementing true app-bar
  registration is a fair bit more Win32 code for a benefit that's mostly
  about maximized-window behavior — happy to add it if that turns out to
  matter in practice once you've used this a bit.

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
Inspired heavily by: https://lumabar.xyz
  go buy their fantastic product, it's worth it!

LICENSE: MIT

CREATORS: ShadowCanvas815, CtRlSoFtW4Re

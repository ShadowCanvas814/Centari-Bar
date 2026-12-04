use serde::Serialize;
use std::sync::Mutex;
use sysinfo::{Components, Disks, Networks, System};

/// Everything the dock's system-ish widgets need, refreshed together on one
/// 2s tick and returned from a single command. Adding another meter to the
/// dock (another disk stat, say) means reading one more field off this
/// struct in JS — it does NOT mean another round trip to the backend, which
/// is the main thing keeping this cheap as more widgets get added.
pub struct MonitorState {
    sys: Mutex<System>,
    disks: Mutex<Disks>,
    networks: Mutex<Networks>,
    /// `None` until the first stats poll — same lazy-init reasoning as
    /// `battery_manager` below: Windows CPU/sensor temperatures are commonly
    /// read via WMI too (there's no plain Win32 call for it), so this is
    /// just as much a COM-on-the-main-thread risk as the battery manager
    /// was, even though it can't fail the way that one can (an empty sensor
    /// list is a normal, valid result here, not an error).
    components: Mutex<Option<Components>>,
    /// `Untried` until the first stats poll. Deliberately NOT created in
    /// `new()` below — see the long comment there for why that caused a
    /// startup crash.
    battery_manager: Mutex<BatterySlot>,
}

enum BatterySlot {
    Untried,
    Unavailable,
    Ready(starship_battery::Manager),
}

impl MonitorState {
    pub fn new() -> Self {
        let mut sys = System::new();
        sys.refresh_cpu_usage();
        sys.refresh_memory();

        Self {
            sys: Mutex::new(sys),
            disks: Mutex::new(Disks::new_with_refreshed_list()),
            networks: Mutex::new(Networks::new_with_refreshed_list()),
            components: Mutex::new(None),
            // `starship_battery::Manager::new()` talks to Windows over WMI,
            // which means it initializes COM — in multithreaded mode (MTA),
            // as far as we can tell from the crash this caused. `new()` here
            // runs on the main thread before Tauri has created its window;
            // window creation itself then calls `OleInitialize`, which
            // implicitly wants single-threaded COM (STA) on that same
            // thread. Already being MTA from the battery manager makes that
            // fail outright (`RPC_E_CHANGED_MODE`), crashing the app before
            // a window ever appears.
            //
            // Creating the manager lazily instead — on the first
            // get_system_stats call, which only happens once the webview
            // has loaded and the window already exists — sidesteps the race
            // entirely: by then the window's own COM setup is long since
            // settled, and WMI's COM usage on a background command thread
            // no longer competes with it for the main thread's apartment.
            battery_manager: Mutex::new(BatterySlot::Untried),
        }
    }
}

/// One local drive's space, for the Storage widget's right-click "which
/// drive" picker. `mount_point` is what the frontend keys the selection on
/// (e.g. "C:\\") since drive letters are the only stable identifier sysinfo
/// gives us on Windows.
#[derive(Serialize, Clone)]
pub struct DiskInfo {
    pub name: String,
    pub mount_point: String,
    pub used_gb: f32,
    pub total_gb: f32,
}

/// One process snapshot, for the Top CPU / Top RAM widgets.
#[derive(Serialize, Clone)]
pub struct ProcInfo {
    pub name: String,
    pub cpu_percent: f32,
    pub mem_mb: u64,
}

#[derive(Serialize, Clone)]
pub struct SystemStats {
    pub cpu_percent: f32,
    pub mem_used_mb: u64,
    pub mem_total_mb: u64,
    /// Summed across every local disk sysinfo can see (not just the system
    /// drive) — simplest useful number for a small HUD tile.
    pub disk_used_gb: f32,
    pub disk_total_gb: f32,
    /// Per-drive breakdown behind the summed numbers above, so the Storage
    /// widget can show one chosen drive instead of the sum of all of them.
    pub disks: Vec<DiskInfo>,
    /// KB/s since the last poll. Assumes this command is called on the
    /// frontend's fixed 2s interval, same as the CPU-usage assumption below.
    pub net_down_kbps: f32,
    pub net_up_kbps: f32,
    pub uptime_secs: u64,
    /// `None` on a desktop with no battery — the frontend hides the widget
    /// entirely in that case rather than showing "0%".
    pub battery_percent: Option<f32>,
    pub battery_charging: Option<bool>,
    /// `None` when no temperature sensor is exposed at all, which is common
    /// on Windows (see the README's caveat on this widget — it's the least
    /// reliable one here, for reasons outside this app's control).
    pub cpu_temp_c: Option<f32>,
    /// The single busiest process by CPU%, for the "Top CPU" widget. `None`
    /// only in the unlikely case the process list comes back empty.
    pub top_cpu: Option<ProcInfo>,
    /// The single heaviest process by resident memory, for "Top RAM".
    pub top_ram: Option<ProcInfo>,
}

#[tauri::command]
pub fn get_system_stats(state: tauri::State<MonitorState>) -> SystemStats {
    // --- CPU / RAM ---
    // A single refresh per call is enough for an accurate CPU% because the
    // frontend already polls this on a steady 2s interval, so the gap
    // *between* calls is the sampling window sysinfo needs.
    let mut sys = state.sys.lock().unwrap();
    sys.refresh_cpu_usage();
    sys.refresh_memory();
    let cpu_percent = sys.global_cpu_usage();
    let mem_used_mb = sys.used_memory() / 1024 / 1024;
    let mem_total_mb = sys.total_memory() / 1024 / 1024;

    // --- Disks ---
    let mut disks = state.disks.lock().unwrap();
    disks.refresh(true);
    let gb = |b: u64| b as f32 / 1024.0 / 1024.0 / 1024.0;
    let (mut total_bytes, mut avail_bytes) = (0u64, 0u64);
    let mut disk_list = Vec::new();
    for disk in disks.list() {
        total_bytes += disk.total_space();
        avail_bytes += disk.available_space();
        let total = gb(disk.total_space());
        let used = total - gb(disk.available_space());
        // Skip zero-size entries (some virtual/optical drives report 0,
        // and they're useless in a drive picker).
        if total <= 0.0 {
            continue;
        }
        disk_list.push(DiskInfo {
            name: disk.name().to_string_lossy().to_string(),
            mount_point: disk.mount_point().to_string_lossy().to_string(),
            used_gb: used,
            total_gb: total,
        });
    }
    let disk_total_gb = gb(total_bytes);
    let disk_used_gb = disk_total_gb - gb(avail_bytes);

    // --- Network ---
    // refresh() reports bytes transferred *since the last refresh*, which
    // is exactly what we want for a KB/s reading given the fixed 2s cadence.
    let mut networks = state.networks.lock().unwrap();
    networks.refresh(true);
    let (mut rx, mut tx) = (0u64, 0u64);
    for (name, data) in networks.iter() {
        if name.to_lowercase().contains("loopback") {
            continue;
        }
        rx += data.received();
        tx += data.transmitted();
    }
    let kbps = |b: u64| (b as f32 / 1024.0) / 2.0; // 2s poll interval
    let net_down_kbps = kbps(rx);
    let net_up_kbps = kbps(tx);

    // --- Uptime --- (static: doesn't need a refresh call at all)
    let uptime_secs = System::uptime();

    // --- Battery ---
    let (battery_percent, battery_charging) = match read_battery(&state.battery_manager) {
        Some((pct, charging)) => (Some(pct), Some(charging)),
        None => (None, None),
    };

    // --- CPU temperature ---
    // Windows often exposes at most one generic "Computer" sensor (or none
    // at all) through this API rather than true per-core CPU data, so this
    // just takes whatever the first readable sensor reports rather than
    // searching for one labeled "CPU" that may not exist.
    let mut components_slot = state.components.lock().unwrap();
    let components = components_slot.get_or_insert_with(Components::new_with_refreshed_list);
    components.refresh(true);
    let cpu_temp_c = components.list().iter().find_map(|c| c.temperature());

    // --- Top CPU / Top RAM ---
    // Reuses the same `sys` handle as the CPU/RAM read above, so this is
    // still the one poll the whole dock shares — no extra round trip for
    // either of these two widgets.
    sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
    let mut top_cpu: Option<ProcInfo> = None;
    let mut top_ram: Option<ProcInfo> = None;
    for proc in sys.processes().values() {
        let name = proc.name().to_string_lossy().to_string();
        let cpu = proc.cpu_usage();
        let mem_mb = proc.memory() / 1024 / 1024;
        if top_cpu.as_ref().map_or(true, |p| cpu > p.cpu_percent) {
            top_cpu = Some(ProcInfo { name: name.clone(), cpu_percent: cpu, mem_mb });
        }
        if top_ram.as_ref().map_or(true, |p| mem_mb > p.mem_mb) {
            top_ram = Some(ProcInfo { name, cpu_percent: cpu, mem_mb });
        }
    }

    SystemStats {
        cpu_percent,
        mem_used_mb,
        mem_total_mb,
        disk_used_gb,
        disk_total_gb,
        disks: disk_list,
        net_down_kbps,
        net_up_kbps,
        uptime_secs,
        battery_percent,
        battery_charging,
        cpu_temp_c,
        top_cpu,
        top_ram,
    }
}

/// Returns `None` if there's no battery manager, no battery hardware, or the
/// OS call fails for any reason — all treated the same way by the caller:
/// the dock just doesn't show a battery widget.
fn read_battery(manager_slot: &Mutex<BatterySlot>) -> Option<(f32, bool)> {
    use starship_battery::{units::ratio::percent, State};

    let mut slot = manager_slot.lock().unwrap();
    if matches!(*slot, BatterySlot::Untried) {
        // First call creates it (see the long comment in `MonitorState::new`
        // for why this can't happen eagerly at startup). Remember a failure
        // as `Unavailable` rather than leaving it `Untried` — otherwise a
        // machine where the battery API genuinely isn't available would
        // retry the same failing WMI call on every single 2s poll forever.
        *slot = match starship_battery::Manager::new() {
            Ok(manager) => BatterySlot::Ready(manager),
            Err(_) => BatterySlot::Unavailable,
        };
    }
    let manager = match &*slot {
        BatterySlot::Ready(manager) => manager,
        _ => return None,
    };

    let mut batteries = manager.batteries().ok()?;
    let battery = batteries.next()?.ok()?;

    let pct = battery.state_of_charge().get::<percent>();
    let charging = matches!(battery.state(), State::Charging | State::Full);
    Some((pct, charging))
}

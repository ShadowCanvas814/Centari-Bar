const { invoke } = window.__TAURI__.core;

// The base (no-panel) window height, in logical pixels. The Rust side sizes
// the window to exactly match the real Windows taskbar's own height before
// hiding it (see src-tauri/src/main.rs's position_dock), which varies by
// DPI scale and Windows' own "taskbar size" setting — so rather than
// hardcode a number, this gets set from the window's actual measured size
// during init(), before any panel is ever opened. 48 is just the fallback
// used until that measurement lands.
let DOCK_HEIGHT = 72;

let config = null;

// ---------------------------------------------------------------------
// Config: loaded once at startup, saved (debounced) whenever it changes.
// ---------------------------------------------------------------------
async function loadConfig() {
  config = await invoke('load_config');
}

let saveTimer = null;
function saveConfigSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => invoke('save_config', { config }), 400);
}

// ---------------------------------------------------------------------
// Clock + world clock
// ---------------------------------------------------------------------
function tickClock() {
  const now = new Date();
  document.getElementById('clock-time').textContent =
    now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  document.getElementById('clock-day').textContent =
    now.toLocaleDateString([], { weekday: 'long' }).toUpperCase();
  document.getElementById('clock-date').textContent =
    now.toLocaleDateString([], { month: 'short', day: 'numeric' });
  document.getElementById('cal-dow').textContent =
    now.toLocaleDateString([], { weekday: 'short' }).toUpperCase().slice(0, 3);
  document.getElementById('cal-day').textContent = now.getDate();

  try {
    const tz = config.world_clock_tz;
    document.getElementById('world-clock-time').textContent = now.toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: tz,
    });
    document.getElementById('world-clock-tz').textContent = tz.split('/').pop().replace('_', ' ');
  } catch (e) {
    // An invalid IANA name typed into settings — fail quietly, keep the
    // last good value on screen rather than throwing on every tick.
  }
}

// ---------------------------------------------------------------------
// System stats: CPU / RAM / disk / network / uptime / battery — all from
// one poll every 2s, so turning on more of these widgets costs nothing
// extra on the backend.
// ---------------------------------------------------------------------
function formatUptime(totalSeconds) {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  if (h === 0) return `${m}m`;
  return `${h}h ${m}m`;
}

async function tickSystem() {
  try {
    const s = await invoke('get_system_stats');

    const ramPercent = Math.round((s.mem_used_mb / s.mem_total_mb) * 100);
    setRing('cpu-fill', s.cpu_percent);
    document.getElementById('cpu-value').textContent = Math.round(s.cpu_percent);
    setRing('ram-fill', ramPercent);
    document.getElementById('ram-value').textContent = ramPercent;

    document.getElementById('disk-value').textContent =
      `${s.disk_used_gb.toFixed(0)} / ${s.disk_total_gb.toFixed(0)} GB`;

    document.getElementById('net-down').textContent = formatKbps(s.net_down_kbps);
    document.getElementById('net-up').textContent = formatKbps(s.net_up_kbps);

    document.getElementById('uptime-value').textContent = formatUptime(s.uptime_secs);

    const hasBattery = s.battery_percent !== null && s.battery_percent !== undefined;
    document.body.classList.toggle('no-battery', !hasBattery);
    if (hasBattery) {
      document.getElementById('battery-value').textContent = Math.round(s.battery_percent);
      document.getElementById('battery-fill').style.height =
        `${Math.max(0, Math.min(100, s.battery_percent))}%`;
      document.getElementById('battery-icon').textContent = s.battery_charging ? '⚡' : '';
      document.getElementById('w-battery').classList.toggle('charging', !!s.battery_charging);
    }

    const hasCpuTemp = s.cpu_temp_c !== null && s.cpu_temp_c !== undefined;
    document.body.classList.toggle('no-cpu-temp', !hasCpuTemp);
    if (hasCpuTemp) {
      document.getElementById('cpu-temp-value').textContent = `${Math.round(s.cpu_temp_c)}°C`;
    }
  } catch (e) {
    // Fail quietly — the rest of the dock keeps working even if one poll
    // errors out (e.g. a transient disk-enumeration hiccup).
  }
}

// Ring gauges use pathLength=100, so a dash of N out of 100 is N percent.
function setRing(id, percent) {
  const p = Math.max(0, Math.min(100, percent || 0));
  document.getElementById(id).style.strokeDasharray = `${p} 100`;
}

function formatKbps(kbps) {
  if (kbps > 1024) return `${(kbps / 1024).toFixed(1)} MB/s`;
  return `${Math.round(kbps)} KB/s`;
}

// ---------------------------------------------------------------------
// Weather — no API key anywhere: free IP geolocation + free Open-Meteo.
// Cached in localStorage for 30 minutes so we don't hammer either service.
// ---------------------------------------------------------------------
const WEATHER_CODES = {
  0: '☀', 1: '🌤', 2: '⛅', 3: '☁',
  45: '🌫', 48: '🌫',
  51: '🌦', 53: '🌦', 55: '🌦',
  61: '🌧', 63: '🌧', 65: '🌧',
  71: '🌨', 73: '🌨', 75: '🌨',
  80: '🌦', 81: '🌧', 82: '🌧',
  95: '⛈', 96: '⛈', 99: '⛈',
};

async function refreshWeather() {
  const CACHE_KEY = 'centari_weather_cache';
  const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
  if (cached && Date.now() - cached.at < 30 * 60 * 1000) {
    applyWeather(cached.temp, cached.code, cached.place);
    return;
  }
  try {
    const geo = await fetch('https://ipapi.co/json/').then((r) => r.json());
    const { latitude, longitude, city } = geo;
    const wx = await fetch(
      `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current=temperature_2m,weather_code`
    ).then((r) => r.json());
    const temp = Math.round(wx.current.temperature_2m);
    const code = wx.current.weather_code;
    localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), temp, code, place: city }));
    applyWeather(temp, code, city);
  } catch (e) {
    document.getElementById('weather-place').textContent = 'offline';
  }
}

function applyWeather(temp, code, place) {
  document.getElementById('weather-icon').textContent = WEATHER_CODES[code] || '✦';
  document.getElementById('weather-temp').textContent = `${temp}°`;
  document.getElementById('weather-place').textContent = place || '';
  // Same reading, tucked under the time in the clock tile.
  document.getElementById('clock-sub').textContent = `${WEATHER_CODES[code] || '✦'} ${temp}°`;
}

// ---------------------------------------------------------------------
// Pinned apps — the dock row is click-to-launch only; adding, removing,
// and customizing each one's badge (since real .exe icon extraction isn't
// wired up yet — see README) all happens from the Settings panel, so a
// small dock icon never has to double as a delete button.
// ---------------------------------------------------------------------
function appGlyph(app) {
  return (app.icon_glyph && app.icon_glyph.trim()) || app.name.slice(0, 1).toUpperCase();
}

// A stable colour per app name, so the letter badges read as distinct icons.
function appHue(name) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

function renderApps() {
  const row = document.getElementById('apps-row');
  row.innerHTML = '';
  for (const app of config.pinned_apps) {
    const el = document.createElement('div');
    el.className = 'app-icon';
    el.title = app.name;
    const glyph = document.createElement('span');
    glyph.className = 'app-glyph';
    const hue = appHue(app.name);
    glyph.style.background = `linear-gradient(145deg, hsl(${hue} 70% 62%), hsl(${(hue + 40) % 360} 70% 42%))`;
    glyph.textContent = appGlyph(app);
    el.appendChild(glyph);
    el.addEventListener('click', () => invoke('launch_app', { path: app.path }));
    row.appendChild(el);
  }
}

function pinApp(name, path) {
  if (config.pinned_apps.some((a) => a.path === path)) return;
  config.pinned_apps.push({ name, path, icon_glyph: null });
  renderApps();
  renderPinnedAppsSettings();
  saveConfigSoon();
}

async function browseForApp() {
  const path = await invoke('pick_app');
  if (!path) return;
  pinApp(path.split(/[\\/]/).pop().replace(/\.(exe|lnk|app)$/i, ''), path);
}

// Installed-apps picker: scans the Start Menu once per open (cached in
// memory after the first scan) and lets you click an app to pin it.
let scannedApps = null;

function renderAppPicker() {
  const list = document.getElementById('app-picker-list');
  const q = document.getElementById('app-picker-search').value.trim().toLowerCase();
  list.innerHTML = '';
  if (!scannedApps) {
    list.innerHTML = '<div class="todo-item" style="color:var(--text-muted)">Scanning…</div>';
    return;
  }
  const pinned = new Set(config.pinned_apps.map((a) => a.path));
  const matches = scannedApps.filter((a) => a.name.toLowerCase().includes(q));
  if (matches.length === 0) {
    list.innerHTML = '<div class="todo-item" style="color:var(--text-muted)">No apps found</div>';
    return;
  }
  for (const app of matches) {
    const row = document.createElement('div');
    row.className = 'todo-item picker-item' + (pinned.has(app.path) ? ' pinned' : '');
    const badge = document.createElement('span');
    badge.className = 'picker-badge';
    badge.textContent = app.name.slice(0, 1).toUpperCase();
    const text = document.createElement('span');
    text.className = 'todo-text';
    text.textContent = app.name;
    const state = document.createElement('span');
    state.className = 'agenda-when';
    state.textContent = pinned.has(app.path) ? 'pinned ✓' : '+ pin';
    row.append(badge, text, state);
    row.addEventListener('click', () => {
      pinApp(app.name, app.path);
      renderAppPicker();
    });
    list.appendChild(row);
  }
}

async function openAppPicker() {
  document.getElementById('app-picker-search').value = '';
  await openPanel('app-picker-panel');
  renderAppPicker();
  if (!scannedApps) {
    try {
      scannedApps = await invoke('scan_apps');
    } catch (e) {
      scannedApps = [];
    }
    renderAppPicker();
  }
}

document.getElementById('app-add').addEventListener('click', openAppPicker);
document.getElementById('pinned-apps-settings-add').addEventListener('click', openAppPicker);
document.getElementById('pinned-apps-browse').addEventListener('click', browseForApp);
document.getElementById('app-picker-search').addEventListener('input', renderAppPicker);

function renderPinnedAppsSettings() {
  const list = document.getElementById('pinned-apps-settings-list');
  list.innerHTML = '';
  if (config.pinned_apps.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'pinned-app-row';
    empty.style.color = 'var(--text-muted)';
    empty.textContent = 'Nothing pinned yet';
    list.appendChild(empty);
    return;
  }
  config.pinned_apps.forEach((app, i) => {
    const row = document.createElement('li');
    row.className = 'pinned-app-row';

    const glyph = document.createElement('input');
    glyph.className = 'pinned-app-glyph';
    glyph.maxLength = 2;
    glyph.value = appGlyph(app);
    glyph.title = 'Badge shown on the dock (a couple of characters, or an emoji)';
    glyph.addEventListener('change', () => {
      config.pinned_apps[i].icon_glyph = glyph.value.trim() || null;
      renderApps();
      saveConfigSoon();
    });

    const name = document.createElement('span');
    name.className = 'pinned-app-name';
    name.textContent = app.name;

    const remove = document.createElement('button');
    remove.className = 'pinned-app-remove';
    remove.textContent = '✕';
    remove.title = 'Unpin';
    remove.addEventListener('click', () => {
      config.pinned_apps.splice(i, 1);
      renderApps();
      renderPinnedAppsSettings();
      saveConfigSoon();
    });

    row.append(glyph, name, remove);
    list.appendChild(row);
  });
}

// ---------------------------------------------------------------------
// Now playing — backed by get_now_playing (Windows' own media-session
// API, see src-tauri/src/media.rs). Falls back to the "Nothing playing"
// placeholder on any error or on a non-Windows build.
// ---------------------------------------------------------------------
async function tickNowPlaying() {
  try {
    const np = await invoke('get_now_playing');
    const titleEl = document.getElementById('playing-title');
    const artistEl = document.getElementById('playing-artist');
    const iconEl = document.getElementById('playing-icon');
    if (np) {
      titleEl.textContent = np.title;
      artistEl.textContent = np.artist || ' ';
      iconEl.textContent = np.is_playing ? '▶' : '❚❚';
    } else {
      titleEl.textContent = 'Nothing playing';
      artistEl.textContent = 'Centari Bar';
      iconEl.textContent = '♪';
    }
  } catch (e) {
    // Fail quietly — same pattern as the other polled widgets.
  }
}

// ---------------------------------------------------------------------
// Search — opens the system default browser via the same shell-launch
// mechanism as pinned apps. No backend changes needed: a URL is just
// another "path" to hand to the OS's `start` command.
// ---------------------------------------------------------------------
document.getElementById('search-input').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  const q = e.target.value.trim();
  if (!q) return;
  invoke('launch_app', { path: `https://www.google.com/search?q=${encodeURIComponent(q)}` });
  e.target.value = '';
  e.target.blur();
});

// ---------------------------------------------------------------------
// Screenshot — `ms-screenclip:` is a built-in Windows 10/11 URI scheme
// that opens the Snip & Sketch overlay, launched the same way as any
// pinned app/URL.
// ---------------------------------------------------------------------
document.getElementById('screenshot-btn').addEventListener('click', () => {
  invoke('launch_app', { path: 'ms-screenclip:' });
});

// ---------------------------------------------------------------------
// Power + volume — thin wrappers around the Rust commands. Restart/
// shutdown confirm first since they're destructive and sit right next to
// lock/sleep in the same widget.
// ---------------------------------------------------------------------
document.getElementById('power-lock').addEventListener('click', () => invoke('lock_pc'));
document.getElementById('power-sleep').addEventListener('click', () => invoke('sleep_pc'));
document.getElementById('power-restart').addEventListener('click', () => {
  if (confirm('Restart this PC now?')) invoke('restart_pc');
});
document.getElementById('power-shutdown').addEventListener('click', () => {
  if (confirm('Shut down this PC now?')) invoke('shutdown_pc');
});

document.getElementById('media-prev').addEventListener('click', () => invoke('media_prev'));
document.getElementById('media-play').addEventListener('click', () => invoke('media_play_pause'));
document.getElementById('media-next').addEventListener('click', () => invoke('media_next'));

document.getElementById('vol-mute').addEventListener('click', () => invoke('volume_mute'));
document.getElementById('vol-down').addEventListener('click', () => invoke('volume_down'));
document.getElementById('vol-up').addEventListener('click', () => invoke('volume_up'));

// ---------------------------------------------------------------------
// To-do widget
// ---------------------------------------------------------------------
function renderTodoCount() {
  const done = config.todos.filter((t) => t.done).length;
  document.getElementById('todo-done').textContent = done;
  document.getElementById('todo-total').textContent = config.todos.length;
}

function renderTodoList() {
  const list = document.getElementById('todo-list');
  list.innerHTML = '';
  config.todos.forEach((todo, i) => {
    const row = document.createElement('div');
    row.className = 'todo-item' + (todo.done ? ' done' : '');

    const check = document.createElement('input');
    check.type = 'checkbox';
    check.checked = todo.done;
    check.addEventListener('change', () => {
      config.todos[i].done = check.checked;
      renderTodoCount();
      row.classList.toggle('done', check.checked);
      saveConfigSoon();
    });

    const text = document.createElement('span');
    text.className = 'todo-text';
    text.textContent = todo.text;

    const del = document.createElement('button');
    del.className = 'todo-del';
    del.textContent = '✕';
    del.addEventListener('click', () => {
      config.todos.splice(i, 1);
      renderTodoList();
      renderTodoCount();
      saveConfigSoon();
    });

    row.append(check, text, del);
    list.appendChild(row);
  });
}

document.getElementById('todo-new').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = document.getElementById('todo-input');
  const text = input.value.trim();
  if (!text) return;
  config.todos.push({ text, done: false });
  input.value = '';
  renderTodoList();
  renderTodoCount();
  saveConfigSoon();
});

document.getElementById('todo-toggle').addEventListener('click', () => togglePanel('todo-panel'));

// ---------------------------------------------------------------------
// Clipboard history — the Rust side watches the system clipboard in the
// background (see src-tauri/src/clipboard.rs); this just displays it and
// re-copies an item on click. Only polled while the panel is actually
// open, since there's no "changed" event wired through to JS.
// ---------------------------------------------------------------------
let clipboardPollTimer = null;

async function renderClipboard() {
  const history = await invoke('get_clipboard_history');
  const list = document.getElementById('clipboard-list');
  list.innerHTML = '';
  if (history.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'todo-item';
    empty.style.color = 'var(--text-muted)';
    empty.textContent = 'Nothing copied yet';
    list.appendChild(empty);
    return;
  }
  history.forEach((text) => {
    const row = document.createElement('div');
    row.className = 'todo-item clip-item';
    const span = document.createElement('span');
    span.className = 'todo-text';
    span.textContent = text;
    row.appendChild(span);
    row.addEventListener('click', async () => {
      await invoke('copy_to_clipboard', { text });
      row.classList.add('copied');
      setTimeout(() => row.classList.remove('copied'), 600);
    });
    list.appendChild(row);
  });
}

document.getElementById('clipboard-btn').addEventListener('click', async () => {
  await togglePanel('clipboard-panel');
  const isOpen = !document.getElementById('clipboard-panel').hasAttribute('hidden');
  clearInterval(clipboardPollTimer);
  if (isOpen) {
    renderClipboard();
    clipboardPollTimer = setInterval(renderClipboard, 1000);
  }
});

document.getElementById('clipboard-clear').addEventListener('click', async (e) => {
  e.stopPropagation();
  await invoke('clear_clipboard_history');
  renderClipboard();
});

// ---------------------------------------------------------------------
// Agenda — a local, manually-entered events list (no Outlook/Google sync
// in this version; see README for why and what real sync would need).
// ---------------------------------------------------------------------
function renderAgenda() {
  const now = new Date();
  const upcoming = config.agenda
    .map((item, i) => ({ ...item, i, date: new Date(item.when) }))
    .filter((item) => !isNaN(item.date))
    .sort((a, b) => a.date - b.date);

  const next = upcoming.find((item) => item.date >= now);
  document.getElementById('agenda-next-text').textContent = next ? next.text : 'No events';
  document.getElementById('agenda-next-sub').textContent = next
    ? `${next.date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · ${formatRelative(next.date, now)}`
    : 'Click to add one';

  const list = document.getElementById('agenda-list');
  list.innerHTML = '';
  if (upcoming.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'todo-item';
    empty.style.color = 'var(--text-muted)';
    empty.textContent = 'No events yet';
    list.appendChild(empty);
    return;
  }
  upcoming.forEach((item) => {
    const row = document.createElement('div');
    row.className = 'todo-item agenda-item';

    const text = document.createElement('span');
    text.className = 'todo-text';
    text.textContent = item.text;

    const when = document.createElement('span');
    when.className = 'agenda-when';
    when.textContent = formatRelative(item.date, now);

    const del = document.createElement('button');
    del.className = 'todo-del';
    del.textContent = '✕';
    del.addEventListener('click', () => {
      config.agenda.splice(item.i, 1);
      renderAgenda();
      saveConfigSoon();
    });

    row.append(text, when, del);
    list.appendChild(row);
  });
}

function formatRelative(date, now) {
  const diffMs = date - now;
  const diffMin = Math.round(diffMs / 60000);
  if (diffMin < 0) return 'past';
  if (diffMin < 60) return `in ${diffMin}m`;
  const diffH = Math.round(diffMin / 60);
  if (diffH < 24) return `in ${diffH}h`;
  const diffD = Math.round(diffH / 24);
  return `in ${diffD}d`;
}

document.getElementById('agenda-toggle').addEventListener('click', () => togglePanel('agenda-panel'));

document.getElementById('agenda-new').addEventListener('submit', (e) => {
  e.preventDefault();
  const textInput = document.getElementById('agenda-text-input');
  const whenInput = document.getElementById('agenda-when-input');
  const text = textInput.value.trim();
  const when = whenInput.value;
  if (!text || !when) return;
  config.agenda.push({ text, when });
  textInput.value = '';
  whenInput.value = '';
  renderAgenda();
  saveConfigSoon();
});

// ---------------------------------------------------------------------
// Notes widget — a single free-text scratchpad, saved into config.notes.
// ---------------------------------------------------------------------
document.getElementById('notes-btn').addEventListener('click', () => togglePanel('notes-panel'));
document.getElementById('notes-area').addEventListener('input', (e) => {
  config.notes = e.target.value;
  saveConfigSoon();
});

// ---------------------------------------------------------------------
// Pomodoro — simple 25:00 countdown. Click the time to reset, the button
// to start/pause. No persistence across restarts by design (it's a timer,
// not a log).
// ---------------------------------------------------------------------
let pomoSeconds = 25 * 60;
let pomoRunning = false;
let pomoInterval = null;

function renderPomo() {
  const m = String(Math.floor(pomoSeconds / 60)).padStart(2, '0');
  const s = String(pomoSeconds % 60).padStart(2, '0');
  document.getElementById('pomo-time').textContent = `${m}:${s}`;
}

document.getElementById('pomo-toggle').addEventListener('click', (e) => {
  pomoRunning = !pomoRunning;
  e.target.textContent = pomoRunning ? '❚❚' : '▶';
  e.target.classList.toggle('running', pomoRunning);
  if (pomoRunning) {
    pomoInterval = setInterval(() => {
      pomoSeconds = Math.max(0, pomoSeconds - 1);
      renderPomo();
      if (pomoSeconds === 0) {
        clearInterval(pomoInterval);
        pomoRunning = false;
        document.getElementById('pomo-toggle').textContent = '▶';
        document.getElementById('pomo-toggle').classList.remove('running');
      }
    }, 1000);
  } else {
    clearInterval(pomoInterval);
  }
});

document.getElementById('pomo-time').addEventListener('click', () => {
  clearInterval(pomoInterval);
  pomoRunning = false;
  pomoSeconds = 25 * 60;
  document.getElementById('pomo-toggle').textContent = '▶';
  document.getElementById('pomo-toggle').classList.remove('running');
  renderPomo();
});

// ---------------------------------------------------------------------
// Widget visibility + order, driven by config
// ---------------------------------------------------------------------
const WIDGET_LABELS = {
  clock: 'Clock',
  system: 'CPU / RAM',
  disk: 'Disk space',
  network: 'Network speed',
  battery: 'Battery',
  cpu_temp: 'CPU temperature',
  uptime: 'Uptime',
  weather: 'Weather',
  world_clock: 'World clock',
  pinned_apps: 'Pinned apps',
  now_playing: 'Now playing',
  search: 'Web search',
  screenshot: 'Screenshot',
  todo: 'To-do',
  notes: 'Notes',
  agenda: 'Agenda',
  clipboard: 'Clipboard history',
  pomodoro: 'Pomodoro',
  power: 'Power (lock/sleep/restart/shutdown)',
  volume: 'Volume',
};

function applyWidgetLayout() {
  config.widget_order.forEach((id, index) => {
    const el = document.querySelector(`.widget[data-widget="${id}"]`);
    if (!el) return;
    el.style.order = index;
    el.style.display = config.enabled_widgets.includes(id) ? '' : 'none';
  });
}

function renderSettingsList() {
  const list = document.getElementById('widget-list');
  list.innerHTML = '';
  config.widget_order.forEach((id) => {
    const li = document.createElement('li');
    li.draggable = true;
    li.dataset.id = id;

    const handle = document.createElement('span');
    handle.className = 'drag-handle';
    handle.textContent = '⠿';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = config.enabled_widgets.includes(id);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) {
        if (!config.enabled_widgets.includes(id)) config.enabled_widgets.push(id);
      } else {
        config.enabled_widgets = config.enabled_widgets.filter((w) => w !== id);
      }
      applyWidgetLayout();
      saveConfigSoon();
    });

    const label = document.createElement('span');
    label.textContent = WIDGET_LABELS[id] || id;

    li.append(handle, checkbox, label);
    list.appendChild(li);
  });
  wireDragReorder(list);
}

function wireDragReorder(list) {
  let dragging = null;
  list.querySelectorAll('li').forEach((li) => {
    li.addEventListener('dragstart', () => {
      dragging = li;
      li.classList.add('dragging');
    });
    li.addEventListener('dragend', () => {
      li.classList.remove('dragging');
      dragging = null;
      config.widget_order = Array.from(list.children).map((el) => el.dataset.id);
      applyWidgetLayout();
      saveConfigSoon();
    });
    li.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (!dragging || dragging === li) return;
      const rect = li.getBoundingClientRect();
      const after = e.clientY - rect.top > rect.height / 2;
      list.insertBefore(dragging, after ? li.nextSibling : li);
    });
  });
}

// ---------------------------------------------------------------------
// Panels (to-do / notes / settings) — the window grows taller to make
// room, then shrinks back, keeping whichever edge (top/bottom) it's
// docked to fixed.
// ---------------------------------------------------------------------
async function openPanel(id) {
  for (const other of document.querySelectorAll('.panel')) {
    if (other.id !== id) other.setAttribute('hidden', '');
  }
  document.getElementById(id).removeAttribute('hidden');
  if (id === 'settings-panel') {
    renderSettingsList();
    renderPinnedAppsSettings();
  }
  await resizeForPanels();
}

async function togglePanel(id) {
  const panel = document.getElementById(id);
  if (panel.hasAttribute('hidden')) {
    await openPanel(id);
  } else {
    panel.setAttribute('hidden', '');
    await resizeForPanels();
  }
}

// Window resizing happens in Rust (resize_dock in main.rs) — it knows the
// primary monitor and the measured taskbar height, and needs no JS
// window-API permissions.
async function resizeForPanels() {
  const anyOpen = !!document.querySelector('.panel:not([hidden])');
  try {
    await invoke('resize_dock', {
      panelHeightLogical: anyOpen ? 360 : 0,
      edge: config.dock_edge,
    });
  } catch (e) {
    console.error('resize_dock failed', e);
  }
}

document.getElementById('settings-btn').addEventListener('click', () => togglePanel('settings-panel'));

for (const btn of document.querySelectorAll('[data-close]')) {
  btn.addEventListener('click', (e) => togglePanel(e.target.dataset.close));
}

// Dock look: five styles + pill/full-width, applied as body classes (the CSS
// does the rest) and saved in config.
const DOCK_STYLES = ['glass', 'ios_glass', 'midnight', 'black', 'white'];

function applyDockLook() {
  for (const st of DOCK_STYLES) document.body.classList.toggle(`style-${st}`, config.dock_style === st);
  document.body.classList.toggle('shape-pill', config.dock_shape !== 'full');
  document.body.classList.toggle('shape-full', config.dock_shape === 'full');
  for (const b of document.querySelectorAll('.swatch')) {
    b.classList.toggle('active', b.dataset.style === config.dock_style);
  }
  document.getElementById(config.dock_shape === 'full' ? 'shape-full' : 'shape-pill').checked = true;
}

for (const b of document.querySelectorAll('.swatch')) {
  b.addEventListener('click', () => {
    config.dock_style = b.dataset.style;
    applyDockLook();
    saveConfigSoon();
  });
}
document.getElementById('shape-pill').addEventListener('change', () => {
  config.dock_shape = 'pill';
  applyDockLook();
  saveConfigSoon();
});
document.getElementById('shape-full').addEventListener('change', () => {
  config.dock_shape = 'full';
  applyDockLook();
  saveConfigSoon();
});

document.getElementById('edge-bottom').addEventListener('change', () => setDockEdge('bottom'));
document.getElementById('edge-top').addEventListener('change', () => setDockEdge('top'));

async function setDockEdge(edge) {
  config.dock_edge = edge;
  document.body.classList.toggle('dock-top', edge === 'top');
  saveConfigSoon();
  await resizeForPanels(); // repositions using the new edge immediately
}

document.getElementById('replace-taskbar-toggle').addEventListener('change', (e) => {
  config.replace_taskbar = e.target.checked;
  invoke(e.target.checked ? 'hide_real_taskbar' : 'show_real_taskbar');
  saveConfigSoon();
});

document.getElementById('world-clock-tz-input').addEventListener('change', (e) => {
  const tz = e.target.value.trim();
  if (!tz) return;
  try {
    // Throws if the IANA name is invalid — validate before saving it.
    new Intl.DateTimeFormat([], { timeZone: tz });
    config.world_clock_tz = tz;
    saveConfigSoon();
  } catch (err) {
    e.target.value = config.world_clock_tz;
  }
});

// ---------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------
(async function init() {
  await loadConfig();

  // The base height Rust sized this window to (matching the real taskbar).
  try {
    const h = await invoke('get_dock_height');
    if (h > 0) DOCK_HEIGHT = Math.round(h);
  } catch (e) {
    // Keep the 48px fallback.
  }
  document.documentElement.style.setProperty('--dock-h', `${DOCK_HEIGHT}px`);
  // A CSS variable rather than setting .panel's top/bottom directly:
  // the CSS still decides WHICH of top/bottom applies (via the
  // .dock-top class, toggled in setDockEdge), this just supplies the
  // right pixel value for whichever one that ends up being.
  document.documentElement.style.setProperty('--dock-offset', `${DOCK_HEIGHT}px`);

  document.getElementById('replace-taskbar-toggle').checked = config.replace_taskbar;

  document.getElementById(config.dock_edge === 'top' ? 'edge-top' : 'edge-bottom').checked = true;
  document.body.classList.toggle('dock-top', config.dock_edge === 'top');
  document.getElementById('world-clock-tz-input').value = config.world_clock_tz;
  document.getElementById('notes-area').value = config.notes;

  applyDockLook();
  applyWidgetLayout();
  renderApps();
  renderTodoList();
  renderTodoCount();
  renderPomo();

  tickClock();
  setInterval(tickClock, 1000);

  tickSystem();
  setInterval(tickSystem, 2000);

  refreshWeather();
  setInterval(refreshWeather, 30 * 60 * 1000);

  tickNowPlaying();
  setInterval(tickNowPlaying, 2000);

  renderAgenda();
  setInterval(renderAgenda, 60 * 1000);
})();

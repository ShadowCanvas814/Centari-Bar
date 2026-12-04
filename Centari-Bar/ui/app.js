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

const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------------
// Config: loaded once at startup, saved (debounced) whenever it changes.
// ---------------------------------------------------------------------
async function loadConfig() {
  config = await invoke('load_config');
}

let saveTimer = null;
function saveConfigNow() {
  clearTimeout(saveTimer);
  writeConfig();
}

function saveConfigSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(writeConfig, 400);
}

function writeConfig() {
  // Tiles for apps that are merely open (ids starting "run:") only exist
  // while the app does, so they're never written to the config file.
  const clean = {
    ...config,
    widget_order: config.widget_order.filter((x) => !x.startsWith('run:')),
    enabled_widgets: config.enabled_widgets.filter((x) => !x.startsWith('run:')),
  };
  invoke('save_config', { config: clean }).catch((e) => console.error('save_config failed', e));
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

  renderWorldClock(now);
  renderProgress(now);
}

// ---------------------------------------------------------------------
// Day / month / year progress — how far through each period "now" is,
// purely from the local clock (no backend call needed).
// ---------------------------------------------------------------------
function setProgress(prefix, percent) {
  const p = Math.max(0, Math.min(100, percent));
  document.getElementById(`${prefix}-progress-fill`).style.width = `${p}%`;
  document.getElementById(`${prefix}-progress-pct`).textContent = `${Math.round(p)}%`;
}

function renderProgress(now) {
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dayMs = 24 * 60 * 60 * 1000;
  setProgress('day', ((now - dayStart) / dayMs) * 100);

  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  setProgress('month', ((now - monthStart) / (monthEnd - monthStart)) * 100);

  const yearStart = new Date(now.getFullYear(), 0, 1);
  const yearEnd = new Date(now.getFullYear() + 1, 0, 1);
  setProgress('year', ((now - yearStart) / (yearEnd - yearStart)) * 100);
}

// ---------------------------------------------------------------------
// World clock. Two modes:
//  * auto   — follows the timezone of the detected (or Settings-chosen)
//             location, the same one the weather widget uses;
//  * manual — a forced zone that nothing else ever overrides.
// ---------------------------------------------------------------------
function isValidTz(tz) {
  if (!tz || typeof tz !== 'string') return false;
  try {
    new Intl.DateTimeFormat([], { timeZone: tz });
    return true;
  } catch (e) {
    return false;
  }
}

function tzCity(tz) {
  return tz.split('/').pop().replace(/_/g, ' ');
}

function worldClockZone() {
  if (config.world_clock_mode === 'manual' && isValidTz(config.world_clock_tz)) {
    return { tz: config.world_clock_tz, label: tzCity(config.world_clock_tz), manual: true };
  }
  const loc = weatherLoc || cachedLoc();
  if (loc && isValidTz(loc.timezone)) {
    return { tz: loc.timezone, label: loc.name || tzCity(loc.timezone), manual: false };
  }
  return null; // location not known yet
}

function renderWorldClock(now) {
  const timeEl = document.getElementById('world-clock-time');
  const labelEl = document.getElementById('world-clock-tz');
  const z = worldClockZone();
  if (!z) {
    timeEl.textContent = '--:--';
    labelEl.textContent = 'locating…';
    return;
  }
  timeEl.textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZone: z.tz });
  labelEl.textContent = z.label;
  labelEl.title = z.manual ? `${z.tz} (set by you)` : `${z.tz} (from your location)`;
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

// The Storage widget's right-click picker needs the live drive list even
// between polls (e.g. to redraw right after a selection), and re-rendering
// the disk tile happens from two places (the poll, and picking a drive) —
// so both keep a reference to the latest stats rather than re-fetching.
let lastDisks = [];
let lastStats = null;

function diskLabel(d) {
  return (d.mount_point || d.name || 'Drive').replace(/\\$/, '');
}

function renderDisk(s) {
  lastDisks = s.disks || [];
  const sel = config.disk_drive;
  const match = sel ? lastDisks.find((d) => d.mount_point === sel) : null;
  const el = document.getElementById('disk-value');
  if (match) {
    el.textContent = `${diskLabel(match)}  ${match.used_gb.toFixed(0)} / ${match.total_gb.toFixed(0)} GB`;
  } else {
    el.textContent = `${s.disk_used_gb.toFixed(0)} / ${s.disk_total_gb.toFixed(0)} GB`;
  }
}

async function tickSystem() {
  try {
    const s = await invoke('get_system_stats');
    lastStats = s;

    const ramPercent = Math.round((s.mem_used_mb / s.mem_total_mb) * 100);
    setRing('cpu-fill', s.cpu_percent);
    document.getElementById('cpu-value').textContent = Math.round(s.cpu_percent);
    setRing('ram-fill', ramPercent);
    document.getElementById('ram-value').textContent = ramPercent;

    renderDisk(s);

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

    if (s.top_cpu) {
      document.getElementById('top-cpu-value').textContent =
        `${s.top_cpu.name}  ${Math.round(s.top_cpu.cpu_percent)}%`;
    }
    if (s.top_ram) {
      document.getElementById('top-ram-value').textContent =
        `${s.top_ram.name}  ${(s.top_ram.mem_mb / 1024).toFixed(1)} GB`;
    }
  } catch (e) {
    // Fail quietly — the rest of the dock keeps working even if one poll
    // errors out (e.g. a transient disk-enumeration hiccup).
  }
}

// Right-click the Storage widget to pick a single drive (or go back to
// "All drives", the original summed behaviour). Mirrors the app-tile and
// bar context menus elsewhere in this file.
document.getElementById('w-disk').addEventListener('contextmenu', (e) => {
  e.preventDefault();
  e.stopPropagation(); // the dock's own menu is for everything else
  if (document.body.classList.contains('editing')) return;
  const pick = (mountPoint) => {
    config.disk_drive = mountPoint;
    saveConfigSoon();
    if (lastStats) renderDisk(lastStats);
  };
  const items = [[(!config.disk_drive ? '✓ ' : '') + 'All drives', () => pick(null)]];
  if (lastDisks.length) items.push(null);
  lastDisks.forEach((d) => {
    const selected = config.disk_drive === d.mount_point;
    items.push([(selected ? '✓ ' : '') + diskLabel(d), () => pick(d.mount_point)]);
  });
  const r = e.currentTarget.getBoundingClientRect();
  openCtxMenu(items, r.left + r.width / 2);
});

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
// Weather — fully automatic. The location comes from a chain of free
// IP-geolocation services (first one that answers wins, so one provider
// being rate-limited or blocked no longer breaks the widget), then the
// forecast comes from Open-Meteo. No API keys. A city picked in Settings
// (config.weather_loc) overrides the detection.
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

const LOC_KEY = 'centari_loc_v3';
// v4: the forecast call now also asks for wind/precipitation/daily/hourly
// data for the extra weather widgets, so the cache shape changed too.
const WX_KEY = 'centari_wx_v4';
let wxRetry = null;
let weatherLoc = null; // what the widget is currently showing

async function getJson(url, ms = 7000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

const IP_PROVIDERS = [
  async () => {
    const j = await getJson('https://ipwho.is/');
    if (j.success === false) throw new Error('ipwho failed');
    return { name: j.city, lat: j.latitude, lon: j.longitude, timezone: j.timezone && j.timezone.id };
  },
  async () => {
    const j = await getJson('https://get.geojs.io/v1/ip/geo.json');
    return { name: j.city, lat: parseFloat(j.latitude), lon: parseFloat(j.longitude), timezone: j.timezone };
  },
  async () => {
    const j = await getJson('https://ipinfo.io/json');
    const [lat, lon] = (j.loc || '').split(',').map(parseFloat);
    return { name: j.city, lat, lon, timezone: j.timezone };
  },
  async () => {
    const j = await getJson('https://freeipapi.com/api/json');
    return {
      name: j.cityName, lat: parseFloat(j.latitude), lon: parseFloat(j.longitude),
      timezone: (j.timeZones && j.timeZones[0]) || j.timeZone,
    };
  },
  async () => {
    const j = await getJson('https://ipapi.co/json/');
    return { name: j.city, lat: parseFloat(j.latitude), lon: parseFloat(j.longitude), timezone: j.timezone };
  },
];

function validLoc(l) {
  return (
    l && Number.isFinite(l.lat) && Number.isFinite(l.lon) &&
    Math.abs(l.lat) <= 90 && Math.abs(l.lon) <= 180 && !(l.lat === 0 && l.lon === 0)
  );
}

function cachedLoc() {
  try {
    const c = JSON.parse(localStorage.getItem(LOC_KEY) || 'null');
    return c && validLoc(c) ? c : null;
  } catch (e) {
    return null;
  }
}

async function detectLocation() {
  if (validLoc(config.weather_loc)) return { ...config.weather_loc, manual: true };

  const cached = cachedLoc();
  if (cached && Date.now() - cached.at < 24 * 60 * 60 * 1000) return cached;

  for (const provider of IP_PROVIDERS) {
    try {
      const l = await provider();
      if (validLoc(l)) {
        const loc = {
          name: l.name || 'Your location', lat: l.lat, lon: l.lon, at: Date.now(),
          timezone: isValidTz(l.timezone) ? l.timezone : undefined,
        };
        localStorage.setItem(LOC_KEY, JSON.stringify(loc));
        return loc;
      }
    } catch (e) {
      // Try the next provider.
    }
  }
  // Every provider failed: a stale cached location still beats nothing.
  return cached;
}

async function refreshWeather(force = false) {
  clearTimeout(wxRetry);
  try {
    const loc = await detectLocation();
    if (!loc) throw new Error('no location');
    weatherLoc = loc;
    tickClock(); // the world clock may now know its zone

    // Open-Meteo reports the place's timezone for free (timezone=auto), so
    // locations that came without one (older saved cities, providers that
    // don't say) still give the world clock a zone.
    const adoptTz = (tz) => {
      if (!isValidTz(tz) || isValidTz(loc.timezone)) return;
      loc.timezone = tz;
      if (loc.manual && config.weather_loc) {
        config.weather_loc.timezone = tz;
        saveConfigSoon();
      } else {
        try {
          localStorage.setItem(LOC_KEY, JSON.stringify({ ...loc, at: loc.at || Date.now() }));
        } catch (e) {
          // Storage unavailable: it is re-learned next refresh.
        }
      }
      tickClock();
    };

    const cache = JSON.parse(localStorage.getItem(WX_KEY) || 'null');
    if (!force && cache && cache.lat === loc.lat && cache.lon === loc.lon &&
        Date.now() - cache.at < 30 * 60 * 1000) {
      adoptTz(cache.tz);
      applyWeather(cache.temp, cache.code, loc.name);
      applyWeatherExtra(cache.extra, loc.name);
      return;
    }
    const wx = await getJson(
      `https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}` +
      `&current=temperature_2m,weather_code,wind_speed_10m,precipitation` +
      `&hourly=temperature_2m,weather_code` +
      `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,sunrise,sunset` +
      `&forecast_days=4&timezone=auto`
    );
    const temp = Math.round(wx.current.temperature_2m);
    const code = wx.current.weather_code;
    const extra = {
      wind: wx.current.wind_speed_10m,
      precip: wx.current.precipitation,
      hourlyTime: wx.hourly && wx.hourly.time,
      hourlyTemp: wx.hourly && wx.hourly.temperature_2m,
      hourlyCode: wx.hourly && wx.hourly.weather_code,
      dailyTime: wx.daily && wx.daily.time,
      dailyMax: wx.daily && wx.daily.temperature_2m_max,
      dailyMin: wx.daily && wx.daily.temperature_2m_min,
      dailyCode: wx.daily && wx.daily.weather_code,
      sunrise: wx.daily && wx.daily.sunrise && wx.daily.sunrise[0],
      sunset: wx.daily && wx.daily.sunset && wx.daily.sunset[0],
    };
    localStorage.setItem(
      WX_KEY,
      JSON.stringify({ at: Date.now(), temp, code, lat: loc.lat, lon: loc.lon, tz: wx.timezone, extra })
    );
    adoptTz(wx.timezone);
    applyWeather(temp, code, loc.name);
    applyWeatherExtra(extra, loc.name);
  } catch (e) {
    document.getElementById('weather-place').textContent = 'offline';
    wxRetry = setTimeout(() => refreshWeather(), 60 * 1000);
  }
}

function applyWeather(temp, code, place) {
  document.getElementById('weather-icon').textContent = WEATHER_CODES[code] || '✦';
  document.getElementById('weather-temp').textContent = `${temp}°`;
  document.getElementById('weather-place').textContent = place || '';
  // Same reading, tucked under the time in the clock tile.
  document.getElementById('clock-sub').textContent = `${WEATHER_CODES[code] || '✦'} ${temp}°`;
}

// A daily/hourly ISO string from Open-Meteo (e.g. "2026-12-03T07:42") is
// already the location's own local wall-clock time, courtesy of
// timezone=auto — slicing the "HH:MM" straight out of the string sidesteps
// any risk of the browser's Date parser re-interpreting it against the
// *viewer's* timezone instead.
function isoTime(iso) {
  return iso ? iso.split('T')[1] : '--:--';
}
function isoHour12(iso) {
  if (!iso) return '--';
  const h = parseInt(iso.split('T')[1].split(':')[0], 10);
  const h12 = h % 12 || 12;
  return `${h12}${h < 12 ? 'AM' : 'PM'}`;
}
function isoDow(iso) {
  if (!iso) return '--';
  // Avoid timezone re-interpretation the same way isoTime does — parse the
  // date-only part as UTC noon, which can never roll over to a different
  // calendar day just from a timezone offset.
  const d = new Date(`${iso.split('T')[0]}T12:00:00Z`);
  return d.toLocaleDateString([], { weekday: 'short', timeZone: 'UTC' });
}

// Fills in the four extra weather widgets (details / hourly / sunrise /
// today+forecast) from the same Open-Meteo response the main Weather
// widget already fetched — no extra network calls.
function applyWeatherExtra(extra, place) {
  if (!extra) return;

  // Weather Details: hi/lo + wind + rain for "now".
  const hi = extra.dailyMax && Math.round(extra.dailyMax[0]);
  const lo = extra.dailyMin && Math.round(extra.dailyMin[0]);
  document.getElementById('wxd-icon').textContent =
    document.getElementById('weather-icon').textContent;
  document.getElementById('wxd-temp').textContent = document.getElementById('weather-temp').textContent;
  document.getElementById('wxd-sub').textContent =
    hi !== undefined && lo !== undefined ? `H ${hi}° L ${lo}°` : '--';
  document.getElementById('wxd-wind').textContent =
    extra.wind !== undefined ? `↗ ${Math.round(extra.wind)} km/h` : '-- km/h';
  document.getElementById('wxd-rain').textContent =
    extra.precip !== undefined ? `💧 ${extra.precip.toFixed(1)} mm` : '-- mm';

  // Hourly: "Now" plus the next five hours.
  const hourlyList = document.getElementById('wx-hourly-list');
  hourlyList.innerHTML = '';
  if (extra.hourlyTime && extra.hourlyTemp) {
    const nowIso = new Date().toISOString().slice(0, 13); // "YYYY-MM-DDTHH"
    let start = extra.hourlyTime.findIndex((t) => t.slice(0, 13) >= nowIso);
    if (start < 0) start = 0;
    for (let i = start; i < Math.min(start + 6, extra.hourlyTime.length); i++) {
      const cell = document.createElement('div');
      cell.className = 'wx-hour';
      const label = document.createElement('span');
      label.textContent = i === start ? 'Now' : isoHour12(extra.hourlyTime[i]);
      const glyph = document.createElement('span');
      glyph.textContent = WEATHER_CODES[extra.hourlyCode?.[i]] || '✦';
      const temp = document.createElement('b');
      temp.textContent = `${Math.round(extra.hourlyTemp[i])}°`;
      cell.append(label, glyph, temp);
      hourlyList.appendChild(cell);
    }
  }

  // Sunrise & sunset.
  document.getElementById('wx-sunrise').textContent = isoTime(extra.sunrise);
  document.getElementById('wx-sunset').textContent = isoTime(extra.sunset);

  // Today & forecast: today's icon/temp, then the next few days' hi/lo.
  document.getElementById('wxf-icon').textContent = document.getElementById('weather-icon').textContent;
  document.getElementById('wxf-temp').textContent = document.getElementById('weather-temp').textContent;
  const forecastList = document.getElementById('wx-forecast-list');
  forecastList.innerHTML = '';
  if (extra.dailyTime) {
    for (let i = 1; i < extra.dailyTime.length; i++) {
      const cell = document.createElement('div');
      cell.className = 'wx-day';
      const label = document.createElement('span');
      label.textContent = isoDow(extra.dailyTime[i]);
      const glyph = document.createElement('span');
      glyph.textContent = WEATHER_CODES[extra.dailyCode?.[i]] || '✦';
      const range = document.createElement('span');
      range.innerHTML = `<b>${Math.round(extra.dailyMax[i])}°</b> ${Math.round(extra.dailyMin[i])}°`;
      cell.append(label, glyph, range);
      forecastList.appendChild(cell);
    }
  }
}

async function searchCity(q) {
  const j = await getJson(
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=5&language=en`
  );
  return (j.results || []).map((r) => ({
    label: [r.name, r.admin1, r.country_code].filter(Boolean).join(', '),
    name: r.name,
    lat: r.latitude,
    lon: r.longitude,
    timezone: r.timezone,
  }));
}


// ---------------------------------------------------------------------
// Apps, modelled on the Windows taskbar:
//  * every pinned app is its own tile on the bar (drag them individually);
//  * clicking one brings its EXISTING window forward (or minimizes it if
//    it's already in front) — it only launches the app when nothing is open;
//  * an app that isn't pinned still gets a tile while it has a window open,
//    and the tile disappears when the window closes;
//  * a line under the tile means "open" (longer + coloured = in front).
// Window info comes from the Rust side (openwin.rs).
// ---------------------------------------------------------------------
const appIcons = {};   // path -> data: URL ('' if none could be extracted)
const appTargets = {}; // path -> real exe path behind a .lnk
let openWindows = [];  // from list_windows, topmost first

function appGlyph(app) {
  return app.icon_glyph || app.name.slice(0, 1).toUpperCase();
}

function appHue(name) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

function exeName(p) {
  return (p || '').split(/[\\/]/).pop().toLowerCase();
}

// "chrome.exe" -> "chrome.exe", "foo.lnk" -> '' (not something a window can match)
function exeKey(p) {
  const n = exeName(p);
  return n.endsWith('.exe') ? n : '';
}

function hashStr(s) {
  let h = 5381;
  for (const c of s.toLowerCase()) h = ((h * 33) ^ c.charCodeAt(0)) >>> 0;
  return h.toString(36);
}

// A short, selector-safe id for a pinned app's bar tile.
function appId(app) {
  return 'app:' + hashStr(app.path);
}

function appKey(app) {
  return exeKey(appTargets[app.path] || app.path);
}

function windowsFor(key) {
  return key ? openWindows.filter((w) => exeKey(w.exe) === key) : [];
}

function prettyName(exePath) {
  const stem = exeName(exePath).replace(/\.exe$/, '');
  return stem ? stem.charAt(0).toUpperCase() + stem.slice(1) : 'App';
}

// The real icon if we have one, otherwise a coloured letter badge.
function makeAppIcon(app, px = 34) {
  const icon = appIcons[app.path];
  if (icon) {
    const img = new Image();
    img.className = 'app-img';
    img.src = icon;
    img.draggable = false;
    img.style.width = img.style.height = `${px}px`;
    return img;
  }
  const g = document.createElement('span');
  g.className = 'app-glyph';
  const hue = appHue(app.name);
  g.style.background = `linear-gradient(145deg, hsl(${hue} 70% 62%), hsl(${(hue + 40) % 360} 70% 42%))`;
  g.style.width = g.style.height = `${px}px`;
  g.textContent = appGlyph(app);
  return g;
}

const infoPending = new Map(); // path -> promise while a lookup is running

async function loadAppInfo(paths) {
  const need = paths.filter((p) => !(p in appTargets) && !infoPending.has(p));
  if (need.length) {
    const job = (async () => {
      try {
        const info = await invoke('resolve_apps', { paths: need });
        for (const [p, i] of Object.entries(info)) {
          appIcons[p] = i.icon;
          appTargets[p] = i.target;
        }
      } catch (e) {
        // No icons this time; letter badges still work.
      } finally {
        need.forEach((p) => infoPending.delete(p));
      }
    })();
    need.forEach((p) => infoPending.set(p, job));
  }
  // Wait for anything already being looked up for these paths, too.
  await Promise.all(paths.map((p) => infoPending.get(p)).filter(Boolean));
}

function makeAppTile(app, extra = false) {
  const el = document.createElement('section');
  el.className = 'widget widget-app' + (extra ? ' running-extra' : '');
  if (!extra) el.dataset.widget = appId(app);
  el._app = app;
  el.title = app.name;
  el.appendChild(makeAppIcon(app));
  el.addEventListener('click', () => onAppClick(app));
  // Hover over an open app to list its windows, like the real taskbar.
  el.addEventListener('mouseenter', () => hoverIn(el, app));
  el.addEventListener('mouseleave', hoverOut);
  el.addEventListener('pointerdown', () => {
    clearTimeout(hoverOpenTimer);
    closeFlyout();
  });
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation(); // the dock's own menu is for everything else
    if (document.body.classList.contains('editing')) return;
    showAppMenu(el, app);
  });
  return el;
}

// Makes sure there's exactly one bar tile per pinned app.
function ensureAppTiles() {
  const dock = document.getElementById('dock');
  const gear = document.getElementById('settings-btn');
  const want = new Set(config.pinned_apps.map(appId));
  dock.querySelectorAll('.widget-app[data-widget]').forEach((el) => {
    if (!want.has(el.dataset.widget)) el.remove();
  });
  for (const app of config.pinned_apps) {
    const id = appId(app);
    if (!dock.querySelector(`.widget-app[data-widget="${id}"]`)) {
      dock.insertBefore(makeAppTile(app), gear);
    }
  }
}

// Swap letter badges for real icons once they've loaded.
function refreshAppIcons() {
  document.querySelectorAll('.widget-app').forEach((el) => {
    const app = el._app;
    if (!app) return;
    const old = el.querySelector('.app-img, .app-glyph');
    if (old) el.replaceChild(makeAppIcon(app), old);
  });
}

// Open-but-unpinned apps are real bar items with ids like "run:<hash>", so
// they can be dragged anywhere, exactly like pinned ones. A newly opened app
// appears after the last app tile (like the Windows taskbar) and vanishes,
// along with its slot, when its window closes.
function runId(key) {
  return 'run:' + hashStr(key);
}

function addRunId(id) {
  if (config.widget_order.includes(id)) return;
  const on = (x) => config.enabled_widgets.includes(x);
  let at = -1;
  config.widget_order.forEach((x, i) => {
    if ((x.startsWith('app:') || x.startsWith('run:')) && on(x)) at = i;
  });
  if (at === -1) config.widget_order.forEach((x, i) => { if (on(x)) at = i; });
  config.widget_order.splice(at + 1, 0, id);
  config.enabled_widgets.push(id);
}

function removeRunId(id) {
  config.widget_order = config.widget_order.filter((x) => x !== id);
  config.enabled_widgets = config.enabled_widgets.filter((x) => x !== id);
}

function syncRunning() {
  const dock = document.getElementById('dock');
  const gear = document.getElementById('settings-btn');

  // Pinned tiles: line under the ones that have a window.
  dock.querySelectorAll('.widget-app[data-widget]').forEach((el) => {
    const app = el._app;
    if (!app) return;
    const wins = windowsFor(appKey(app));
    el.classList.toggle('running', wins.length > 0);
    el.classList.toggle('active', wins.some((w) => w.foreground && !w.minimized));
    el.title = wins.length > 1 ? `${app.name} (${wins.length} windows)` : app.name;
  });

  // Open apps that aren't pinned get a temporary tile.
  const pinnedKeys = new Set(config.pinned_apps.map(appKey).filter(Boolean));
  const groups = new Map();
  for (const w of openWindows) {
    const k = exeKey(w.exe);
    if (!k || pinnedKeys.has(k) || groups.has(k)) continue;
    groups.set(k, w.exe);
  }
  const extras = [...dock.querySelectorAll('.running-extra')];
  let layoutChanged = false;
  extras.forEach((el) => {
    if (!groups.has(el.dataset.key)) {
      removeRunId(el.dataset.widget);
      el.remove();
      layoutChanged = true;
    }
  });
  for (const [k, exe] of groups) {
    let el = extras.find((e) => e.dataset.key === k && e.isConnected);
    if (!el) {
      el = makeAppTile({ name: prettyName(exe), path: exe, icon_glyph: null }, true);
      el.dataset.key = k;
      el.dataset.widget = runId(k);
      dock.insertBefore(el, gear);
      addRunId(el.dataset.widget);
      layoutChanged = true;
      loadAppInfo([exe]).then(refreshAppIcons);
    }
    const wins = windowsFor(k);
    el.classList.add('running');
    el.classList.toggle('active', wins.some((w) => w.foreground && !w.minimized));
    el.title = wins.length > 1 ? `${el._app.name} (${wins.length} windows)` : el._app.name;
  }
  if (layoutChanged) applyWidgetLayout();
  refreshWindowFlyout();
}

let runBusy = false;
async function tickRunning() {
  if (runBusy) return;
  runBusy = true;
  try {
    openWindows = await invoke('list_windows');
    syncRunning();
  } catch (e) {
    // Leave the last known state in place.
  } finally {
    runBusy = false;
  }
}

async function onAppClick(app) {
  closeFlyout();
  if (justDragged || document.body.classList.contains('editing')) return;
  const wins = windowsFor(appKey(app));
  if (!wins.length) {
    invoke('launch_app', { path: app.path });
    setTimeout(tickRunning, 1200);
    return;
  }
  // One window: bring it forward, or minimize it if it's already in front.
  // Several: cycle through them.
  if (wins.length === 1) {
    const w = wins[0];
    if (w.foreground && !w.minimized) await invoke('minimize_window', { hwnd: w.hwnd });
    else await invoke('activate_window', { hwnd: w.hwnd });
  } else {
    const front = wins.findIndex((w) => w.foreground && !w.minimized);
    const next = wins[(front + 1) % wins.length]; // front === -1 -> the first one
    await invoke('activate_window', { hwnd: next.hwnd });
  }
  setTimeout(tickRunning, 250);
}

// ----- pin / unpin -----------------------------------------------------
function pinAppAt(name, path, index) {
  if (config.pinned_apps.some((a) => a.path === path)) return;
  const app = { name, path, icon_glyph: null };
  config.pinned_apps.push(app);
  const ids = barIds();
  const id = appId(app);
  if (index == null) {
    // Default spot: right after the last pinned app, else at the end.
    let at = ids.length;
    ids.forEach((x, i) => { if (x.startsWith('app:')) at = i + 1; });
    index = at;
  }
  ids.splice(index, 0, id);
  ensureAppTiles();
  setBar(ids);
  loadAppInfo([path]).then(() => {
    refreshAppIcons();
    syncRunning();
  });
  tickRunning();
  if (galleryOpen() && galleryView === 'apps') renderGalleryBody();
}

function unpinApp(path) {
  const id = appId({ path });
  config.pinned_apps = config.pinned_apps.filter((a) => a.path !== path);
  config.widget_order = config.widget_order.filter((x) => x !== id);
  setBar(barIds().filter((x) => x !== id));
  ensureAppTiles();
  syncRunning();
  if (galleryOpen() && galleryView === 'apps') renderGalleryBody();
}

function unpinById(id) {
  const app = config.pinned_apps.find((a) => appId(a) === id);
  if (app) unpinApp(app.path);
}

async function browseForApp() {
  const path = await invoke('pick_app');
  if (!path) return;
  pinAppAt(path.split(/[\\/]/).pop().replace(/\.(exe|lnk|app)$/i, ''), path);
}

// One-time clean-ups for configs saved by older builds.
function normalizeBar() {
  const appIds = config.pinned_apps.map(appId);

  // The old single "Apps" tile becomes one tile per pinned app, in place.
  if (config.widget_order.includes('pinned_apps')) {
    config.widget_order = config.widget_order.flatMap((x) => (x === 'pinned_apps' ? appIds : [x]));
    config.enabled_widgets = config.enabled_widgets.flatMap((x) => (x === 'pinned_apps' ? appIds : [x]));
  }
  config.enabled_widgets = config.enabled_widgets.filter((x) => x !== 'pinned_apps');
  config.widget_order = config.widget_order.filter((x) => x !== 'pinned_apps');

  // Every pinned app lives on the bar; drop ids for apps that no longer exist.
  for (const id of appIds) {
    if (!config.widget_order.includes(id)) config.widget_order.push(id);
    if (!config.enabled_widgets.includes(id)) config.enabled_widgets.push(id);
  }
  const keep = (x) => !x.startsWith('app:') || appIds.includes(x);
  config.widget_order = [...new Set(config.widget_order.filter(keep))];
  config.enabled_widgets = [...new Set(config.enabled_widgets.filter(keep))];
  config.widget_order = config.widget_order.filter((x) => !x.startsWith('run:'));
  config.enabled_widgets = config.enabled_widgets.filter((x) => !x.startsWith('run:'));

  // The Start button: switched on once, at the front, for existing users.
  try {
    if (!localStorage.getItem('centari_start_added')) {
      if (!config.enabled_widgets.includes('start')) config.enabled_widgets.push('start');
      config.widget_order = ['start', ...config.widget_order.filter((x) => x !== 'start')];
      localStorage.setItem('centari_start_added', '1');
    }
  } catch (e) {
    // Storage unavailable: skip the one-time nudge.
  }
  // System tray + quick settings: switched on once, at the right-hand end.
  try {
    if (!localStorage.getItem('centari_tray_added')) {
      const ids = ['tray', 'quick_settings'];
      for (const id of ids) {
        if (!config.enabled_widgets.includes(id)) config.enabled_widgets.push(id);
      }
      config.widget_order = [...config.widget_order.filter((x) => !ids.includes(x)), ...ids];
      localStorage.setItem('centari_tray_added', '1');
    }
  } catch (e) {
    // Storage unavailable: they can be added from the gallery instead.
  }
  saveConfigSoon();
}

// ----- right-click menu ------------------------------------------------
let ctxOpen = false;

function closeCtx() {
  if (!ctxOpen) return;
  ctxOpen = false;
  document.getElementById('ctx-menu').setAttribute('hidden', '');
  scheduleShrink();
}

// items: [label, action, {danger}] or null for a divider.
let ctxH = 230;

async function openCtxMenu(items, anchorX) {
  closeFlyout();
  const menu = document.getElementById('ctx-menu');
  menu.innerHTML = '';
  for (const item of items) {
    if (!item) {
      const sep = document.createElement('div');
      sep.className = 'ctx-sep';
      menu.appendChild(sep);
      continue;
    }
    const [label, action, opts] = item;
    const b = document.createElement('button');
    b.textContent = label;
    if (opts && opts.danger) b.className = 'danger';
    b.addEventListener('click', () => {
      closeCtx();
      action();
    });
    menu.appendChild(b);
  }
  // Show it only once the window has grown to fit: drawing it first and
  // resizing afterwards is what made the bar flash on right-click.
  const w0 = window.innerWidth;
  menu.style.visibility = 'hidden';
  menu.removeAttribute('hidden');
  ctxOpen = true;
  ctxH = Math.ceil(menu.offsetHeight) + 16;
  await resizeForPanels();
  if (!ctxOpen) return;
  // In floating mode the window grows around its centre, so shift with it.
  const ax = anchorX + (window.innerWidth - w0) / 2;
  menu.style.left = `${Math.max(6, Math.min(ax - 92, window.innerWidth - 194))}px`;
  menu.style.visibility = '';
}

// An open app that isn't pinned becomes a pinned one right where it is.
function pinRunning(tile, app) {
  const rid = tile.dataset.widget;
  const at = barIds().indexOf(rid);
  removeRunId(rid);
  pinAppAt(app.name, app.path, at < 0 ? undefined : at);
}

function showAppMenu(tile, app) {
  const wins = windowsFor(appKey(app));
  const extra = tile.classList.contains('running-extra');
  const pinned = config.pinned_apps.some((a) => a.path === app.path);
  const items = [
    [
      pinned ? 'Unpin from bar' : 'Pin to bar',
      () => (pinned ? unpinApp(app.path) : extra ? pinRunning(tile, app) : pinAppAt(app.name, app.path)),
    ],
    ['Open new window', () => invoke('launch_app', { path: app.path })],
  ];
  if (wins.length) {
    items.push([
      wins.length > 1 ? 'Close all windows' : 'Close window',
      () => {
        wins.forEach((w) => invoke('close_window', { hwnd: w.hwnd }));
        setTimeout(tickRunning, 600);
      },
    ]);
  }
  const r = tile.getBoundingClientRect();
  openCtxMenu(items, r.left + r.width / 2);
}

// Right-click anywhere else on the bar: the bar's own menu.
function setBarLocked(on) {
  config.bar_locked = on;
  saveConfigSoon();
  syncBadges();
  if (galleryOpen()) renderGallery();
}

function showBarMenu(e) {
  e.preventDefault();
  if (document.body.classList.contains('editing')) return;
  openCtxMenu(
    [
      ['Task Manager', () => invoke('open_task_manager')],
      ['Centari Bar settings', () => openGallery('settings')],
      [(config.bar_locked ? '✓ ' : '') + 'Lock the bar', () => setBarLocked(!config.bar_locked)],
      null,
      ['Close Centari Bar', () => invoke('quit_app'), { danger: true }],
    ],
    e.clientX
  );
}

document.getElementById('dock').addEventListener('contextmenu', showBarMenu);
// No browser menu (Back / Reload / Inspect) anywhere — except in text boxes,
// where Copy/Paste is useful.
document.addEventListener('contextmenu', (e) => {
  if (!e.target.closest('input, textarea')) e.preventDefault();
});

window.addEventListener('blur', () => {
  closeCtx();
  if (flyoutKind === 'tray') closeFlyout();
});
document.addEventListener('pointerdown', (e) => {
  if (ctxOpen && !e.target.closest('#ctx-menu')) closeCtx();
  if (flyoutOpen && !e.target.closest('#flyout, #tray-more')) closeFlyout();
});

// ---------------------------------------------------------------------
// Flyouts: a small popup above the bar. Two kinds share it:
//  * 'windows' — hover an open app and pick which of its windows to go to
//                (closes itself when the pointer leaves);
//  * 'tray'    — the system tray's hidden-icons grid (stays until dismissed).
// Like the right-click menu, an open flyout grows the dock window upward
// (resize_dock) so there is room to draw it; closing shrinks it back.
// ---------------------------------------------------------------------
let flyoutOpen = false;
let flyoutKind = null;
let flyoutAnchor = null;
let flyoutH = 0;
let flyoutW = 0;
let flyoutSeq = 0;
let flyoutCtx = null; // { tile, app } for the 'windows' kind
let hoverOpenTimer = null;
let hoverCloseTimer = null;

async function showFlyout(kind, anchor, build) {
  const seq = ++flyoutSeq;
  closeCtx();
  const el = $('flyout');
  el.innerHTML = '';
  build(el);
  el.style.visibility = 'hidden';
  el.removeAttribute('hidden');
  flyoutKind = kind;
  flyoutAnchor = anchor;
  flyoutOpen = true;
  $('tray-more').classList.toggle('open', kind === 'tray');
  flyoutH = Math.ceil(el.offsetHeight) + 16;
  flyoutW = Math.ceil(el.offsetWidth);
  await resizeForPanels();
  if (seq !== flyoutSeq) return; // closed or replaced while the window resized
  positionFlyout();
  el.style.visibility = '';
}

function positionFlyout() {
  if (!flyoutOpen || !flyoutAnchor || !flyoutAnchor.isConnected) return;
  const el = $('flyout');
  const r = flyoutAnchor.getBoundingClientRect();
  const w = el.offsetWidth;
  const left = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - 8));
  el.style.left = `${Math.round(left)}px`;
}

function closeFlyout() {
  clearTimeout(hoverOpenTimer);
  clearTimeout(hoverCloseTimer);
  flyoutSeq++;
  if (!flyoutOpen) return;
  flyoutOpen = false;
  flyoutKind = null;
  flyoutAnchor = null;
  flyoutCtx = null;
  $('flyout').setAttribute('hidden', '');
  $('tray-more').classList.remove('open');
  scheduleShrink();
}

// Re-draws an open flyout in place (no flicker); only touches the window if
// its size actually changed.
function rebuildFlyout(build) {
  const el = $('flyout');
  const h0 = el.offsetHeight;
  const w0 = el.offsetWidth;
  el.innerHTML = '';
  build(el);
  if (Math.abs(el.offsetHeight - h0) > 1 || Math.abs(el.offsetWidth - w0) > 1) {
    flyoutH = Math.ceil(el.offsetHeight) + 16;
    flyoutW = Math.ceil(el.offsetWidth);
    resizeForPanels().then(positionFlyout);
  } else {
    positionFlyout();
  }
}

function scheduleHoverClose() {
  clearTimeout(hoverCloseTimer);
  hoverCloseTimer = setTimeout(closeFlyout, 280);
}

$('flyout').addEventListener('mouseenter', () => clearTimeout(hoverCloseTimer));
$('flyout').addEventListener('mouseleave', () => {
  if (flyoutKind === 'windows') scheduleHoverClose();
});

// ----- hover: the windows of an app -------------------------------------
function hoverIn(tile, app) {
  if (document.body.classList.contains('editing') || drag) return;
  clearTimeout(hoverCloseTimer);
  clearTimeout(hoverOpenTimer);
  if (flyoutOpen && flyoutKind === 'tray') return; // the tray grid stays put
  hoverOpenTimer = setTimeout(() => openWindowFlyout(tile, app), flyoutOpen ? 120 : 380);
}

function hoverOut() {
  clearTimeout(hoverOpenTimer);
  if (flyoutKind === 'windows') scheduleHoverClose();
}

let winSig = '';
function windowSig(app) {
  return windowsFor(appKey(app))
    .map((w) => `${w.hwnd}|${w.title}|${w.minimized ? 1 : 0}|${w.foreground ? 1 : 0}`)
    .join('\n');
}

function openWindowFlyout(tile, app) {
  if (!tile.isConnected || !windowsFor(appKey(app)).length) return;
  flyoutCtx = { tile, app };
  winSig = windowSig(app);
  showFlyout('windows', tile, (el) => buildWindowRows(el, app));
}

function buildWindowRows(el, app) {
  const wins = windowsFor(appKey(app));
  const head = document.createElement('div');
  head.className = 'fly-head';
  head.textContent = wins.length > 1 ? `${app.name} — ${wins.length} windows` : app.name;
  el.appendChild(head);
  for (const w of wins) {
    const row = document.createElement('div');
    row.className = 'fly-row' + (w.foreground && !w.minimized ? ' front' : '');
    const ico = document.createElement('span');
    ico.className = 'fly-ico';
    ico.appendChild(makeAppIcon(app, 18));
    const title = document.createElement('span');
    title.className = 'fly-title' + (w.minimized ? ' min' : '');
    title.textContent = w.title || app.name;
    title.title = w.title || app.name;
    const x = document.createElement('button');
    x.className = 'fly-x';
    x.title = 'Close this window';
    x.textContent = '✕';
    x.addEventListener('click', (e) => {
      e.stopPropagation();
      invoke('close_window', { hwnd: w.hwnd });
      setTimeout(tickRunning, 500);
    });
    row.addEventListener('click', async () => {
      closeFlyout();
      await invoke('activate_window', { hwnd: w.hwnd });
      setTimeout(tickRunning, 250);
    });
    row.append(ico, title, x);
    el.appendChild(row);
  }
}

// Called after every window-list refresh while a 'windows' flyout is open.
function refreshWindowFlyout() {
  if (!flyoutOpen || flyoutKind !== 'windows' || !flyoutCtx) return;
  const { tile, app } = flyoutCtx;
  if (!tile.isConnected || !windowsFor(appKey(app)).length) {
    closeFlyout();
    return;
  }
  const sig = windowSig(app);
  if (sig === winSig) return;
  winSig = sig;
  rebuildFlyout((el) => buildWindowRows(el, app));
}

// ---------------------------------------------------------------------
// System tray. The list of apps with a tray icon (and which of them Windows
// itself pins to the taskbar corner) comes from tray.rs. Pinned ones sit in
// the widget; the rest are behind the ^ button. Clicking one brings the
// app's window forward, or starts it if it has no window (single-instance
// apps then just show their existing window).
// ---------------------------------------------------------------------
let trayApps = [];
let trayLoaded = false;
let traySig = '';

function trayKey(path) {
  return path.toLowerCase();
}

function trayPinned(a) {
  const k = trayKey(a.path);
  if (config.tray_pinned.includes(k)) return true;
  if (config.tray_hidden.includes(k)) return false;
  return !!config.tray_mirror && a.promoted;
}

// Pin/unpin by hand. If the result matches what Windows says anyway, the
// override is dropped again so the icon keeps following Windows.
function setTrayPinned(a, pin) {
  const k = trayKey(a.path);
  config.tray_pinned = config.tray_pinned.filter((x) => x !== k);
  config.tray_hidden = config.tray_hidden.filter((x) => x !== k);
  const windowsSays = !!config.tray_mirror && a.promoted;
  if (pin && !windowsSays) config.tray_pinned.push(k);
  if (!pin && windowsSays) config.tray_hidden.push(k);
  saveConfigSoon();
  traySig = '';
  renderTray();
}

function trayAppObj(a) {
  return { name: a.name, path: a.path, icon_glyph: null };
}

function renderTray() {
  const box = $('tray-icons');
  const sig = trayApps
    .map((a) => `${a.path}|${trayPinned(a) ? 1 : 0}|${appIcons[a.path] ? 1 : 0}`)
    .join('\n');
  if (sig === traySig) return;
  traySig = sig;
  box.innerHTML = '';
  for (const a of trayApps.filter(trayPinned)) {
    const b = document.createElement('button');
    b.className = 'tray-ico';
    b.title = a.name;
    b._tray = a;
    b.appendChild(makeAppIcon(trayAppObj(a), 20));
    box.appendChild(b);
  }
  if (flyoutOpen && flyoutKind === 'tray') rebuildFlyout(buildTrayGrid);
}

async function onTrayClick(a) {
  closeFlyout();
  const wins = windowsFor(exeKey(a.path));
  if (wins.length) await invoke('activate_window', { hwnd: wins[0].hwnd });
  else await invoke('launch_app', { path: a.path });
  setTimeout(tickRunning, 600);
}

function buildTrayGrid(el) {
  const hidden = trayApps.filter((a) => !trayPinned(a));
  if (!trayApps.length) {
    const n = document.createElement('div');
    n.className = 'fly-note';
    n.textContent = trayLoaded
      ? 'No tray icons found. This reads the tray list Windows 11 (22H2 and later) keeps; older Windows doesn’t expose one.'
      : 'Looking for tray icons…';
    el.appendChild(n);
    return;
  }
  if (!hidden.length) {
    const n = document.createElement('div');
    n.className = 'fly-note';
    n.textContent = 'No hidden icons — everything is pinned to the bar. Right-click a pinned icon to unpin it.';
    el.appendChild(n);
    return;
  }
  const head = document.createElement('div');
  head.className = 'fly-head';
  head.textContent = 'Hidden icons — click + to pin one to the bar';
  const grid = document.createElement('div');
  grid.className = 'tray-grid';
  for (const a of hidden) {
    const cell = document.createElement('button');
    cell.className = 'tray-cell';
    cell.title = a.name;
    cell.appendChild(makeAppIcon(trayAppObj(a), 24));
    const pin = document.createElement('span');
    pin.className = 'tray-pin';
    pin.textContent = '+';
    pin.title = 'Pin to the bar';
    pin.addEventListener('click', (e) => {
      e.stopPropagation();
      setTrayPinned(a, true);
    });
    cell.appendChild(pin);
    cell.addEventListener('click', () => onTrayClick(a));
    grid.appendChild(cell);
  }
  el.append(head, grid);
}

function toggleTrayFlyout() {
  if (flyoutOpen && flyoutKind === 'tray') {
    closeFlyout();
    return;
  }
  clearTimeout(hoverOpenTimer);
  showFlyout('tray', $('tray-more'), buildTrayGrid);
}

let trayBusy = false;
async function tickTray() {
  if (trayBusy || !config.enabled_widgets.includes('tray')) return;
  trayBusy = true;
  try {
    trayApps = await invoke('get_tray_apps');
    trayLoaded = true;
    await loadAppInfo(trayApps.map((a) => a.path));
  } catch (e) {
    // Keep the last known list.
  } finally {
    trayBusy = false;
  }
  renderTray();
}

$('tray-more').addEventListener('click', toggleTrayFlyout);
$('tray-icons').addEventListener('click', (e) => {
  const b = e.target.closest('.tray-ico');
  if (b) onTrayClick(b._tray);
});
$('tray-icons').addEventListener('contextmenu', (e) => {
  const b = e.target.closest('.tray-ico');
  if (!b) return;
  e.preventDefault();
  e.stopPropagation(); // not the bar's own menu
  if (document.body.classList.contains('editing')) return;
  const a = b._tray;
  openCtxMenu(
    [
      ['Open', () => onTrayClick(a)],
      ['Unpin from the bar', () => setTrayPinned(a, false)],
    ],
    e.clientX
  );
});

// Quick settings: the flyout on the right of the real taskbar (Wi-Fi,
// volume, brightness…). The real taskbar is hidden, so ask Windows for it.
$('qs-btn').addEventListener('click', () => {
  closeFlyout();
  invoke('open_quick_settings');
});

document.getElementById('start-btn').addEventListener('click', () => {
  invoke('open_start_menu');
});

// ---------------------------------------------------------------------
// Now playing — backed by get_now_playing (Windows' own media-session
// API, see src-tauri/src/media.rs). Falls back to the "Nothing playing"
// placeholder on any error or on a non-Windows build.
// ---------------------------------------------------------------------
const PLAY_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="#111"><path d="M8 5v14l11-7z"/></svg>';
const PAUSE_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="#111"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>';
let lastTrackKey = '';

// Art/title/artist/play-button are each duplicated across three widget
// layouts (full, mini, bar) that all show the same underlying track, so
// these helpers touch every element of a kind that exists on the bar.
function setPlayingArt(url) {
  document.querySelectorAll('.playing-art').forEach((art) => {
    const icon = art.querySelector('span');
    if (url) {
      art.style.background = `center / cover no-repeat url("${url}")`;
      if (icon) icon.style.display = 'none';
    } else {
      art.style.background = '';
      if (icon) icon.style.display = '';
    }
  });
}

function setPlayingText(title, artist) {
  ['playing-title', 'playing-bar-title'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.textContent = title;
  });
  ['playing-artist', 'playing-bar-artist'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.textContent = artist;
  });
}

function setPlayingIcons(glyph) {
  ['playing-icon', 'playing-mini-icon', 'playing-bar-icon'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.textContent = glyph;
  });
}

function setPlayButtons(isPlaying) {
  ['media-play', 'media-play-mini', 'media-play-bar'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.innerHTML = isPlaying ? PAUSE_SVG : PLAY_SVG;
  });
}

let npBusy = false;

async function tickNowPlaying() {
  if (npBusy) return;
  npBusy = true;
  try {
    const np = await invoke('get_now_playing');
    if (np) {
      setPlayingText(np.title, np.artist || ' ');
      setPlayingIcons('♪');
      // The play button shows what pressing it will do.
      setPlayButtons(np.is_playing);
      const key = `${np.title}|${np.artist}`;
      if (key !== lastTrackKey) {
        lastTrackKey = key;
        setPlayingArt(null); // clear the old cover until the new one arrives
      }
      if (np.art_changed && np.art) setPlayingArt(np.art);
    } else {
      setPlayingText('Nothing playing', 'Centari Bar');
      setPlayingIcons('♪');
      setPlayButtons(false);
      lastTrackKey = '';
      setPlayingArt(null);
    }
  } catch (e) {
    // Fail quietly — same pattern as the other polled widgets. (The backend
    // also answers "busy" here if the previous poll is still running.)
  } finally {
    npBusy = false;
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
// Recently opened / Recycle Bin — these are just `shell:` folder URIs,
// which `launch_app` already hands to the OS `start` command the same way
// it does any pinned app or regular path, so no backend change was needed
// for either button.
// ---------------------------------------------------------------------
document.getElementById('recent-files-btn').addEventListener('click', () => {
  invoke('launch_app', { path: 'shell:Recent' });
});
document.getElementById('recycle-bin-btn').addEventListener('click', () => {
  invoke('launch_app', { path: 'shell:RecycleBinFolder' });
});

// ---------------------------------------------------------------------
// Show desktop / Notifications / On-screen keyboard — thin wrappers
// around the Rust commands in power.rs.
// ---------------------------------------------------------------------
document.getElementById('show-desktop-btn').addEventListener('click', () => invoke('show_desktop'));
document.getElementById('notifications-btn').addEventListener('click', () => invoke('open_notifications'));
document.getElementById('osk-btn').addEventListener('click', () => invoke('open_osk'));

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

const afterMedia = () => setTimeout(tickNowPlaying, 700);
document.getElementById('media-prev').addEventListener('click', () => invoke('media_prev').then(afterMedia));
document.getElementById('media-play').addEventListener('click', () => invoke('media_play_pause').then(afterMedia));
document.getElementById('media-next').addEventListener('click', () => invoke('media_next').then(afterMedia));
document.getElementById('media-play-mini').addEventListener('click', () => invoke('media_play_pause').then(afterMedia));
document.getElementById('media-play-bar').addEventListener('click', () => invoke('media_play_pause').then(afterMedia));
document.getElementById('media-next-bar').addEventListener('click', () => invoke('media_next').then(afterMedia));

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
// Widget bar layout — which widgets are on the bar, and in what order.
// config.widget_order lists every widget; config.enabled_widgets says
// which of them are on the bar. barIds() is the visible subset, in order.
// ---------------------------------------------------------------------
const WIDGET_META = {
  clock:       { label: 'Clock',            cat: 'clocks' },
  world_clock: { label: 'World clock',      cat: 'clocks' },
  pomodoro:    { label: 'Pomodoro',         cat: 'productivity' },
  todo:        { label: 'To-do',            cat: 'productivity' },
  notes:       { label: 'Notes',            cat: 'productivity' },
  agenda:      { label: 'Calendar',         cat: 'productivity' },
  system:      { label: 'CPU / RAM',        cat: 'system' },
  battery:     { label: 'Battery',          cat: 'system' },
  disk:        { label: 'Storage',          cat: 'system' },
  network:     { label: 'Network',          cat: 'system' },
  cpu_temp:    { label: 'CPU temperature',  cat: 'system' },
  uptime:      { label: 'Uptime',           cat: 'system' },
  volume:      { label: 'Volume',           cat: 'system' },
  power:       { label: 'Power',            cat: 'system' },
  tray:        { label: 'System tray',      cat: 'system' },
  quick_settings: { label: 'Quick settings', cat: 'system' },
  start:       { label: 'Start button',     cat: 'apps' },
  search:      { label: 'Search',           cat: 'apps' },
  screenshot:  { label: 'Screenshot',       cat: 'apps' },
  clipboard:   { label: 'Clipboard',        cat: 'apps' },
  now_playing: { label: 'Now playing',      cat: 'media' },
  now_playing_mini: { label: 'Now playing (mini)', cat: 'media' },
  now_playing_bar:  { label: 'Now playing (bar)',  cat: 'media' },
  weather:     { label: 'Weather',          cat: 'weather' },
  weather_details:  { label: 'Weather details',     cat: 'weather' },
  weather_hourly:   { label: 'Hourly forecast',      cat: 'weather' },
  weather_sunrise:  { label: 'Sunrise & sunset',     cat: 'weather' },
  weather_forecast: { label: 'Today & forecast',     cat: 'weather' },
  day_progress:   { label: 'Day progress',   cat: 'productivity' },
  month_progress: { label: 'Month progress', cat: 'productivity' },
  year_progress:  { label: 'Year progress',  cat: 'productivity' },
  recent_files: { label: 'Recently opened', cat: 'apps' },
  recycle_bin:  { label: 'Recycle Bin',     cat: 'apps' },
  show_desktop: { label: 'Show desktop',    cat: 'system' },
  notifications:{ label: 'Notifications',  cat: 'system' },
  osk:          { label: 'On-screen keyboard', cat: 'system' },
  top_cpu: { label: 'Top CPU',  cat: 'system' },
  top_ram: { label: 'Top RAM',  cat: 'system' },
};

// [id, label, sidebar glyph, glyph colour]
const CATS = [
  ['all',          'All Widgets',   '▦', '#2f7cf6'],
  ['clocks',       'Clocks',        '◷', '#7b8cff'],
  ['productivity', 'Productivity',  '✔', '#34c759'],
  ['system',       'System',        '◉', '#32ade6'],
  ['apps',         'Apps & Files',  '▣', '#ff9f0a'],
  ['media',        'Media & Audio', '♪', '#ff5e7a'],
  ['weather',      'Weather',       '☀', '#e6b400'],
];

function barIds() {
  return config.widget_order.filter((id) => config.enabled_widgets.includes(id));
}

// Replaces the bar with `ids` (in that order); everything else stays in
// widget_order after them, so nothing is ever lost from the gallery.
function setBar(ids) {
  config.enabled_widgets = [...ids];
  config.widget_order = [...ids, ...config.widget_order.filter((id) => !ids.includes(id))];
  applyWidgetLayout();
  saveConfigSoon();
}

function applyWidgetLayout() {
  config.widget_order.forEach((id, index) => {
    const el = document.querySelector(`#dock .widget[data-widget="${id}"]`);
    if (!el) return;
    // Spaced out by 100 so the drag marker and the temporary "running app"
    // tiles can sit in the gaps between two widgets.
    el.style.order = index * 100;
    el.style.display = config.enabled_widgets.includes(id) ? '' : 'none';
  });
  syncBadges();
}

// While the gallery is open the bar is in "edit mode": tiles can be
// dragged, and each gets a red − badge to take it off the bar.
function syncBadges() {
  const editing = document.body.classList.contains('editing');
  document.querySelectorAll('#dock .widget[data-widget]').forEach((w) => {
    let badge = w.querySelector(':scope > .rm-badge');
    if (editing && !config.bar_locked && !w.dataset.widget.startsWith('run:') &&
        config.enabled_widgets.includes(w.dataset.widget)) {
      if (!badge) {
        badge = document.createElement('button');
        badge.className = 'rm-badge';
        badge.textContent = '−';
        badge.title = 'Remove from bar';
        badge.addEventListener('click', (e) => {
          e.stopPropagation();
          const wid = w.dataset.widget;
          if (wid.startsWith('app:')) unpinById(wid);
          else setBar(barIds().filter((x) => x !== wid));
          if (galleryOpen()) renderGalleryBody();
        });
        w.appendChild(badge);
      }
    } else if (badge) {
      badge.remove();
    }
  });
}

// A static copy of a live widget (ids stripped), used for gallery
// previews and the drag ghost. Because it's cloned from the real thing it
// shows real data.
function cloneWidget(id) {
  if (id.startsWith('newapp:')) {
    const a = (scannedApps || []).find((x) => x.path === id.slice(7));
    return a ? makeAppTile({ name: a.name, path: a.path, icon_glyph: null }, true) : null;
  }
  const src = document.querySelector(`#dock .widget[data-widget="${id}"]`);
  if (!src) return null;
  const c = src.cloneNode(true);
  c.removeAttribute('id');
  c.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
  c.querySelectorAll('.rm-badge').forEach((n) => n.remove());
  c.classList.remove('drag-src');
  c.style.order = '';
  c.style.display = '';
  return c;
}

// ---------------------------------------------------------------------
// Drag and drop (pointer events, so it works the same in WebView2 as
// anywhere else). Sources: gallery cards and bar tiles. Targets: the bar
// (insert/reorder at the pointer) and the gallery (drop a bar tile there
// to remove it).
// ---------------------------------------------------------------------
let drag = null;
let justDragged = false;

function startDragWatch(e, id, from, srcEl) {
  if (e.button !== 0 || config.bar_locked) return;
  const sx = e.clientX;
  const sy = e.clientY;
  const move = (ev) => {
    if (!drag && Math.hypot(ev.clientX - sx, ev.clientY - sy) > 6) beginDrag(ev, id, from, srcEl);
    if (drag) updateDrag(ev);
  };
  const up = (ev) => {
    document.removeEventListener('pointermove', move);
    document.removeEventListener('pointerup', up);
    document.removeEventListener('pointercancel', up);
    if (drag) endDrag(ev);
  };
  document.addEventListener('pointermove', move);
  document.addEventListener('pointerup', up);
  document.addEventListener('pointercancel', up);
}

function beginDrag(ev, id, from, srcEl) {
  const clone = cloneWidget(id);
  if (!clone) return;
  const ghost = document.createElement('div');
  ghost.className = 'drag-ghost';
  ghost.appendChild(clone);
  document.body.appendChild(ghost);
  if (from === 'bar') srcEl.classList.add('drag-src');
  document.body.classList.add('dragging');
  try {
    srcEl.setPointerCapture(ev.pointerId); // keep receiving moves outside the window
  } catch (err) {
    // Not fatal: dragging still works while the cursor stays inside.
  }
  drag = { id, from, ghost, srcEl, mode: null, idx: 0 };
}

function updateDrag(ev) {
  const g = drag.ghost;
  g.style.transform = `translate(${ev.clientX - g.offsetWidth / 2}px, ${ev.clientY - g.offsetHeight / 2}px) scale(1.04)`;

  const dock = $('dock').getBoundingClientRect();
  const gal = $('gallery').getBoundingClientRect();
  const inRect = (r, pad = 0) =>
    ev.clientX > r.left - pad && ev.clientX < r.right + pad &&
    ev.clientY > r.top - pad && ev.clientY < r.bottom + pad;

  $('gallery').classList.remove('drop-remove');
  if (inRect(dock, 8)) {
    drag.mode = 'bar';
    const others = barIds().filter((x) => x !== drag.id);
    let idx = others.findIndex((o) => {
      const el = document.querySelector(`#dock .widget[data-widget="${o}"]`);
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.left + r.width / 2 > ev.clientX;
    });
    if (idx === -1) idx = others.length;
    drag.idx = idx;

    let marker = $('dock').querySelector('.drop-marker');
    if (!marker) {
      marker = document.createElement('div');
      marker.className = 'drop-marker';
      $('dock').appendChild(marker);
    }
    const orderOf = (id) => config.widget_order.indexOf(id) * 100;
    marker.style.order = idx > 0 ? orderOf(others[idx - 1]) + 1 : others.length ? orderOf(others[0]) - 1 : 0;
  } else {
    $('dock').querySelector('.drop-marker')?.remove();
    if (galleryOpen() && inRect(gal)) {
      drag.mode = 'gallery';
      if (drag.from === 'bar') $('gallery').classList.add('drop-remove');
    } else {
      drag.mode = null;
    }
  }
}

function endDrag() {
  const { id, from, ghost, srcEl, mode, idx } = drag;
  if (mode === 'bar') {
    if (id.startsWith('newapp:')) {
      // An installed app dropped on the bar: pin it right there.
      const a = (scannedApps || []).find((x) => x.path === id.slice(7));
      if (a) pinAppAt(a.name, a.path, idx);
    } else {
      const others = barIds().filter((x) => x !== id);
      others.splice(idx, 0, id);
      setBar(others);
    }
  } else if (mode === 'gallery' && from === 'bar') {
    if (id.startsWith('app:')) unpinById(id);
    else if (!id.startsWith('run:')) setBar(barIds().filter((x) => x !== id)); // open apps can't be "removed"
  }
  ghost.remove();
  srcEl.classList.remove('drag-src');
  $('dock').querySelector('.drop-marker')?.remove();
  $('gallery').classList.remove('drop-remove');
  document.body.classList.remove('dragging');
  drag = null;
  justDragged = true;
  setTimeout(() => { justDragged = false; }, 0);
  if (galleryOpen()) renderGalleryBody();
}

// App tiles (pinned or just open) can be dragged at any time, like the real
// taskbar; other widgets only while the gallery is open ("edit mode").
$('dock').addEventListener('pointerdown', (e) => {
  if (e.target.closest('.rm-badge')) return;
  const w = e.target.closest('.widget[data-widget]');
  if (!w) return;
  if (document.body.classList.contains('editing') || w.classList.contains('widget-app')) {
    startDragWatch(e, w.dataset.widget, 'bar', w);
  }
});

// ---------------------------------------------------------------------
// The gallery window: widget cards, installed apps, settings.
// ---------------------------------------------------------------------
let galleryView = 'widgets'; // 'widgets' | 'apps' | 'settings'
let galleryCat = 'all';
let gallerySearch = '';
let previewTimer = null;
const GALLERY_H = 548;

function galleryOpen() {
  return !$('gallery').hidden;
}

async function openGallery(view) {
  document.querySelectorAll('.panel').forEach((p) => p.setAttribute('hidden', ''));
  if (view) galleryView = view;
  $('gallery').removeAttribute('hidden');
  document.body.classList.add('editing');
  syncBadges();
  renderGallery();
  clearInterval(previewTimer);
  previewTimer = setInterval(refreshPreviews, 1000);
  await resizeForPanels();
}

async function closeGallery() {
  if (!galleryOpen()) return;
  $('gallery').setAttribute('hidden', '');
  document.body.classList.remove('editing');
  clearInterval(previewTimer);
  syncBadges();
  await resizeForPanels();
}

async function toggleGallery(view) {
  if (galleryOpen() && (!view || view === galleryView)) await closeGallery();
  else await openGallery(view);
}

function renderGallery() {
  renderNav();
  renderGalleryBody();
}

function renderNav() {
  const nav = $('g-nav');
  nav.innerHTML = '';
  const add = (label, glyph, color, active, onClick) => {
    const b = document.createElement('button');
    b.className = 'g-nav-item' + (active ? ' active' : '');
    const ico = document.createElement('span');
    ico.className = 'g-ico';
    ico.textContent = glyph;
    ico.style.color = active ? '#fff' : color;
    const t = document.createElement('span');
    t.textContent = label;
    b.append(ico, t);
    b.addEventListener('click', onClick);
    nav.appendChild(b);
  };
  for (const [id, label, glyph, color] of CATS) {
    add(label, glyph, color, galleryView === 'widgets' && galleryCat === id, () => {
      galleryView = 'widgets';
      galleryCat = id;
      renderGallery();
    });
  }
  const sep = document.createElement('div');
  sep.className = 'g-nav-sep';
  nav.appendChild(sep);
  add('Apps', '▤', '#ff9f0a', galleryView === 'apps', () => { galleryView = 'apps'; renderGallery(); });
  add('Settings', '⚙', '#8e8e93', galleryView === 'settings', () => { galleryView = 'settings'; renderGallery(); });
}

function renderGalleryBody() {
  const body = $('g-body');
  const scroll = body.scrollTop;
  body.innerHTML = '';

  const title =
    galleryView === 'apps' ? 'Apps' :
    galleryView === 'settings' ? 'Settings' :
    CATS.find((c) => c[0] === galleryCat)[1];
  $('g-title').textContent = title;
  $('g-count').textContent = Object.keys(WIDGET_META).length;
  $('g-count').hidden = galleryView !== 'widgets';
  $('g-inbar').textContent = `${barIds().filter((x) => !x.startsWith('run:')).length} in bar`;
  $('g-inbar').hidden = galleryView !== 'widgets';
  $('g-hint').hidden = galleryView !== 'widgets';
  $('g-hint').textContent = config.bar_locked
    ? 'The bar is locked. Right-click the bar and choose Lock the bar again to unlock it and make changes.'
    : 'Drag widgets onto the bar, drag them around to reorder, or drag them back here to remove.';

  if (galleryView === 'widgets') renderWidgetsView(body);
  else if (galleryView === 'apps') renderAppsView(body);
  else renderSettingsView(body);
  body.scrollTop = scroll;
}

function makeCard(id, inBar) {
  const card = document.createElement('div');
  card.className = 'gcard' + (inBar ? ' inbar' : '');
  card.dataset.id = id;
  const prev = document.createElement('div');
  prev.className = 'gprev';
  const c = cloneWidget(id);
  if (c) prev.appendChild(c);
  if (inBar) {
    const chk = document.createElement('span');
    chk.className = 'gcheck';
    chk.textContent = '✓';
    prev.appendChild(chk);
  }
  const label = document.createElement('div');
  label.className = 'glabel';
  label.textContent = WIDGET_META[id].label;
  card.append(prev, label);
  card.addEventListener('pointerdown', (e) => startDragWatch(e, id, 'gallery', card));
  card.addEventListener('click', () => {
    if (justDragged || config.bar_locked) return;
    const ids = barIds();
    setBar(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
    renderGalleryBody();
  });
  return card;
}

function renderWidgetsView(body) {
  const q = gallerySearch.trim().toLowerCase();
  const inBar = new Set(barIds());
  let any = false;
  for (const [catId, catLabel, glyph, color] of CATS.slice(1)) {
    if (galleryCat !== 'all' && galleryCat !== catId) continue;
    const ids = Object.keys(WIDGET_META).filter(
      (id) => WIDGET_META[id].cat === catId && WIDGET_META[id].label.toLowerCase().includes(q)
    );
    if (!ids.length) continue;
    any = true;
    const h = document.createElement('div');
    h.className = 'g-cat';
    const gl = document.createElement('span');
    gl.textContent = glyph;
    gl.style.color = color;
    h.append(gl, document.createTextNode(' ' + catLabel));
    const grid = document.createElement('div');
    grid.className = 'g-grid';
    ids.forEach((id) => grid.appendChild(makeCard(id, inBar.has(id))));
    body.append(h, grid);
  }
  if (!any) {
    const none = document.createElement('div');
    none.className = 'g-empty';
    none.textContent = 'No widgets match your search.';
    body.appendChild(none);
  }
}

function refreshPreviews() {
  if (drag || galleryView !== 'widgets') return;
  document.querySelectorAll('#g-body .gcard').forEach((card) => {
    const prev = card.querySelector('.gprev');
    const old = prev.querySelector('.widget');
    const fresh = cloneWidget(card.dataset.id);
    if (old && fresh) prev.replaceChild(fresh, old);
  });
}

// ----- Apps view -----------------------------------------------------
let scannedApps = null;

function section(title) {
  const s = document.createElement('div');
  s.className = 'g-section';
  if (title) {
    const t = document.createElement('div');
    t.className = 'g-sec-title';
    t.textContent = title;
    s.appendChild(t);
  }
  return s;
}

function renderAppsView(body) {
  const pinned = section('Pinned to the bar');
  const hint = document.createElement('div');
  hint.className = 'g-note-line';
  hint.textContent = 'Drag an app from the list below onto the bar to pin it where you drop it. Drag a tile off the bar into this window, or use its − badge, to unpin.';
  pinned.appendChild(hint);
  if (!config.pinned_apps.length) {
    const none = document.createElement('div');
    none.className = 'g-empty';
    none.textContent = 'Nothing pinned yet — drag one in from below.';
    pinned.appendChild(none);
  }
  const pg = document.createElement('div');
  pg.className = 'pinned-grid';
  for (const app of config.pinned_apps) {
    const row = document.createElement('div');
    row.className = 'app-card';
    const ic = document.createElement('span');
    ic.className = 'ac-icon';
    ic.appendChild(makeAppIcon(app, 30));
    const name = document.createElement('span');
    name.className = 'ac-name';
    name.textContent = app.name;
    const rm = document.createElement('button');
    rm.className = 'ac-remove';
    rm.textContent = '✕';
    rm.title = 'Unpin';
    rm.addEventListener('click', () => unpinApp(app.path));
    row.append(ic, name, rm);
    pg.appendChild(row);
  }
  pinned.appendChild(pg);

  const add = section('Add an app');
  const controls = document.createElement('div');
  controls.className = 'g-controls';
  const filter = document.createElement('input');
  filter.type = 'text';
  filter.id = 'app-filter';
  filter.className = 'settings-input';
  filter.placeholder = 'Search installed apps…';
  filter.autocomplete = 'off';
  filter.addEventListener('input', renderAppsList);
  const browse = document.createElement('button');
  browse.className = 'g-btn';
  browse.textContent = 'Browse for a file…';
  browse.addEventListener('click', browseForApp);
  controls.append(filter, browse);
  const list = document.createElement('div');
  list.id = 'app-list';
  list.className = 'app-list';
  add.append(controls, list);

  body.append(pinned, add);
  renderAppsList();
  ensureScan();
}

function renderAppsList() {
  const list = $('app-list');
  if (!list) return;
  list.innerHTML = '';
  if (!scannedApps) {
    list.innerHTML = '<div class="g-empty">Scanning installed apps…</div>';
    return;
  }
  const q = ($('app-filter')?.value || '').trim().toLowerCase();
  const pinned = new Set(config.pinned_apps.map((a) => a.path));
  const matches = scannedApps.filter((a) => a.name.toLowerCase().includes(q));
  if (!matches.length) {
    list.innerHTML = '<div class="g-empty">No apps found.</div>';
    return;
  }
  for (const app of matches) {
    const row = document.createElement('div');
    row.className = 'app-card pickable' + (pinned.has(app.path) ? ' pinned' : '');
    row.dataset.path = app.path;
    const ic = document.createElement('span');
    ic.className = 'ac-icon';
    ic.appendChild(makeAppIcon(app, 30));
    const name = document.createElement('span');
    name.className = 'ac-name';
    name.textContent = app.name;
    const state = document.createElement('span');
    state.className = 'ac-state';
    state.textContent = pinned.has(app.path) ? 'Pinned ✓' : '+ Pin';
    row.append(ic, name, state);
    if (!pinned.has(app.path)) {
      // Drag onto the bar to pin it exactly where you drop it, or click to
      // pin it next to the other apps.
      row.addEventListener('pointerdown', (e) => startDragWatch(e, 'newapp:' + app.path, 'gallery', row));
      row.addEventListener('click', () => {
        if (justDragged || config.bar_locked) return;
        pinAppAt(app.name, app.path);
        renderAppsList();
      });
    }
    list.appendChild(row);
  }
}

// Scan the Start Menu once, then fetch icons for those apps in the
// background in small batches (cached on disk, so later runs are instant).
async function ensureScan() {
  if (scannedApps) return;
  try {
    scannedApps = await invoke('scan_apps');
  } catch (e) {
    scannedApps = [];
  }
  renderAppsList();
  for (let i = 0; i < scannedApps.length; i += 16) {
    await loadAppInfo(scannedApps.slice(i, i + 16).map((a) => a.path));
    if (galleryOpen() && galleryView === 'apps') updateAppListIcons();
  }
}

function updateAppListIcons() {
  document.querySelectorAll('#app-list .app-card[data-path]').forEach((row) => {
    const path = row.dataset.path;
    if (!appIcons[path]) return;
    const app = scannedApps.find((a) => a.path === path);
    if (app) row.querySelector('.ac-icon').replaceChildren(makeAppIcon(app, 30));
  });
}

// ----- Settings view ---------------------------------------------------
function seg(options, get, set) {
  const wrap = document.createElement('div');
  wrap.className = 'seg';
  const render = () => {
    wrap.innerHTML = '';
    for (const [value, label] of options) {
      const b = document.createElement('button');
      b.className = 'seg-btn' + (get() === value ? ' active' : '');
      b.textContent = label;
      b.addEventListener('click', () => { set(value); render(); });
      wrap.appendChild(b);
    }
  };
  render();
  return wrap;
}

function settingRow(label, control) {
  const r = document.createElement('div');
  r.className = 'g-row';
  const l = document.createElement('span');
  l.textContent = label;
  r.append(l, control);
  return r;
}

// Words people actually type -> the IANA zone they mean.
const TZ_ALIASES = {
  uk: 'Europe/London', britain: 'Europe/London', england: 'Europe/London', gmt: 'Europe/London', bst: 'Europe/London',
  utc: 'UTC', cet: 'Europe/Paris', eet: 'Europe/Athens',
  est: 'America/New_York', edt: 'America/New_York', eastern: 'America/New_York', 'new york': 'America/New_York',
  cst: 'America/Chicago', central: 'America/Chicago',
  mst: 'America/Denver', mountain: 'America/Denver',
  pst: 'America/Los_Angeles', pdt: 'America/Los_Angeles', pacific: 'America/Los_Angeles', california: 'America/Los_Angeles',
  ist: 'Asia/Kolkata', india: 'Asia/Kolkata', jst: 'Asia/Tokyo', japan: 'Asia/Tokyo',
  aest: 'Australia/Sydney', australia: 'Australia/Sydney', nz: 'Pacific/Auckland',
  china: 'Asia/Shanghai', korea: 'Asia/Seoul', uae: 'Asia/Dubai', dubai: 'Asia/Dubai',
};

function allTimezones() {
  let list = [];
  try {
    list = Intl.supportedValuesOf('timeZone');
  } catch (e) {
    list = [];
  }
  if (!list.includes('UTC')) list = ['UTC', ...list];
  return list;
}

// Search-as-you-type timezone chooser. Picking a row (or pressing Enter on a
// valid name) applies it at once and saves; anything it can't understand
// shows a message instead of quietly reverting like the old text box did.
function buildTzPicker(onPick) {
  const wrap = document.createElement('div');
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'settings-input';
  input.placeholder = 'Search a city, country or zone — e.g. London, Tokyo, EST';
  const msg = document.createElement('div');
  msg.className = 'g-note-line';
  const list = document.createElement('div');
  list.className = 'app-list';
  list.style.maxHeight = '170px';
  list.style.overflowY = 'auto';
  wrap.append(input, msg, list);

  const zones = allTimezones();
  const apply = (tz) => {
    config.world_clock_mode = 'manual';
    config.world_clock_tz = tz;
    saveConfigNow();
    tickClock();
    onPick();
  };

  const matches = (q) => {
    q = q.trim().toLowerCase();
    if (!q) return [];
    const out = [];
    const alias = TZ_ALIASES[q];
    if (alias) out.push(alias);
    const needle = q.replace(/\s+/g, '_');
    for (const z of zones) {
      if (z.toLowerCase().includes(needle) && !out.includes(z)) out.push(z);
      if (out.length >= 40) break;
    }
    return out;
  };

  const render = () => {
    list.innerHTML = '';
    msg.textContent = '';
    const q = input.value;
    if (!q.trim()) return;
    const found = matches(q);
    if (!found.length) {
      msg.textContent = `No timezone matches “${q.trim()}”. Try a big city nearby, e.g. “Paris”.`;
      return;
    }
    for (const z of found) {
      const row = document.createElement('div');
      row.className = 'app-card pickable';
      let now = '';
      try {
        now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZone: z });
      } catch (e) {
        continue;
      }
      row.innerHTML = '<span class="ac-name"></span><span class="ac-state"></span>';
      row.querySelector('.ac-name').textContent = z.replace(/_/g, ' ');
      row.querySelector('.ac-state').textContent = now;
      row.addEventListener('click', () => apply(z));
      list.appendChild(row);
    }
  };

  input.addEventListener('input', render);
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const found = matches(input.value);
    if (found.length) apply(found[0]);
    else msg.textContent = `“${input.value.trim()}” isn't a timezone I recognise.`;
  });
  return wrap;
}

const STYLE_NAMES = [
  ['glass', 'Glass'], ['ios_glass', 'iOS Glass'], ['ios_dark', 'iOS Dark'], ['midnight', 'Midnight'], ['black', 'Black'], ['white', 'White'],
];

function renderSettingsView(body) {
  // Appearance
  const look = section('Appearance');
  const sw = document.createElement('div');
  sw.className = 'style-swatches';
  for (const [id, label] of STYLE_NAMES) {
    const b = document.createElement('button');
    b.className = 'swatch' + (config.dock_style === id ? ' active' : '');
    b.dataset.style = id;
    b.innerHTML = '<i></i>';
    b.append(label);
    b.addEventListener('click', () => {
      config.dock_style = id;
      applyDockLook();
      saveConfigSoon();
      sw.querySelectorAll('.swatch').forEach((x) => x.classList.toggle('active', x === b));
    });
    sw.appendChild(b);
  }
  look.appendChild(sw);
  look.appendChild(settingRow('Shape', seg(
    [['pill', 'Pill'], ['full', 'Full width']],
    () => config.dock_shape,
    (v) => { config.dock_shape = v; applyDockLook(); saveConfigSoon(); }
  )));
  look.appendChild(settingRow('Position', seg(
    [['bottom', 'Bottom'], ['top', 'Top']],
    () => config.dock_edge,
    (v) => setDockEdge(v)
  )));

  // Taskbar mode
  const tb = section('Taskbar');
  tb.appendChild(settingRow('Mode', seg(
    [['replace', 'Replace taskbar'], ['floating', 'Floating']],
    () => config.taskbar_mode,
    (v) => setTaskbarMode(v)
  )));
  const modeNote = document.createElement('div');
  modeNote.className = 'g-note-line';
  modeNote.textContent =
    'Replace: the bar takes the taskbar\'s place and apps stop above it. ' +
    'Floating: the taskbar is gone, apps fill the whole screen and the pill floats over them (always a pill).';
  tb.appendChild(modeNote);
  const lock = document.createElement('input');
  lock.type = 'checkbox';
  lock.className = 'switch';
  lock.checked = !!config.bar_locked;
  lock.addEventListener('change', () => setBarLocked(lock.checked));
  tb.appendChild(settingRow('Lock the bar (no dragging or removing tiles)', lock));

  // Weather
  const wx = section('Weather');
  const status = document.createElement('div');
  status.className = 'g-note-line';
  const updateStatus = () => {
    status.textContent = config.weather_loc
      ? `Using ${config.weather_loc.name} (chosen by you)`
      : weatherLoc
        ? `Automatic — detected ${weatherLoc.name}`
        : 'Automatic — detecting your location…';
  };
  updateStatus();
  const controls = document.createElement('div');
  controls.className = 'g-controls';
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'settings-input';
  input.placeholder = 'Search for a city…';
  const auto = document.createElement('button');
  auto.className = 'g-btn';
  auto.textContent = 'Use automatic';
  controls.append(input, auto);
  const results = document.createElement('div');
  results.className = 'app-list';
  let timer = null;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 2) { results.innerHTML = ''; return; }
    timer = setTimeout(async () => {
      try {
        const found = await searchCity(q);
        results.innerHTML = found.length ? '' : '<div class="g-empty">No matches.</div>';
        for (const r of found) {
          const row = document.createElement('div');
          row.className = 'app-card pickable';
          row.innerHTML = '<span class="ac-name"></span><span class="ac-state">Use</span>';
          row.querySelector('.ac-name').textContent = r.label;
          row.addEventListener('click', async () => {
            config.weather_loc = { name: r.name, lat: r.lat, lon: r.lon, timezone: isValidTz(r.timezone) ? r.timezone : null };
            saveConfigSoon();
            results.innerHTML = '';
            input.value = '';
            await refreshWeather(true);
            updateStatus();
          });
          results.appendChild(row);
        }
      } catch (e) {
        results.innerHTML = '<div class="g-empty">Search failed — check your connection.</div>';
      }
    }, 300);
  });
  auto.addEventListener('click', async () => {
    config.weather_loc = null;
    localStorage.removeItem(LOC_KEY);
    saveConfigSoon();
    status.textContent = 'Automatic — detecting your location…';
    await refreshWeather(true);
    updateStatus();
  });
  wx.append(status, controls, results);

  // World clock
  const wc = section('World clock');
  const wcStatus = document.createElement('div');
  wcStatus.className = 'g-note-line';
  const pickerBox = document.createElement('div');

  const updateWcStatus = () => {
    const z = worldClockZone();
    if (config.world_clock_mode === 'manual') {
      wcStatus.textContent = isValidTz(config.world_clock_tz)
        ? `Forced to ${config.world_clock_tz}. Nothing changes it until you switch back to Auto.`
        : 'Pick a timezone below.';
    } else {
      wcStatus.textContent = z
        ? `Automatic — showing ${z.label} (${z.tz}), from your location.`
        : 'Automatic — waiting for your location…';
    }
  };

  const renderPicker = () => {
    pickerBox.innerHTML = '';
    if (config.world_clock_mode !== 'manual') return;
    pickerBox.appendChild(buildTzPicker(() => { updateWcStatus(); renderPicker(); }));
  };

  wc.appendChild(settingRow('Mode', seg(
    [['auto', 'Auto (my location)'], ['manual', 'Force a timezone']],
    () => config.world_clock_mode,
    (v) => {
      config.world_clock_mode = v;
      saveConfigNow();
      tickClock();
      updateWcStatus();
      renderPicker();
    }
  )));
  wc.append(wcStatus, pickerBox);
  updateWcStatus();
  renderPicker();

  // System tray
  const tr = section('System tray');
  const mirror = document.createElement('input');
  mirror.type = 'checkbox';
  mirror.className = 'switch';
  mirror.checked = !!config.tray_mirror;
  mirror.addEventListener('change', () => {
    config.tray_mirror = mirror.checked;
    saveConfigNow();
    traySig = '';
    renderTray();
  });
  tr.appendChild(settingRow('Mirror the icons Windows pins to its taskbar corner', mirror));
  const trNote = document.createElement('div');
  trNote.className = 'g-note-line';
  trNote.textContent =
    'Icons you pin or unpin by hand always win over Windows. Right-click a tray icon on the bar to unpin it; ' +
    'use the ^ button to see and pin the rest. Needs Windows 11 22H2 or later.';
  tr.appendChild(trNote);
  const trReset = document.createElement('button');
  trReset.className = 'g-btn';
  trReset.textContent = 'Reset my tray pins';
  trReset.addEventListener('click', () => {
    config.tray_pinned = [];
    config.tray_hidden = [];
    saveConfigNow();
    traySig = '';
    renderTray();
  });
  tr.appendChild(trReset);

  body.append(look, tb, wx, wc, tr);
}

$('g-search-input').addEventListener('input', (e) => {
  gallerySearch = e.target.value;
  galleryView = 'widgets';
  renderGallery();
});
$('g-close').addEventListener('click', closeGallery);
$('settings-btn').addEventListener('click', () => toggleGallery());

// ---------------------------------------------------------------------
// Small panels (to-do / notes / agenda / clipboard). The window grows
// taller to make room, then shrinks back, keeping whichever edge
// (top/bottom) it's docked to fixed. Resizing happens in Rust
// (resize_dock in main.rs).
// ---------------------------------------------------------------------
async function openPanel(id) {
  if (galleryOpen()) {
    $('gallery').setAttribute('hidden', '');
    document.body.classList.remove('editing');
    clearInterval(previewTimer);
    syncBadges();
  }
  for (const other of document.querySelectorAll('.panel')) {
    if (other.id !== id) other.setAttribute('hidden', '');
  }
  $(id).removeAttribute('hidden');
  await resizeForPanels();
}

async function togglePanel(id) {
  const panel = $(id);
  if (panel.hasAttribute('hidden')) {
    await openPanel(id);
  } else {
    panel.setAttribute('hidden', '');
    await resizeForPanels();
  }
}

// In floating mode the window is only as wide as the pill (so the empty
// strip beside it never blocks clicks on apps underneath); it widens while
// the gallery or a panel is open.
function wantedWindowWidth(anyPanel) {
  if (config.taskbar_mode !== 'floating') return 0;
  const d = $('dock');
  const content = Math.ceil(d.scrollWidth + (d.offsetWidth - d.clientWidth)) + 16;
  const open = galleryOpen() ? 1000 : anyPanel ? 440 : ctxOpen ? 260 : flyoutOpen ? flyoutW + 24 : 0;
  return Math.max(content, open);
}

// Closing a menu/flyout used to resize the (transparent) window straight
// away. A click on an app tile closes the hover flyout on pointer-down and
// then often opens the right-click menu a moment later, so the window was
// resized twice in a row (shrink, then grow) and every resize of a
// transparent WebView2 window flashes. The panel is hidden instantly, but
// the window shrink is now deferred and cancelled if something opens again
// straight after, so a click causes at most one resize, usually none.
let shrinkTimer = null;
function scheduleShrink() {
  clearTimeout(shrinkTimer);
  shrinkTimer = setTimeout(resizeForPanels, 180);
}

async function resizeForPanels() {
  clearTimeout(shrinkTimer);
  const anyPanel = !!document.querySelector('.panel:not([hidden])');
  const height = galleryOpen() ? GALLERY_H + 16 : anyPanel ? 360 : ctxOpen ? ctxH : flyoutOpen ? flyoutH : 0;
  try {
    await invoke('resize_dock', {
      panelHeightLogical: height,
      edge: config.dock_edge,
      widthLogical: wantedWindowWidth(anyPanel),
    });
  } catch (e) {
    console.error('resize_dock failed', e);
  }
}

// Keep the floating window's width in step with the pill as widgets are
// added, removed or change size.
let lastPillWidth = 0;
let pillTimer = null;
new ResizeObserver(() => {
  if (config.taskbar_mode !== 'floating') return;
  clearTimeout(pillTimer);
  pillTimer = setTimeout(() => {
    const d = $('dock');
    const w = d.scrollWidth + (d.offsetWidth - d.clientWidth);
    if (Math.abs(w - lastPillWidth) > 2) {
      lastPillWidth = w;
      resizeForPanels();
    }
  }, 80);
}).observe($('dock'));

for (const btn of document.querySelectorAll('[data-close]')) {
  btn.addEventListener('click', (e) => togglePanel(e.target.dataset.close));
}

// Click on the empty transparent area, or press Esc, to dismiss.
async function dismissAll() {
  closeCtx();
  closeFlyout();
  document.querySelectorAll('.panel').forEach((p) => p.setAttribute('hidden', ''));
  if (galleryOpen()) {
    $('gallery').setAttribute('hidden', '');
    document.body.classList.remove('editing');
    clearInterval(previewTimer);
    syncBadges();
  }
  await resizeForPanels();
}
document.addEventListener('pointerdown', (e) => {
  if (e.target === document.body || e.target === document.documentElement) dismissAll();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !drag) dismissAll();
});

// ---------------------------------------------------------------------
// Dock look: five styles + pill/full-width, as body classes (the CSS does
// the rest), saved in config.
// ---------------------------------------------------------------------
const DOCK_STYLES = ['glass', 'ios_glass', 'ios_dark', 'midnight', 'black', 'white'];

function applyDockLook() {
  for (const st of DOCK_STYLES) document.body.classList.toggle(`style-${st}`, config.dock_style === st);
  // Floating mode is always a pill — a full-width strip would block clicks
  // on the apps it's meant to float over.
  const pill = config.taskbar_mode === 'floating' || config.dock_shape !== 'full';
  document.body.classList.toggle('shape-pill', pill);
  document.body.classList.toggle('shape-full', !pill);
  // Replace mode fits inside the taskbar's own height, which is shorter, so
  // everything scales down a little.
  document.body.classList.toggle('compact', DOCK_HEIGHT < 64);
}

function applyDockHeight(h) {
  if (h > 0) DOCK_HEIGHT = Math.round(h);
  document.documentElement.style.setProperty('--dock-h', `${DOCK_HEIGHT}px`);
  document.documentElement.style.setProperty('--dock-offset', `${DOCK_HEIGHT}px`);
  applyDockLook();
}

async function setTaskbarMode(mode) {
  config.taskbar_mode = mode;
  config.replace_taskbar = true;
  saveConfigSoon();
  try {
    applyDockHeight(await invoke('set_taskbar_mode', { mode }));
  } catch (e) {
    console.error('set_taskbar_mode failed', e);
  }
  lastPillWidth = 0;
  await resizeForPanels();
}

async function setDockEdge(edge) {
  config.dock_edge = edge;
  document.body.classList.toggle('dock-top', edge === 'top');
  saveConfigSoon();
  await resizeForPanels(); // repositions using the new edge immediately
}

// ---------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------
(async function init() {
  await loadConfig();

  // The base height Rust sized this window to.
  try {
    DOCK_HEIGHT = Math.round(await invoke('get_dock_height')) || DOCK_HEIGHT;
  } catch (e) {
    // Keep the fallback.
  }
  document.documentElement.style.setProperty('--dock-h', `${DOCK_HEIGHT}px`);
  document.documentElement.style.setProperty('--dock-offset', `${DOCK_HEIGHT}px`);

  document.body.classList.toggle('dock-top', config.dock_edge === 'top');
  $('notes-area').value = config.notes;

  normalizeBar();
  ensureAppTiles();
  applyDockLook();
  applyWidgetLayout();
  // Floating mode: shrink the window to the pill once layout has settled.
  setTimeout(resizeForPanels, 300);
  renderTodoList();
  renderTodoCount();
  renderPomo();

  // Icons arrive a moment later (first run extracts them; after that
  // they come straight from the on-disk cache).
  loadAppInfo(config.pinned_apps.map((a) => a.path)).then(() => {
    refreshAppIcons();
    tickRunning();
  });
  setInterval(tickRunning, 1500);

  tickClock();
  setInterval(tickClock, 1000);

  tickSystem();
  setInterval(tickSystem, 2000);

  refreshWeather();
  setInterval(() => refreshWeather(), 30 * 60 * 1000);

  tickNowPlaying();
  setInterval(tickNowPlaying, 2000);

  tickTray();
  setInterval(tickTray, 5000);

  renderAgenda();
  setInterval(renderAgenda, 60 * 1000);
})();

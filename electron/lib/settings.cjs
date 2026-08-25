const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const FILE = () => path.join(app.getPath('userData'), 'settings.json');

const SETTINGS_VERSION = 4;

const DEFAULTS = {
  version: SETTINGS_VERSION,

  // Where captures are written and how they are named.
  saveFolder: path.join(app.getPath('pictures'), 'NanoCapture'),
  fileNamePattern: '%Y-%M-%D_%h-%m-%s',
  imageFormat: 'png', // png | jpg | webp
  jpegQuality: 92,

  // After-capture pipeline, ShareX style. Runs top to bottom.
  afterCapture: {
    // Off by default: a capture goes straight to the clipboard and disk, and
    // the overlay's edit button opens the editor when it is actually wanted.
    openEditor: false,
    copyToClipboard: true,
    saveToFile: true,
    showNotification: true,
    playSound: true,
  },

  // Accent colour follows the one chosen in Windows unless overridden.
  appearance: {
    useSystemAccent: true,
    accentColor: '#4cc2ff',
  },

  // Region selector behaviour.
  region: {
    showMagnifier: true,
    showCrosshair: true,
    showInfo: true,
    detectWindows: true,
    // false = adjust the selection with handles and confirm, ShareX style
    confirmOnRelease: false,
    dimOpacity: 0.45,
    accentColor: '#4cc2ff',
  },

  // Editor defaults.
  editor: {
    strokeColor: '#ff3b30',
    fillColor: 'rgba(0,0,0,0)',
    strokeWidth: 4,
    fontSize: 28,
    fontFamily: 'Segoe UI',
    pixelateSize: 12,
    blurRadius: 12,
    shadow: true,
  },

  hotkeys: {
    captureRegion: 'PrintScreen',
    captureFullscreen: 'Ctrl+PrintScreen',
    captureActiveWindow: 'Alt+PrintScreen',
    captureLastRegion: 'Ctrl+Shift+PrintScreen',
  },

  general: {
    startMinimized: false,
    launchOnStartup: false,
    closeToTray: true,
    historyLimit: 200,
  },
};

let cache = null;

function deepMerge(base, patch) {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return patch;
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const [key, value] of Object.entries(patch)) {
    out[key] =
      value && typeof value === 'object' && !Array.isArray(value) && base && typeof base[key] === 'object'
        ? deepMerge(base[key], value)
        : value;
  }
  return out;
}

// Settings written by an older build keep their old shape, so bump them
// forward rather than silently running with stale defaults. The version has to
// come from the file itself: merging the defaults in first would supply the
// current version and make every file look up to date.
function migrate(loaded, fileVersion) {
  if (fileVersion >= SETTINGS_VERSION) return loaded;
  const next = structuredClone(loaded);
  next.version = SETTINGS_VERSION;
  // v2: PrintScreen now means "region", and the selection is adjustable.
  if (fileVersion < 2) {
    next.hotkeys = { ...next.hotkeys, ...structuredClone(DEFAULTS.hotkeys) };
    next.region = { ...next.region, confirmOnRelease: false };
  }
  // v3: the editor is opened on demand from the overlay, not on every capture.
  if (fileVersion < 3) {
    next.afterCapture = { ...next.afterCapture, openEditor: false };
  }
  // v4: captures confirm themselves with a toast and a sound.
  if (fileVersion < 4) {
    next.afterCapture = { ...next.afterCapture, showNotification: true, playSound: true };
    next.appearance = structuredClone(DEFAULTS.appearance);
  }
  return next;
}

function load() {
  if (cache) return cache;
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(FILE(), 'utf8'));
  } catch {
    cache = structuredClone(DEFAULTS);
    return cache;
  }
  const loaded = deepMerge(DEFAULTS, parsed);
  const migrated = migrate(loaded, parsed.version ?? 1);
  cache = migrated;
  if (migrated !== loaded) save({});
  return cache;
}

function save(patch) {
  cache = deepMerge(load(), patch);
  try {
    fs.mkdirSync(path.dirname(FILE()), { recursive: true });
    fs.writeFileSync(FILE(), JSON.stringify(cache, null, 2));
  } catch (err) {
    console.error('[settings] write failed', err);
  }
  return cache;
}

function reset() {
  cache = structuredClone(DEFAULTS);
  save({});
  return cache;
}

module.exports = { load, save, reset, DEFAULTS };

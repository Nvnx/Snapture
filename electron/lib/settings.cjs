const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { createWriter } = require('./store.cjs');

const FILE = () => path.join(app.getPath('userData'), 'settings.json');

const SETTINGS_VERSION = 5;

const DEFAULTS = {
  version: SETTINGS_VERSION,

  // Where captures are written and how they are named.
  saveFolder: path.join(app.getPath('pictures'), 'Snapture'),
  fileNamePattern: '%Y-%M-%D_%h-%m-%s',
  imageFormat: 'png', // png | jpg | webp
  jpegQuality: 92,
  // 100 is lossless, but Chromium's lossless encoder is a quick one and its
  // files came out up to three and a half times the size of the PNG on our own
  // example captures. Around 90 is where WebP earns its place: 37-66% of the
  // PNG on the same four.
  webpQuality: 90,

  // After-capture pipeline, ShareX style. Runs top to bottom.
  afterCapture: {
    // Off by default: a capture goes straight to the clipboard and disk, and
    // the overlay's edit button opens the editor when it is actually wanted.
    openEditor: false,
    copyToClipboard: true,
    saveToFile: true,
    showNotification: true,
    playSound: true,
    // Reads the capture before it goes anywhere and covers what looks like a
    // secret - email addresses, API keys, card numbers and the like. Costs the
    // OCR pass up front (about 0.7s), so it is off unless asked for.
    autoRedact: false,
    // Sends the capture to the destination chosen under Uploading, and puts the
    // link on the clipboard in place of the picture.
    upload: false,
  },

  // How long a timed capture counts down before it is taken.
  delaySeconds: 3,

  // Screen recording. MP4 is recorded by Chromium itself; GIF is encoded by
  // the app, frame by frame, on a worker thread. Neither needs ffmpeg.
  recording: {
    format: 'mp4', // mp4 | gif
    fps: 30,
    gifFps: 15,
    // GIFs wider than this are scaled down: a full-width 4K GIF is hundreds of
    // megabytes and nothing will play it.
    gifMaxWidth: 1280,
    // Puts the file itself on the clipboard, so it pastes into a chat as a file.
    copyFile: true,
    // Opens the trimmer when a recording stops, to cut its start and end
    // or crop it before it is saved. The bar's scissors button does it for one recording.
    trim: false,
    // Drawn into the recording itself, not on the screen. Clicks and keys need
    // the input helper (inputwatch.cjs) while recording.
    showClicks: false,
    // off | shortcuts | all. Shortcuts never shows text being typed.
    showKeys: 'off',
    webcam: false,
    webcamCorner: 'bottom-right', // top-left | top-right | bottom-left | bottom-right
    webcamSize: 'medium', // small | medium | large
  },

  // Where uploads go. 'none', a built-in host, or the id of an imported ShareX
  // custom uploader (.sxcu). The imported uploaders themselves are kept apart,
  // encrypted: see the uploader store in uploader.cjs.
  upload: {
    destination: 'none',
    copyLink: true,
  },

  // Accent colour follows the one chosen in Windows unless overridden.
  appearance: {
    useSystemAccent: true,
    accentColor: '#4cc2ff',
  },

  // Region selector behaviour.
  region: {
    showMagnifier: true,
    magnifierShape: 'square', // square | circle
    showCrosshair: true,
    showInfo: true,
    // Drops the words from the selection's buttons; hovering still names them.
    iconButtons: false,
    detectWindows: true,
    // false = adjust the selection with handles and confirm, ShareX style
    confirmOnRelease: false,
    // Keep the screen-capture streams open for half a minute after a capture,
    // so a run of captures is instant. They are never held open while the app
    // is idle: that cost most of a CPU core. Off closes them the moment each
    // capture ends, and every capture is then taken by the capture helper: a
    // few tens of milliseconds, where an open stream takes one or two.
    instantCapture: true,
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
    // The backdrop the editor can put behind a capture: padding, a background,
    // rounded corners and a shadow. Remembered between captures.
    frame: {
      enabled: false,
      background: 'ocean',
      padding: 56,
      radius: 12,
      shadow: true,
    },
  },

  hotkeys: {
    captureRegion: 'PrintScreen',
    captureFullscreen: 'Ctrl+PrintScreen',
    captureAllMonitors: '',
    captureActiveWindow: 'Alt+PrintScreen',
    captureLastRegion: 'Ctrl+Shift+PrintScreen',
    scrollCapture: '',
    delayedCapture: '',
  },

  general: {
    startMinimized: false,
    launchOnStartup: false,
    closeToTray: true,
    historyLimit: 200,
    // Read the text out of every capture in the background, so the library can
    // be searched by what was on screen.
    indexText: true,
    // Look for a new release on GitHub at start-up and every few hours.
    checkForUpdates: true,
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
  // v5: scrolling capture and the timer bring hotkeys of their own.
  // Merging in the defaults supplies them; this only says the file has seen them.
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

const writer = createWriter(FILE, () => JSON.stringify(cache, null, 2), 'settings');

function save(patch) {
  cache = deepMerge(load(), patch);
  writer.save();
  return cache;
}

function reset() {
  cache = structuredClone(DEFAULTS);
  save({});
  return cache;
}

module.exports = { load, save, reset, DEFAULTS };

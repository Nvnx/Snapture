const { BrowserWindow, screen } = require('electron');
const path = require('node:path');
const capture = require('./capture.cjs');

const DEV_URL = process.env.NANOCAPTURE_DEV_URL;
const PRELOAD = path.join(__dirname, '..', 'preload.cjs');

function pageURL(page) {
  return DEV_URL ? `${DEV_URL}/${page}/index.html` : `file://${path.join(__dirname, '..', '..', 'dist', page, 'index.html')}`;
}

const refs = { main: null, region: null, editors: new Set() };

// Renderer errors are otherwise invisible once the app is packaged.
function attachLogging(win, label) {
  win.webContents.on('console-message', (...args) => {
    const detail = typeof args[0] === 'object' && args[0] && 'message' in args[0]
      ? args[0]
      : { level: args[1], message: args[2], lineNumber: args[3], sourceId: args[4] };
    const level = String(detail.level ?? '');
    if (level !== 'error' && level !== 3 && level !== 'warning' && level !== 2) return;
    console.error(`[${label}] ${detail.message} (${detail.sourceId ?? '?'}:${detail.lineNumber ?? 0})`);
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    console.error(`[${label}] renderer gone:`, details.reason);
  });
  win.webContents.on('did-fail-load', (_event, code, description) => {
    console.error(`[${label}] load failed ${code}: ${description}`);
  });
}

function baseWebPreferences() {
  return {
    preload: PRELOAD,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: false,
    spellcheck: false,
  };
}

function createMainWindow({ show = true } = {}) {
  if (refs.main && !refs.main.isDestroyed()) {
    if (show) {
      refs.main.show();
      refs.main.focus();
    }
    return refs.main;
  }

  const win = new BrowserWindow({
    width: 1060,
    height: 720,
    minWidth: 760,
    minHeight: 520,
    show: false,
    frame: false,
    backgroundColor: '#16181c',
    icon: path.join(__dirname, '..', 'icon.png'),
    webPreferences: baseWebPreferences(),
  });

  attachLogging(win, 'main');
  win.loadURL(pageURL('main'));
  win.once('ready-to-show', () => {
    if (show) win.show();
  });
  win.on('closed', () => {
    refs.main = null;
  });

  refs.main = win;
  return win;
}

// One frameless window stretched across every monitor. It paints the frozen
// screenshot itself, so no transparency or click-through tricks are needed.
//
// The window is built once at startup and then hidden between captures:
// creating it and loading the page on demand added a visible few hundred
// milliseconds before the overlay showed up.
function ensureRegionWindow() {
  if (refs.region && !refs.region.isDestroyed()) return refs.region;

  const bounds = capture.virtualBounds();
  const win = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    frame: false,
    show: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    enableLargerThanScreen: true,
    backgroundColor: '#000000',
    alwaysOnTop: true,
    webPreferences: baseWebPreferences(),
  });

  win.setAlwaysOnTop(true, 'screen-saver');
  attachLogging(win, 'region');
  // A capture fired moments after launch must not be dropped because the page
  // has not finished loading yet.
  // Listeners are attached before loadURL so the load cannot finish first.
  win.whenLoaded = new Promise((resolve) => {
    win.webContents.once('did-finish-load', resolve);
    win.webContents.once('did-fail-load', resolve);
  });
  win.loadURL(pageURL('region'));
  win.on('closed', () => {
    if (refs.region === win) refs.region = null;
  });

  refs.region = win;
  return win;
}

function showRegionWindow() {
  const win = ensureRegionWindow();
  if (win.isDestroyed()) return null;
  // Monitors may have been added, removed or rearranged since last time.
  win.setBounds(capture.virtualBounds());
  win.setAlwaysOnTop(true, 'screen-saver');
  win.show();
  win.focus();
  return win;
}

function hideRegionWindow() {
  const win = refs.region;
  if (win && !win.isDestroyed() && win.isVisible()) win.hide();
}

function createEditorWindow() {
  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);

  const win = new BrowserWindow({
    // Provisional only: the renderer measures the picture and asks to be
    // resized around it before the window is ever shown.
    width: Math.min(900, display.workArea.width),
    height: Math.min(640, display.workArea.height),
    show: false,
    frame: false,
    backgroundColor: '#0e1013',
    icon: path.join(__dirname, '..', 'icon.png'),
    webPreferences: baseWebPreferences(),
  });

  attachLogging(win, 'editor');
  win.loadURL(pageURL('editor'));

  // Safety net: show it anyway if the fit request never arrives.
  const fallback = setTimeout(() => {
    if (!win.isDestroyed() && !win.isVisible()) {
      win.center();
      win.show();
      win.focus();
    }
  }, 2500);

  win.on('closed', () => {
    clearTimeout(fallback);
    refs.editors.delete(win);
  });

  refs.editors.add(win);
  return win;
}

module.exports = {
  refs,
  createMainWindow,
  ensureRegionWindow,
  showRegionWindow,
  hideRegionWindow,
  createEditorWindow,
  pageURL,
};

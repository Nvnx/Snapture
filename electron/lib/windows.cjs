const { BrowserWindow, screen } = require('electron');
const path = require('node:path');
const capture = require('./capture.cjs');

const DEV_URL = process.env.SNAPTURE_DEV_URL;
const PRELOAD = path.join(__dirname, '..', 'preload.cjs');

function pageURL(page) {
  return DEV_URL ? `${DEV_URL}/${page}/index.html` : `file://${path.join(__dirname, '..', '..', 'dist', page, 'index.html')}`;
}

const refs = { main: null, region: null, editors: new Set(), pins: new Set() };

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

// Every window is sandboxed except the region overlay. Its preload starts the
// capture helper itself (see lib/grab-client.cjs) so a monitor's pixels go from
// the helper straight into its canvas; that needs child_process, which a
// sandboxed preload does not get. The overlay loads only the app's own pages
// and still runs with context isolation and no Node in the page itself.
function baseWebPreferences({ sandbox = true } = {}) {
  return {
    preload: PRELOAD,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox,
    spellcheck: false,
    // Keeps the compiled scripts from the first load on, not the third.
    v8CacheOptions: 'bypassHeatCheck',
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
// The window is built once at startup and then parked between captures:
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
    // The overlay holds live screen-capture streams while hidden; Chromium
    // throttles hidden windows hard enough to stall them.
    webPreferences: { ...baseWebPreferences({ sandbox: false }), backgroundThrottling: false },
  });

  win.setAlwaysOnTop(true, 'screen-saver');
  // Keeps the overlay out of screen captures entirely (WDA_EXCLUDEFROMCAPTURE),
  // which is what lets it be shown before every monitor has been frozen: a
  // capturer opened while the overlay is up still sees the desktop underneath it
  // rather than our own dim. Verified on this setup - an unprotected window is
  // captured in full, a protected one does not appear at all.
  win.setContentProtection(true);
  attachLogging(win, 'region');
  // A capture fired moments after launch must not be dropped because the page
  // has not finished loading yet.
  // Listeners are attached before loadURL so the load cannot finish first.
  // Death counts as settled: a window that dies mid-load would otherwise leave
  // every caller awaiting this promise stuck for the life of the app.
  win.whenLoaded = new Promise((resolve) => {
    win.webContents.once('did-finish-load', resolve);
    win.webContents.once('did-fail-load', resolve);
    win.webContents.once('render-process-gone', resolve);
    win.once('closed', resolve);
  });
  win.loadURL(pageURL('region'));
  win.on('closed', () => {
    if (refs.region === win) refs.region = null;
  });
  // A dead overlay renderer would otherwise take every future capture with it:
  // the window object survives, so nothing rebuilds it, and whoever was waiting
  // on it waits forever. Drop it and let the next caller build a fresh one.
  win.webContents.on('render-process-gone', () => {
    if (refs.region === win) refs.region = null;
    if (!win.isDestroyed()) win.destroy();
    onRegionLost();
  });
  win.webContents.once('did-finish-load', () => {
    if (win.isDestroyed()) return;
    win.setBounds({ ...capture.virtualBounds(), ...PARKED });
    win.showInactive();
  });

  refs.region = win;
  return win;
}

// Between captures the overlay waits off every monitor rather than hidden.
// Showing a hidden window wakes Chromium's compositor, which took 90-200ms after
// an idle spell, and a window that spans the desktop is clipped to one monitor
// when it is created, so the first capture of every launch also paid ~240ms to
// resize it. Parked, it is already composited at full size: the overlay paints
// the frozen picture out of sight and is then moved into place, whole.
const PARKED = { x: -32000, y: -32000 };
let regionUp = false;

// Set by the capture flow, which owns the in-progress state that has to be
// unwound. Kept as a hook so windows.cjs does not have to require flow.cjs and
// close the loop between them.
let onRegionLost = () => {};
function whenRegionLost(handler) {
  onRegionLost = handler;
}

function showRegionWindow() {
  const win = ensureRegionWindow();
  if (win.isDestroyed()) return null;
  // Also picks up monitors added, removed or rearranged since it was parked.
  win.setBounds(capture.virtualBounds());
  win.setAlwaysOnTop(true, 'screen-saver');
  win.show();
  win.focus();
  regionUp = true;
  return win;
}

// Hiding is what hands the keyboard back to the window the user was in; being
// moved away would leave it with the overlay, out of sight.
function hideRegionWindow() {
  const win = refs.region;
  if (!regionUp || !win || win.isDestroyed()) return;
  regionUp = false;
  win.setPosition(PARKED.x, PARKED.y);
  win.hide();
  win.showInactive();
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

  const sendMax = () => win.webContents.send('win:maximize-changed', win.isMaximized());
  win.on('maximize', sendMax);
  win.on('unmaximize', sendMax);

  win.on('closed', () => {
    clearTimeout(fallback);
    refs.editors.delete(win);
  });

  refs.editors.add(win);
  return win;
}

// A capture floated over everything else, ShareX's "pin to screen". `bounds`
// is where it goes in DIPs - for a region, exactly where it was taken from, so
// it seems to freeze in place. Frameless and borderless: the picture is the
// window, and the page draws the outline and handles the dragging itself.
function createPinWindow(bounds) {
  const win = new BrowserWindow({
    ...bounds,
    show: false,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: true,
    // Windows otherwise refuses to place a window smaller than its own minimum.
    minWidth: 16,
    minHeight: 16,
    backgroundColor: '#000000',
    icon: path.join(__dirname, '..', 'icon.png'),
    webPreferences: baseWebPreferences(),
  });
  // Above ordinary always-on-top windows, but under the capture overlay, which
  // sits at 'screen-saver'.
  win.setAlwaysOnTop(true, 'pop-up-menu');
  attachLogging(win, 'pin');
  win.loadURL(pageURL('pin'));
  win.once('ready-to-show', () => {
    if (win.isDestroyed()) return;
    // Bounds again: Windows may have nudged a window that was created partly
    // off the work area.
    win.setBounds(bounds);
    win.show();
  });
  win.on('closed', () => refs.pins.delete(win));
  refs.pins.add(win);
  return win;
}

module.exports = {
  refs,
  createPinWindow,
  createMainWindow,
  ensureRegionWindow,
  whenRegionLost,
  showRegionWindow,
  hideRegionWindow,
  createEditorWindow,
  pageURL,
  baseWebPreferences,
  attachLogging,
};

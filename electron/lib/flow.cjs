const { screen } = require('electron');
const capture = require('./capture.cjs');
const winapi = require('./winapi.cjs');
const settings = require('./settings.cjs');
const tasks = require('./tasks.cjs');
const windows = require('./windows.cjs');
const theme = require('./theme.cjs');

// Editor payloads are handed over on request instead of through the URL,
// because a screenshot is far too large for one.
const payloads = new Map();
let lastRegion = null;
let busy = false;
// Windows we hid to take the shot, to be restored once it is done.
let hiddenForCapture = [];

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function setPayload(win, data) {
  payloads.set(win.webContents.id, data);
  win.on('closed', () => payloads.delete(win.webContents.id));
}

function getPayload(webContentsId) {
  return payloads.get(webContentsId) ?? null;
}

async function hideOwnWindows() {
  const hidden = [];
  const main = windows.refs.main;
  if (main && !main.isDestroyed() && main.isVisible()) {
    main.hide();
    hidden.push(main);
  }
  for (const editor of windows.refs.editors) {
    if (!editor.isDestroyed() && editor.isVisible()) {
      editor.hide();
      hidden.push(editor);
    }
  }
  if (hidden.length) await delay(140);
  return hidden;
}

function restoreWindows(hidden) {
  for (const win of hidden) {
    if (!win.isDestroyed()) win.show();
  }
}

/* ------------------------------------------------------- region overlay */

// Warm the overlay window and the window list at startup so the first capture
// is as quick as the tenth.
function warmUp() {
  windows.ensureRegionWindow();
  winapi.refreshWindows().catch(() => {});
}

async function startRegionCapture() {
  if (busy) return null;
  busy = true;
  hiddenForCapture = await hideOwnWindows();

  try {
    const cfg = settings.load();
    const win = windows.ensureRegionWindow();
    const [displays] = await Promise.all([capture.grabDisplays(), win.whenLoaded]);

    // Serve the cached window list right away; a fresh one is pushed in as
    // soon as PowerShell comes back, which takes about half a second.
    const known = cfg.region.detectWindows ? winapi.cachedWindows() : [];

    win.webContents.send('region:begin', {
      displays: displays.map((d) => ({
        id: d.id,
        bounds: d.bounds,
        scaleFactor: d.scaleFactor,
        ...capture.toTransfer(d.image),
      })),
      windows: known,
      // The overlay draws with the same accent as the rest of the app.
      settings: { ...cfg.region, accentColor: theme.accent() },
      cursor: screen.getCursorScreenPoint(),
      virtualBounds: capture.virtualBounds(),
    });

    if (cfg.region.detectWindows) {
      winapi
        .refreshWindows()
        .then((rows) => {
          if (!win.isDestroyed() && busy) win.webContents.send('region:windows', rows);
        })
        .catch(() => {});
    }
    return { opened: 'region' };
  } catch (err) {
    console.error('[flow] region capture failed', err);
    tasks.notify('NanoCapture', `Capture failed: ${err.message}`);
    endRegionCapture();
    return null;
  }
}

// The renderer tells us when it has painted, so the overlay never flashes up
// empty or half-drawn.
function regionReady() {
  if (!busy) return;
  windows.showRegionWindow();
}

function endRegionCapture() {
  windows.hideRegionWindow();
  busy = false;
  const hidden = hiddenForCapture;
  hiddenForCapture = [];
  restoreWindows(hidden);
}

async function finishFromRegion({ dataURL, rect, openEditor }) {
  if (rect) lastRegion = rect;
  endRegionCapture();
  if (!dataURL) return null;
  // `openEditor` is the overlay's edit button asking for the editor on this one
  // capture; without it the stored preference decides.
  return deliver(tasks.imageFromDataURL(dataURL), { source: 'region', rect }, { openEditor });
}

function cancelRegion() {
  endRegionCapture();
}

/* ------------------------------------------------------ direct captures */

async function captureFullscreen() {
  return runDirectCapture(async () => {
    const shot = await capture.captureFullscreen();
    return { image: shot.image, meta: { source: 'fullscreen' } };
  });
}

async function captureActiveWindow() {
  // The window list is read before we hide ourselves, so the foreground window
  // is still the one the user was looking at.
  const target = await winapi.activeWindow();
  return runDirectCapture(async () => {
    if (!target) {
      const shot = await capture.captureFullscreen();
      return { image: shot.image, meta: { source: 'fullscreen' } };
    }
    const rect = { x: target.x, y: target.y, width: target.width, height: target.height };
    lastRegion = rect;
    const shot = await capture.captureRect(rect);
    return { image: shot.image, meta: { source: 'window', rect, title: target.title } };
  });
}

async function captureLastRegion() {
  if (!lastRegion) return startRegionCapture();
  return runDirectCapture(async () => {
    const shot = await capture.captureRect(lastRegion);
    return { image: shot.image, meta: { source: 'region', rect: lastRegion } };
  });
}

// Shared shape for the captures that need no overlay: hide our own windows,
// grab, put them back, then run the after-capture pipeline.
async function runDirectCapture(grab) {
  if (busy) return null;
  busy = true;
  let hidden = [];
  try {
    hidden = await hideOwnWindows();
    const { image, meta } = await grab();
    restoreWindows(hidden);
    hidden = [];
    return await deliver(image, meta);
  } catch (err) {
    console.error('[flow] capture failed', err);
    tasks.notify('NanoCapture', `Capture failed: ${err.message}`);
    return null;
  } finally {
    restoreWindows(hidden);
    busy = false;
  }
}

/* --------------------------------------------------------- the pipeline */

// A capture is committed the moment it is taken: clipboard, disk and history
// all happen up front, so nothing is lost by closing the editor. Opening the
// editor afterwards edits that same entry in place.
async function deliver(image, meta, options = {}) {
  const cfg = settings.load();
  const result = tasks.completeCapture(image, meta);
  broadcastHistory();

  if (options.openEditor ?? cfg.afterCapture.openEditor) {
    openInEditor(image, { ...meta, entryId: result.entry?.id, filePath: result.filePath });
  }
  return result;
}

function openInEditor(image, meta = {}) {
  const win = windows.createEditorWindow();
  setPayload(win, {
    ...capture.toTransfer(image),
    meta,
    settings: settings.load().editor,
  });
  return { opened: 'editor' };
}

function broadcastHistory() {
  const main = windows.refs.main;
  if (main && !main.isDestroyed()) main.webContents.send('history:changed');
}

module.exports = {
  warmUp,
  startRegionCapture,
  regionReady,
  finishFromRegion,
  cancelRegion,
  captureFullscreen,
  captureActiveWindow,
  captureLastRegion,
  deliver,
  openInEditor,
  getPayload,
  broadcastHistory,
  getLastRegion: () => lastRegion,
};

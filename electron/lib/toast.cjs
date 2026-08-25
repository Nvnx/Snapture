const { BrowserWindow, screen, shell } = require('electron');
const path = require('node:path');
const windows = require('./windows.cjs');
const settings = require('./settings.cjs');
const theme = require('./theme.cjs');

// A small in-app confirmation instead of a Windows toast. Native notifications
// are silently dropped for apps that are not installed with a Start Menu
// shortcut, which makes them useless during development and unreliable in
// general; this window always shows.
const WIDTH = 320;
const HEIGHT = 92;
const MARGIN = 16;

let win = null;
let pending = null;
let lastFilePath = null;

function ensureWindow() {
  if (win && !win.isDestroyed()) return win;

  win = new BrowserWindow({
    width: WIDTH,
    height: HEIGHT,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false, // never steals focus from what the user is doing
    alwaysOnTop: true,
    acceptFirstMouse: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.setAlwaysOnTop(true, 'screen-saver');
  win.loadURL(windows.pageURL('toast'));
  win.webContents.once('did-finish-load', () => {
    if (pending) {
      const data = pending;
      pending = null;
      deliver(data);
    }
  });
  win.on('closed', () => {
    win = null;
  });

  return win;
}

function position(target) {
  const cursor = screen.getCursorScreenPoint();
  const area = screen.getDisplayNearestPoint(cursor).workArea;
  target.setBounds({
    x: Math.round(area.x + area.width - WIDTH - MARGIN),
    y: Math.round(area.y + area.height - HEIGHT - MARGIN),
    width: WIDTH,
    height: HEIGHT,
  });
}

function deliver(data) {
  const target = ensureWindow();
  lastFilePath = data.filePath ?? null;
  position(target);
  // Show before sending: a renderer that paints into a hidden window gets no
  // compositing, so its entry transition would not run.
  if (data.visible && !target.isVisible()) target.showInactive();
  target.setAlwaysOnTop(true, 'screen-saver');
  target.webContents.send('toast:show', data);
}

// title: what happened. body: the detail. thumbnail/filePath optional.
function show({ title, body, thumbnail = null, filePath = null, tone = 'ok' }) {
  const cfg = settings.load().afterCapture;
  if (!cfg.showNotification && !cfg.playSound) return;

  const data = {
    title,
    body,
    thumbnail: cfg.showNotification ? thumbnail : null,
    filePath,
    tone,
    accent: theme.accent(),
    silent: !cfg.playSound,
    visible: cfg.showNotification,
  };

  const target = ensureWindow();
  if (target.webContents.isLoading()) {
    pending = data;
    return;
  }
  deliver(data);
}

function hide() {
  if (win && !win.isDestroyed() && win.isVisible()) win.hide();
}

function activate() {
  hide();
  if (lastFilePath) shell.showItemInFolder(lastFilePath);
}

// Build the window up front so the first capture does not wait for it.
function warmUp() {
  ensureWindow();
}

module.exports = { show, hide, activate, warmUp };

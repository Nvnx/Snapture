const { BrowserWindow, nativeImage, screen, shell } = require('electron');
const fs = require('node:fs');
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
let lastThumbnail = null;
// What the card's Edit button does, for the capture it is currently showing.
// It holds that capture's pixels, so it is let go as soon as the card closes.
let editAction = null;
// What clicking the card does instead of showing the file, when it is not a
// capture being confirmed - a countdown, say, where it cancels.
let clickAction = null;

// The card is a renderer process of its own - and, once it has played its
// chime, an audio service process behind it. Neither is worth keeping for an
// app sitting in the tray, so the window is built when a capture starts and
// dropped again once no capture has needed it for a while.
const IDLE_CLOSE_MS = 60_000;
let idleTimer = null;

function keepAlive() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (win && !win.isDestroyed()) win.destroy();
  }, IDLE_CLOSE_MS);
}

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
  // Never in a capture: not in the next screenshot taken while it is still up,
  // not in a timed capture counting down, not in a recording.
  win.setContentProtection(true);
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
    pending = null;
  });

  keepAlive();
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
  keepAlive();
  lastFilePath = data.filePath ?? null;
  lastThumbnail = data.thumbnail ?? null;
  editAction = data.onEdit ?? null;
  clickAction = data.onClick ?? null;
  position(target);
  // Show before sending: a renderer that paints into a hidden window gets no
  // compositing, so its entry transition would not run.
  if (data.visible && !target.isVisible()) target.showInactive();
  target.setAlwaysOnTop(true, 'screen-saver');
  const { onEdit, onClick, ...payload } = data;
  target.webContents.send('toast:show', { ...payload, canEdit: !!onEdit });
}

// title: what happened. body: the detail. thumbnail/filePath optional.
// `silent` keeps the chime out of it whatever the settings say; `force` shows
// the card even with confirmations turned off, for things the user has to see
// to act on, like a countdown. `duration` overrides how long it stays up.
function show({
  title,
  body,
  thumbnail = null,
  filePath = null,
  tone = 'ok',
  onEdit = null,
  onClick = null,
  silent = false,
  force = false,
  duration = null,
}) {
  const cfg = settings.load().afterCapture;
  const visible = cfg.showNotification || force;
  if (!visible && !cfg.playSound) return;

  const data = {
    title,
    body,
    thumbnail: visible ? thumbnail : null,
    filePath,
    tone,
    onEdit: visible ? onEdit : null,
    onClick,
    accent: theme.accent(),
    silent: silent || !cfg.playSound,
    visible,
    duration,
  };

  const target = ensureWindow();
  if (target.webContents.isLoading()) {
    pending = data;
    return;
  }
  deliver(data);
}

function hide() {
  editAction = null;
  clickAction = null;
  if (win && !win.isDestroyed() && win.isVisible()) win.hide();
}

function edit() {
  const action = editAction;
  hide();
  action?.();
}

function activate() {
  const action = clickAction;
  hide();
  if (action) return action();
  if (lastFilePath) shell.showItemInFolder(lastFilePath);
}

// Dragging the picture off the card drags the file, as from Explorer, so the
// capture can be dropped straight onto a chat, an upload box or a folder. This
// returns once it has been dropped, and the card has done its job by then.
//
// A capture that is still being encoded has no file to hand over yet. That is
// a tenth of a second or so, and the drag is simply not started.
function drag(sender) {
  if (!lastFilePath || !lastThumbnail || !fs.existsSync(lastFilePath)) return;
  try {
    const icon = nativeImage.createFromDataURL(lastThumbnail).resize({ width: 128 });
    sender.startDrag({ file: lastFilePath, icon });
  } catch (err) {
    console.error('[toast] drag failed', err.message);
    return;
  }
  hide();
}

// Build the window ahead of the capture that will want it, so the confirmation
// does not wait on a renderer starting up. Nothing is built for a user who has
// turned both the card and the sound off.
function warmUp() {
  const cfg = settings.load().afterCapture;
  if (!cfg.showNotification && !cfg.playSound) return;
  ensureWindow();
  keepAlive();
}

module.exports = { show, hide, activate, edit, drag, warmUp };

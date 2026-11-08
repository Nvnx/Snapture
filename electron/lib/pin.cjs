// Floating a capture over everything else - ShareX's "pin to screen". A
// floated capture is a window of its own showing nothing but the picture: drag
// it anywhere, scroll to zoom, Ctrl+scroll to fade it, double-click or Esc to
// let it go. Nothing is saved and nothing joins the library; it is a reference
// to look at while working, like a sticky note made of pixels.
const { BrowserWindow, Menu, clipboard, dialog, screen } = require('electron');
const path = require('node:path');
const windows = require('./windows.cjs');
const settings = require('./settings.cjs');
const tasks = require('./tasks.cjs');
const capture = require('./capture.cjs');

// Picture and state for each floating window, keyed by its webContents id.
const pins = new Map();

const MIN_SCALE = 0.1;
const MAX_SCALE = 6;
const MIN_OPACITY = 0.15;

// `shot` is either raw BGRA pixels - { bitmap, width, height } - or a
// nativeImage. `bounds` is where it goes in DIPs; without one it is centred on
// the monitor under the cursor at its natural size.
function open(shot, bounds = null) {
  const image = shot?.bitmap ? tasks.decode(shot).image : shot;
  if (!image || image.isEmpty()) return null;
  const size = image.getSize();

  if (!bounds) {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const scale = display.scaleFactor || 1;
    const area = display.workArea;
    // Never larger than most of the screen it lands on.
    const fit = Math.min(1, (area.width * 0.8) / (size.width / scale), (area.height * 0.8) / (size.height / scale));
    const width = Math.max(16, Math.round((size.width / scale) * fit));
    const height = Math.max(16, Math.round((size.height / scale) * fit));
    bounds = {
      x: Math.round(area.x + (area.width - width) / 2),
      y: Math.round(area.y + (area.height - height) / 2),
      width,
      height,
    };
  }

  const win = windows.createPinWindow(bounds);
  const id = win.webContents.id;
  pins.set(id, {
    win,
    image,
    natural: { width: bounds.width, height: bounds.height },
    scale: 1,
    opacity: 1,
  });
  win.on('closed', () => pins.delete(id));
  return win;
}

const pinOf = (sender) => pins.get(sender.id) ?? null;

function payload(sender) {
  const pin = pinOf(sender);
  if (!pin) return null;
  return { ...capture.toTransfer(pin.image), accent: require('./theme.cjs').accent() };
}

function moveTo(sender, { x, y }) {
  const pin = pinOf(sender);
  if (!pin || pin.win.isDestroyed()) return;
  const bounds = pin.win.getBounds();
  pin.win.setBounds({ x: Math.round(x), y: Math.round(y), width: bounds.width, height: bounds.height });
}

// Zooms around the point under the cursor, given as a fraction of the window,
// so the part being looked at stays where it is.
function zoom(sender, { factor, ax = 0.5, ay = 0.5, reset = false }) {
  const pin = pinOf(sender);
  if (!pin || pin.win.isDestroyed()) return null;
  const next = reset ? 1 : Math.max(MIN_SCALE, Math.min(MAX_SCALE, pin.scale * factor));
  if (next === pin.scale && !reset) return pin.scale;
  const old = pin.win.getBounds();
  const width = Math.max(16, Math.round(pin.natural.width * next));
  const height = Math.max(16, Math.round(pin.natural.height * next));
  const x = Math.round(old.x + old.width * ax - width * ax);
  const y = Math.round(old.y + old.height * ay - height * ay);
  pin.scale = next;
  pin.win.setBounds({ x, y, width, height });
  return pin.scale;
}

function fade(sender, step) {
  const pin = pinOf(sender);
  if (!pin || pin.win.isDestroyed()) return null;
  pin.opacity = Math.max(MIN_OPACITY, Math.min(1, Math.round((pin.opacity + step) * 100) / 100));
  pin.win.setOpacity(pin.opacity);
  return pin.opacity;
}

function copy(sender) {
  const pin = pinOf(sender);
  if (!pin) return false;
  clipboard.writeImage(pin.image);
  return true;
}

async function saveAs(sender) {
  const pin = pinOf(sender);
  if (!pin) return null;
  const cfg = settings.load();
  const ext = tasks.extensionFor(cfg.imageFormat);
  const size = pin.image.getSize();
  const name = tasks.expandPattern(cfg.fileNamePattern, size);
  const { canceled, filePath } = await dialog.showSaveDialog(pin.win, {
    title: 'Save capture',
    defaultPath: path.join(cfg.saveFolder, `${name}.${ext}`),
    filters: [
      { name: 'PNG image', extensions: ['png'] },
      { name: 'JPEG image', extensions: ['jpg', 'jpeg'] },
      { name: 'WebP image', extensions: ['webp'] },
    ],
  });
  if (canceled || !filePath) return null;
  return tasks.writeImageFile(filePath, pin.image);
}

function edit(sender) {
  const pin = pinOf(sender);
  if (!pin) return;
  // Required here rather than at the top: flow requires this module.
  require('./flow.cjs').openInEditor(pin.image, { source: 'pin' });
}

function close(sender) {
  const pin = pinOf(sender);
  if (pin && !pin.win.isDestroyed()) pin.win.close();
}

function closeAll() {
  for (const pin of [...pins.values()]) if (!pin.win.isDestroyed()) pin.win.close();
}

const count = () => pins.size;

function menu(sender) {
  const pin = pinOf(sender);
  if (!pin) return;
  const setOpacity = (value) => () => {
    pin.opacity = value;
    pin.win.setOpacity(value);
  };
  Menu.buildFromTemplate([
    { label: 'Copy', accelerator: 'Ctrl+C', click: () => copy(sender) },
    { label: 'Save as…', accelerator: 'Ctrl+S', click: () => saveAs(sender) },
    { label: 'Edit', accelerator: 'E', click: () => edit(sender) },
    { type: 'separator' },
    { label: 'Actual size', accelerator: 'Ctrl+0', click: () => zoom(sender, { reset: true }) },
    {
      label: 'Opacity',
      submenu: [1, 0.8, 0.6, 0.4].map((value) => ({
        label: `${Math.round(value * 100)}%`,
        type: 'radio',
        checked: Math.abs(pin.opacity - value) < 0.01,
        click: setOpacity(value),
      })),
    },
    { type: 'separator' },
    { label: 'Close', accelerator: 'Esc', click: () => close(sender) },
    { label: `Close all floating captures`, enabled: pins.size > 1, click: closeAll },
  ]).popup({ window: BrowserWindow.fromWebContents(sender) ?? undefined });
}

module.exports = { open, payload, moveTo, zoom, fade, copy, saveAs, edit, close, closeAll, count, menu };

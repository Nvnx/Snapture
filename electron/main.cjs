const { app, BrowserWindow, Menu, Tray, clipboard, dialog, globalShortcut, ipcMain, nativeImage, screen, shell } =
  require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const settings = require('./lib/settings.cjs');
const history = require('./lib/history.cjs');
const tasks = require('./lib/tasks.cjs');
const windows = require('./lib/windows.cjs');
const flow = require('./lib/flow.cjs');
const toast = require('./lib/toast.cjs');
const theme = require('./lib/theme.cjs');

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

app.setAppUserModelId('com.nano.capture');
// The overlay must be able to sit above everything, including full-screen apps.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
// The confirmation chime has no user gesture behind it.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

let tray = null;
let quitting = false;
let failedHotkeys = [];

app.on('second-instance', () => {
  windows.createMainWindow({ show: true });
});

app.whenReady().then(() => {
  settings.load();
  createTray();
  registerHotkeys();
  applyLaunchOnStartup();

  const win = windows.createMainWindow({ show: !settings.load().general.startMinimized });
  wireWindowEvents(win);

  // Build the overlay and read the window list up front so the first capture
  // does not pay for either.
  flow.warmUp();
  toast.warmUp();
  theme.watch();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) windows.createMainWindow({ show: true });
  });
});

// The app lives in the tray, so an empty window list must not quit it.
// Subscribing to this event is what suppresses Electron's default quit.
app.on('window-all-closed', () => {});

app.on('before-quit', () => {
  quitting = true;
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});

/* ------------------------------------------------------------------ tray */

function trayIcon() {
  const file = path.join(__dirname, 'icon.png');
  const image = nativeImage.createFromPath(file);
  return image.isEmpty() ? nativeImage.createEmpty() : image.resize({ width: 16, height: 16 });
}

function createTray() {
  tray = new Tray(trayIcon());
  tray.setToolTip('NanoCapture');
  refreshTrayMenu();
  tray.on('click', () => windows.createMainWindow({ show: true }));
}

function refreshTrayMenu() {
  if (!tray) return;
  const keys = settings.load().hotkeys;
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Capture region', accelerator: keys.captureRegion, click: () => flow.startRegionCapture() },
      { label: 'Capture entire screen', accelerator: keys.captureFullscreen, click: () => flow.captureFullscreen() },
      { label: 'Capture active window', accelerator: keys.captureActiveWindow, click: () => flow.captureActiveWindow() },
      { label: 'Capture last region', accelerator: keys.captureLastRegion, click: () => flow.captureLastRegion() },
      { type: 'separator' },
      { label: 'Open NanoCapture', click: () => windows.createMainWindow({ show: true }) },
      { label: 'Open captures folder', click: () => shell.openPath(settings.load().saveFolder) },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]),
  );
}

/* --------------------------------------------------------------- hotkeys */

function registerHotkeys() {
  globalShortcut.unregisterAll();
  const keys = settings.load().hotkeys;
  const bindings = [
    [keys.captureRegion, () => flow.startRegionCapture()],
    [keys.captureFullscreen, () => flow.captureFullscreen()],
    [keys.captureActiveWindow, () => flow.captureActiveWindow()],
    [keys.captureLastRegion, () => flow.captureLastRegion()],
  ];
  const failed = [];
  for (const [accelerator, handler] of bindings) {
    if (!accelerator) continue;
    try {
      if (!globalShortcut.register(accelerator, handler)) failed.push(accelerator);
    } catch {
      failed.push(accelerator);
    }
  }
  failedHotkeys = failed;
  if (failed.length) console.warn('[hotkeys] could not register:', failed.join(', '));
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send('settings:changed', settings.load());
  return failed;
}

function applyLaunchOnStartup() {
  if (process.platform !== 'win32') return;
  const enabled = settings.load().general.launchOnStartup;
  app.setLoginItemSettings({ openAtLogin: enabled, args: ['--minimized'] });
}

/* ------------------------------------------------------------ window IPC */

function wireWindowEvents(win) {
  const send = () => win.webContents.send('win:maximize-changed', win.isMaximized());
  win.on('maximize', send);
  win.on('unmaximize', send);
  win.on('close', (event) => {
    if (!quitting && settings.load().general.closeToTray) {
      event.preventDefault();
      win.hide();
    }
  });
}

const senderWindow = (event) => BrowserWindow.fromWebContents(event.sender);

ipcMain.on('win:minimize', (event) => senderWindow(event)?.minimize());
ipcMain.on('win:maximize', (event) => {
  const win = senderWindow(event);
  if (!win) return;
  win.isMaximized() ? win.unmaximize() : win.maximize();
});
ipcMain.on('win:close', (event) => senderWindow(event)?.close());
ipcMain.on('win:hide', (event) => senderWindow(event)?.hide());
ipcMain.handle('win:is-maximized', (event) => senderWindow(event)?.isMaximized() ?? false);

ipcMain.handle('payload:get', (event) => flow.getPayload(event.sender.id));

/* ----------------------------------------------------------- capture IPC */

ipcMain.handle('capture:region', () => flow.startRegionCapture());
ipcMain.handle('capture:fullscreen', () => flow.captureFullscreen());
ipcMain.handle('capture:active-window', () => flow.captureActiveWindow());
ipcMain.handle('capture:last-region', () => flow.captureLastRegion());

ipcMain.handle('region:confirm', (_event, payload) => flow.finishFromRegion(payload ?? {}));
ipcMain.on('region:cancel', () => flow.cancelRegion());
ipcMain.on('region:ready', () => flow.regionReady());
ipcMain.handle('region:pick-color', (_event, hex) => {
  clipboard.writeText(hex);
  flow.cancelRegion();
  tasks.notify('Colour copied', hex);
  return hex;
});

/* ------------------------------------------------------------ editor IPC */

ipcMain.handle('editor:complete', (event, payload = {}) => {
  const meta = payload.meta ?? {};
  // The capture was already committed when it was taken, so finishing in the
  // editor rewrites that entry rather than creating a second one.
  const result = meta.entryId
    ? tasks.updateCapture(meta.entryId, payload.dataURL, meta)
    : tasks.completeCapture(payload.dataURL, meta);
  flow.broadcastHistory();
  senderWindow(event)?.close();
  return result;
});

// Wraps the editor window tightly around the picture. The aspect ratio is
// locked (with the dock counted as extra, non-image height) and the maximum
// size pinned to 100%, so the window can never be dragged out to leave empty
// space around the image.
ipcMain.handle('editor:fit-window', (event, size = {}) => {
  const win = senderWindow(event);
  if (!win || win.isDestroyed()) return null;

  const imageWidth = Math.max(1, Math.round(size.imageWidth ?? 0));
  const imageHeight = Math.max(1, Math.round(size.imageHeight ?? 0));
  const chrome = Math.max(0, Math.round(size.chromeHeight ?? 0));
  const MIN_WIDTH = 340;

  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const scale = Math.min(
    1,
    (area.width * 0.94) / imageWidth,
    (area.height * 0.94 - chrome) / imageHeight,
  );

  const viewWidth = Math.max(1, Math.round(imageWidth * scale));
  const viewHeight = Math.max(1, Math.round(imageHeight * scale));
  const width = Math.max(MIN_WIDTH, viewWidth);
  const height = viewHeight + chrome;

  // Clear the old limits first, or the new size may be clamped by them.
  win.setMaximumSize(0, 0);
  win.setMinimumSize(1, 1);
  win.setAspectRatio(0);
  win.setContentSize(width, height);
  win.setMaximumSize(width, height);
  win.setMinimumSize(Math.min(MIN_WIDTH, width), Math.min(200, height));
  // Only lock the ratio when the dock is not wider than the picture, otherwise
  // the lock would fight the minimum width and reintroduce a gap.
  if (viewWidth >= MIN_WIDTH) win.setAspectRatio(imageWidth / imageHeight, { width: 0, height: chrome });
  win.center();

  if (!win.isVisible()) {
    win.show();
    win.focus();
  }
  return { width, height };
});

ipcMain.handle('editor:copy', (_event, dataURL) => {
  tasks.copyImage(tasks.imageFromDataURL(dataURL));
  return true;
});

ipcMain.handle('editor:save-as', async (event, payload = {}) => {
  const cfg = settings.load();
  const win = senderWindow(event);
  const image = tasks.imageFromDataURL(payload.dataURL);
  const suggested = tasks.expandPattern(cfg.fileNamePattern, payload.meta ?? {});
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: 'Save capture',
    defaultPath: path.join(cfg.saveFolder, `${suggested}.${cfg.imageFormat === 'jpg' ? 'jpg' : 'png'}`),
    filters: [
      { name: 'PNG image', extensions: ['png'] },
      { name: 'JPEG image', extensions: ['jpg', 'jpeg'] },
    ],
  });
  if (canceled || !filePath) return null;
  const ext = path.extname(filePath).toLowerCase().replace('.', '');
  const { buffer } = tasks.encode(image, ext, cfg.jpegQuality);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, buffer);
  return filePath;
});

ipcMain.handle('editor:print', (event, dataURL) => {
  const win = senderWindow(event);
  if (!win) return false;
  const printer = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  const html = `<html><body style="margin:0"><img src="${dataURL}" style="width:100%"></body></html>`;
  printer.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  printer.webContents.once('did-finish-load', () => {
    printer.webContents.print({ silent: false }, () => printer.destroy());
  });
  return true;
});

/* ----------------------------------------------------------- history IPC */

ipcMain.handle('history:list', () => history.list());
ipcMain.handle('history:remove', (_event, id, deleteFile) => history.remove(id, deleteFile));
ipcMain.handle('history:clear', () => history.clear());
ipcMain.handle('history:open', (_event, id) => {
  const entry = history.list().find((item) => item.id === id);
  if (entry?.filePath) shell.openPath(entry.filePath);
  return !!entry?.filePath;
});
ipcMain.handle('history:reveal', (_event, id) => {
  const entry = history.list().find((item) => item.id === id);
  if (entry?.filePath) shell.showItemInFolder(entry.filePath);
  return !!entry?.filePath;
});
ipcMain.handle('history:copy', (_event, id) => {
  const entry = history.list().find((item) => item.id === id);
  if (!entry) return false;
  const image = entry.filePath ? nativeImage.createFromPath(entry.filePath) : tasks.imageFromDataURL(entry.thumbnail);
  clipboard.writeImage(image);
  return true;
});
ipcMain.handle('history:edit', (_event, id) => {
  const entry = history.list().find((item) => item.id === id);
  if (!entry?.filePath || !fs.existsSync(entry.filePath)) return false;
  const image = nativeImage.createFromPath(entry.filePath);
  flow.openInEditor(image, { source: entry.source ?? 'history', entryId: entry.id, filePath: entry.filePath });
  return true;
});

/* ---------------------------------------------------------- settings IPC */

ipcMain.handle('settings:get', () => settings.load());
ipcMain.handle('settings:failed-hotkeys', () => failedHotkeys);
ipcMain.handle('settings:set', (_event, patch) => {
  const next = settings.save(patch ?? {});
  if (patch?.hotkeys) {
    const failed = registerHotkeys();
    refreshTrayMenu();
    return { settings: next, failedHotkeys: failed };
  }
  if (patch?.general && 'launchOnStartup' in patch.general) applyLaunchOnStartup();
  if (patch?.appearance) theme.broadcast();
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send('settings:changed', next);
  return { settings: next, failedHotkeys: [] };
});
ipcMain.handle('settings:reset', () => {
  const next = settings.reset();
  registerHotkeys();
  refreshTrayMenu();
  return { settings: next, failedHotkeys: [] };
});
ipcMain.handle('settings:choose-folder', async (event) => {
  const win = senderWindow(event);
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: 'Choose capture folder',
    defaultPath: settings.load().saveFolder,
    properties: ['openDirectory', 'createDirectory'],
  });
  if (canceled || !filePaths[0]) return null;
  settings.save({ saveFolder: filePaths[0] });
  return filePaths[0];
});
ipcMain.handle('settings:open-folder', () => shell.openPath(settings.load().saveFolder));

/* --------------------------------------------------------------- app IPC */

// Windows reserves the bare PrintScreen key for the built-in Snipping Tool.
// We only ever read this value; flipping it is the user's call, through the
// Windows Settings page we open for them.
const PRINTSCREEN_KEY = 'HKCU\Control Panel\Keyboard';
const PRINTSCREEN_VALUE = 'PrintScreenKeyForSnippingEnabled';

ipcMain.handle('system:printscreen-owner', async () => {
  if (process.platform !== 'win32') return { claimed: false };
  return new Promise((resolve) => {
    execFile(
      'reg.exe',
      ['query', PRINTSCREEN_KEY, '/v', PRINTSCREEN_VALUE],
      { windowsHide: true },
      (err, stdout) => {
        if (err) return resolve({ claimed: false, unknown: true });
        const match = /0x([0-9a-f]+)/i.exec(stdout);
        resolve({ claimed: match ? parseInt(match[1], 16) === 1 : false });
      },
    );
  });
});

ipcMain.handle('system:open-printscreen-settings', () => {
  shell.openExternal('ms-settings:easeofaccess-keyboard');
  return true;
});

ipcMain.on('toast:done', () => toast.hide());
ipcMain.on('toast:activate', () => toast.activate());

ipcMain.handle('theme:get', () => theme.payload());

ipcMain.handle('app:version', () => app.getVersion());
ipcMain.handle('app:open-external', (_event, url) => {
  if (/^https?:\/\//i.test(url)) shell.openExternal(url);
});
ipcMain.on('app:quit', () => {
  quitting = true;
  app.quit();
});

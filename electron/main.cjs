const { app, BrowserWindow, Menu, Tray, clipboard, dialog, globalShortcut, ipcMain, nativeImage, nativeTheme, screen, shell } =
  require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const logger = require('./lib/logger.cjs');
const settings = require('./lib/settings.cjs');
const history = require('./lib/history.cjs');
const tasks = require('./lib/tasks.cjs');
const windows = require('./lib/windows.cjs');
const flow = require('./lib/flow.cjs');
const toast = require('./lib/toast.cjs');
const theme = require('./lib/theme.cjs');
const grabber = require('./lib/grabber.cjs');
const codec = require('./lib/codec.cjs');
const indexer = require('./lib/indexer.cjs');
const pin = require('./lib/pin.cjs');
const recorder = require('./lib/recorder.cjs');
const trim = require('./lib/trim.cjs');
const redact = require('./lib/redact.cjs');
const uploader = require('./lib/uploader.cjs');
const updater = require('./lib/updater.cjs');
const report = require('./lib/report.cjs');

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

logger.start();

app.setAppUserModelId('com.snapture.app');
// The overlay must be able to sit above everything, including full-screen apps.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
// The confirmation chime has no user gesture behind it.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// Every page is the app's own and never changes page or opens windows, so any
// attempt to (a link, a dropped file, window.open) is refused. A link the app
// means to open goes through app:open-external, to the browser.
app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.on('will-redirect', (event) => event.preventDefault());
  contents.on('will-attach-webview', (event) => event.preventDefault());
});

let tray = null;
let quitting = false;
let failedHotkeys = [];

app.on('second-instance', () => {
  openMainWindow();
});

// Started at login (the login item passes --minimized) or asked to stay out of
// the way: no window is built at all. A hidden one is still a whole renderer
// process, around 80MB, kept for a window that on most days is never opened.
const startsInTray = () => process.argv.includes('--minimized') || settings.load().general.startMinimized === true;

app.whenReady().then(() => {
  adoptLegacyUserData();
  settings.load();
  adoptSetupChoices();
  createTray();
  registerHotkeys();
  applyLaunchOnStartup();

  if (!startsInTray()) openMainWindow();

  // Build the overlay and read the window list up front so the first capture
  // does not pay for either. The confirmation card is not built here: it is
  // warmed when a capture starts and let go again once things go quiet.
  flow.warmUp({ userPresent: !startsInTray() });
  theme.watch();
  updater.start({ changed: refreshTrayMenu });

  // A hotkey Windows refused is usually fixed in Windows Settings, and the user
  // comes straight back here afterwards. Try again then, rather than leaving
  // the key dead until the app is restarted.
  app.on('browser-window-focus', () => {
    if (!failedHotkeys.length) return;
    registerHotkeys();
    refreshTrayMenu();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) openMainWindow();
  });
});

// The app lives in the tray, so an empty window list must not quit it.
// Subscribing to this event is what suppresses Electron's default quit.
app.on('window-all-closed', () => {});

app.on('before-quit', (event) => {
  quitting = true;
  // A capture taken a moment ago may still be on its way to disk.
  if (tasks.hasPendingWrites()) {
    event.preventDefault();
    tasks.flush().then(() => app.quit());
  }
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  grabber.stop();
});

// Renaming the app moved userData from %APPDATA%\nanocapture to
// %APPDATA%\snapture, which would otherwise orphan the existing settings and
// capture history. Copy them across once, leaving the originals as a backup.
function adoptLegacyUserData() {
  try {
    const current = app.getPath('userData');
    const legacy = path.join(path.dirname(current), 'nanocapture');
    if (path.resolve(legacy).toLowerCase() === path.resolve(current).toLowerCase()) return;
    if (!fs.existsSync(legacy)) return;

    for (const file of ['settings.json', 'history.json']) {
      const from = path.join(legacy, file);
      const to = path.join(current, file);
      if (!fs.existsSync(from) || fs.existsSync(to)) continue;
      fs.mkdirSync(current, { recursive: true });
      fs.copyFileSync(from, to);
      console.log(`[migrate] carried ${file} over from the previous app name`);
    }
  } catch (err) {
    console.error('[migrate] could not adopt previous user data', err);
  }
}

/* ------------------------------------------------------------------ tray */

// The tray lives on the taskbar, which follows SystemUsesLightTheme. That is a
// different setting from the app theme nativeTheme reports, so read it directly
// and fall back to the app theme if the value is missing.
//
// Asked for without blocking: the tray goes up at once on the app theme's
// answer and is corrected a moment later if the taskbar disagrees. Waiting on
// reg.exe here held up the whole of startup.
function taskbarIsDark() {
  const fallback = nativeTheme.shouldUseDarkColors;
  if (process.platform !== 'win32') return Promise.resolve(fallback);
  return new Promise((resolve) => {
    execFile(
      'reg.exe',
      [
        'query',
        String.raw`HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\Themes\Personalize`,
        '/v',
        'SystemUsesLightTheme',
      ],
      { windowsHide: true, encoding: 'utf8', timeout: 2000 },
      (err, stdout) => {
        // Value absent on some builds; fall back to the app theme.
        const match = err ? null : /0x([0-9a-f]+)/i.exec(stdout);
        resolve(match ? parseInt(match[1], 16) === 0 : fallback);
      },
    );
  });
}

// Pre-rendered at the exact tray sizes rather than downscaled on the fly, so
// the aperture stays crisp at 16px.
function trayIcon(dark) {
  const scale = screen.getPrimaryDisplay().scaleFactor || 1;
  const size = scale >= 2 ? 32 : scale > 1 ? 24 : 16;
  const variant = dark ? 'tray-on-dark' : 'tray-on-light';
  const image = nativeImage.createFromPath(path.join(__dirname, `${variant}-${size}.png`));
  return image.isEmpty() ? nativeImage.createEmpty() : image;
}

let trayIsDark = null;

async function refreshTrayIcon() {
  const dark = await taskbarIsDark();
  if (dark === trayIsDark || !tray || tray.isDestroyed()) return;
  trayIsDark = dark;
  tray.setImage(trayIcon(dark));
}

function createTray() {
  trayIsDark = nativeTheme.shouldUseDarkColors;
  tray = new Tray(trayIcon(trayIsDark));
  tray.setToolTip('Snapture');
  refreshTrayIcon();
  // Follow the user switching Windows between light and dark.
  nativeTheme.on('updated', refreshTrayIcon);
  refreshTrayMenu();
  // While recording, a click on the tray is the quickest way to stop.
  tray.on('click', () => (recorder.active() ? recorder.stop() : openMainWindow()));
}

// The tray says when a recording is running, and its menu leads with Stop.
function trayRecording(on) {
  if (!tray || tray.isDestroyed()) return;
  tray.setToolTip(on ? 'Snapture - recording (click to stop)' : 'Snapture');
  refreshTrayMenu();
}

function refreshTrayMenu() {
  if (!tray) return;
  const cfg = settings.load();
  const keys = cfg.hotkeys;
  const seconds = cfg.delaySeconds;
  const recording = recorder.active();
  const update = updater.status();
  tray.setContextMenu(
    Menu.buildFromTemplate([
      ...(recording ? [{ label: 'Stop recording', click: () => recorder.stop() }, { type: 'separator' }] : []),
      ...(update.state === 'ready'
        ? [{ label: `Restart to install ${update.version}`, click: () => updater.installNow() }, { type: 'separator' }]
        : []),
      { label: 'Capture region', accelerator: keys.captureRegion, click: () => flow.startRegionCapture() },
      { label: 'Capture entire screen', accelerator: keys.captureFullscreen, click: () => flow.captureFullscreen() },
      { label: 'Capture all monitors', accelerator: keys.captureAllMonitors, click: () => flow.captureAllMonitors() },
      { label: 'Capture active window', accelerator: keys.captureActiveWindow, click: () => flow.captureActiveWindow() },
      { label: 'Capture last region', accelerator: keys.captureLastRegion, click: () => flow.captureLastRegion() },
      {
        label: `Timed capture (${seconds}s)`,
        submenu: [
          { label: 'Region', accelerator: keys.delayedCapture, click: () => flow.delayed('region') },
          { label: 'Entire screen', click: () => flow.delayed('fullscreen') },
          { label: 'All monitors', click: () => flow.delayed('monitors') },
          { label: 'Active window', click: () => flow.delayed('window') },
        ],
      },
      { type: 'separator' },
      {
        label: recording ? 'Stop recording' : 'Record screen',
        accelerator: keys.recordRegion,
        click: () => flow.startRegionCapture({ intent: 'record' }),
      },
      { label: 'Scrolling capture', accelerator: keys.scrollCapture, click: () => flow.startRegionCapture({ intent: 'scroll' }) },
      ...(pin.count() ? [{ label: 'Close floating captures', click: () => pin.closeAll() }] : []),
      { type: 'separator' },
      { label: 'Open Snapture', click: () => openMainWindow() },
      { label: 'Open captures folder', click: () => openCaptureFolder() },
      {
        label: 'Help',
        submenu: [
          { label: 'Check for updates', enabled: update.state !== 'checking', click: () => updater.check({ manual: true }) },
          { label: 'Report a bug…', click: () => report.open() },
          { label: 'Open log folder', click: () => logger.openFolder() },
          { type: 'separator' },
          { label: `Version ${app.getVersion()}`, enabled: false },
        ],
      },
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
    [keys.captureAllMonitors, () => flow.captureAllMonitors()],
    [keys.captureActiveWindow, () => flow.captureActiveWindow()],
    [keys.captureLastRegion, () => flow.captureLastRegion()],
    [keys.recordRegion, () => flow.startRegionCapture({ intent: 'record' })],
    [keys.scrollCapture, () => flow.startRegionCapture({ intent: 'scroll' })],
    [keys.delayedCapture, () => flow.delayed('region')],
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

// The setup's "Start Snapture when I sign in" box (build/installer.nsh) leaves
// its answer here for the first run after an install. Read once, then gone.
function adoptSetupChoices() {
  const file = path.join(app.getPath('userData'), 'setup-startup.txt');
  let choice;
  try {
    choice = fs.readFileSync(file, 'utf8').trim();
  } catch {
    return;
  }
  try {
    fs.unlinkSync(file);
  } catch {}
  if (choice === 'on' || choice === 'off') {
    settings.save({ general: { launchOnStartup: choice === 'on' } });
  }
}

function applyLaunchOnStartup() {
  if (process.platform !== 'win32') return;
  const enabled = settings.load().general.launchOnStartup;
  app.setLoginItemSettings({ openAtLogin: enabled, args: ['--minimized'] });
}

/* ------------------------------------------------------------ window IPC */

// The main window is built when it is asked for and really closed when it is
// dismissed. It used to be hidden instead, which kept its renderer alive for as
// long as the app sat in the tray; opening it again from cold takes a fraction
// of a second, and that is the right side of the trade for something that
// spends nearly all of its life closed.
const wired = new WeakSet();

function openMainWindow() {
  const win = windows.createMainWindow({ show: true });
  if (!wired.has(win)) {
    wired.add(win);
    wireWindowEvents(win);
  }
  // The library is about to be looked at, and perhaps searched: catch up on
  // any captures whose text has not been read yet.
  indexer.backfill();
  return win;
}

function wireWindowEvents(win) {
  const send = () => win.webContents.send('win:maximize-changed', win.isMaximized());
  win.on('maximize', send);
  win.on('unmaximize', send);
  win.on('closed', () => {
    // With "close to tray" off, closing the window is closing the app.
    if (!quitting && !settings.load().general.closeToTray) app.quit();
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
ipcMain.handle('capture:all-monitors', () => flow.captureAllMonitors());
ipcMain.handle('capture:active-window', () => flow.captureActiveWindow());
ipcMain.handle('capture:last-region', () => flow.captureLastRegion());
ipcMain.handle('capture:record', () => flow.startRegionCapture({ intent: 'record' }));
ipcMain.handle('capture:scroll', () => flow.startRegionCapture({ intent: 'scroll' }));
ipcMain.handle('capture:delayed', (_event, kind) => flow.delayed(kind ?? 'region'));

ipcMain.handle('region:confirm', (_event, payload) => flow.finishFromRegion(payload ?? {}));
ipcMain.on('region:cancel', () => flow.cancelRegion());
ipcMain.on('region:dismiss', () => flow.dismissRegion());
ipcMain.on('region:ready', (_event, info) => flow.regionReady(info ?? {}));
ipcMain.handle('region:keypress-frame', (_event, displayId, takenAt) => flow.keypressFrame(displayId, takenAt));
ipcMain.on('region:freezing', () => flow.overlayFreezing());
ipcMain.on('region:keypress-release', () => flow.releaseKeypressFrames());
ipcMain.on('region:grabbed', (_event, payload) => flow.overlayGrabbed(payload));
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
  // Arrows and labels are text too: what is read is the capture as it now is.
  indexer.queue(result.entry?.id, payload.dataURL);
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

  // imageWidth/imageHeight already include the stage padding around the picture.
  const imageWidth = Math.max(1, Math.round(size.imageWidth ?? 0));
  const imageHeight = Math.max(1, Math.round(size.imageHeight ?? 0));
  const chrome = Math.max(0, Math.round(size.chromeHeight ?? 0));
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  // The notch never wraps, so the window must never be narrower than it.
  const minWidth = Math.min(area.width, Math.max(360, Math.round(size.minWidth ?? 0)));
  const minHeight = Math.min(area.height, chrome + 160);

  const scale = Math.min(1, (area.width * 0.94) / imageWidth, (area.height * 0.94 - chrome) / imageHeight);
  const width = Math.min(area.width, Math.max(minWidth, Math.round(imageWidth * scale)));
  const height = Math.min(area.height, Math.max(minHeight, Math.round(imageHeight * scale) + chrome));

  win.setAspectRatio(0);
  win.setMaximumSize(0, 0);
  win.setMinimumSize(minWidth, minHeight);
  win.setResizable(true);
  win.setContentSize(width, height);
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
  const ext = tasks.extensionFor(cfg.imageFormat);
  const filters = [
    { name: 'PNG image', extensions: ['png'] },
    { name: 'JPEG image', extensions: ['jpg', 'jpeg'] },
    { name: 'WebP image', extensions: ['webp'] },
  ];
  // The dialog opens on the first filter, so that is the format in Settings.
  filters.sort((a, b) => b.extensions.includes(ext) - a.extensions.includes(ext));
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: 'Save capture',
    defaultPath: path.join(cfg.saveFolder, `${suggested}.${ext}`),
    filters,
  });
  if (canceled || !filePath) return null;
  try {
    return await tasks.writeImageFile(filePath, image);
  } catch (err) {
    console.error('[editor] save as failed', err);
    dialog.showErrorBox('Could not save the capture', err.message);
    return null;
  }
});

ipcMain.handle('editor:find-sensitive', async (_event, dataURL) => {
  const image = tasks.imageFromDataURL(dataURL);
  if (image.isEmpty()) return { boxes: [] };
  return redact.find(image);
});

ipcMain.handle('editor:pin', (_event, dataURL) => {
  const image = tasks.imageFromDataURL(dataURL);
  if (image.isEmpty()) return false;
  pin.open(image);
  refreshTrayMenu();
  return true;
});

// The editor's backdrop is remembered for the next capture, without telling
// every window about a setting none of them shows.
ipcMain.handle('editor:save-frame', (_event, frame) => {
  if (frame && typeof frame === 'object') settings.save({ editor: { frame } });
  return true;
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
// Both of these throw something away, so both ask first. A deleted capture's
// file goes to the Recycle Bin rather than being unlinked, so even a yes can be
// taken back.
async function confirm(event, { message, detail, action }) {
  const win = senderWindow(event);
  const options = {
    type: 'warning',
    buttons: [action, 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: 'Snapture',
    message,
    detail,
  };
  const { response } = await (win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options));
  return response === 0;
}

ipcMain.handle('history:remove', async (event, id, deleteFile) => {
  const entry = history.find(id);
  if (!entry) return false;
  const onDisk = deleteFile && entry.filePath && fs.existsSync(entry.filePath);
  if (onDisk) {
    const agreed = await confirm(event, {
      message: `Delete ${path.basename(entry.filePath)}?`,
      detail: 'The file will be moved to the Recycle Bin.',
      action: 'Delete',
    });
    if (!agreed) return false;
    try {
      await shell.trashItem(entry.filePath);
    } catch (err) {
      console.error('[history] could not recycle', entry.filePath, err.message);
      dialog.showErrorBox('Could not delete the file', err.message);
      return false;
    }
  }
  history.remove(id, false);
  return true;
});
// A selection is asked about once, not once per capture.
ipcMain.handle('history:remove-many', async (event, ids) => {
  const entries = (ids ?? []).map((id) => history.find(id)).filter(Boolean);
  if (!entries.length) return false;
  const files = entries.filter((entry) => entry.filePath && fs.existsSync(entry.filePath));
  const agreed = await confirm(event, {
    message: `Delete ${entries.length} capture${entries.length === 1 ? '' : 's'}?`,
    detail: files.length
      ? `${files.length === 1 ? 'One file' : `${files.length} files`} will be moved to the Recycle Bin.`
      : 'They only ever went to the clipboard, so there are no files to delete.',
    action: 'Delete',
  });
  if (!agreed) return false;
  for (const entry of entries) {
    if (files.includes(entry)) {
      try {
        await shell.trashItem(entry.filePath);
      } catch (err) {
        // Its file is still there, so it stays in the list.
        console.error('[history] could not recycle', entry.filePath, err.message);
        continue;
      }
    }
    history.remove(entry.id, false);
  }
  return true;
});
ipcMain.handle('history:pin', (_event, ids, pinned) => {
  history.setPinned(ids ?? [], pinned);
  return true;
});
// Hands the files to Windows as a real drag, so a capture can be dropped on a
// chat, an email or a folder like any file from Explorer.
ipcMain.on('history:drag', (event, ids) => {
  const entries = (ids ?? [])
    .map((id) => history.find(id))
    .filter((entry) => entry?.filePath && fs.existsSync(entry.filePath));
  if (!entries.length) return;
  const icon = tasks.imageFromDataURL(entries[0].thumbnail).resize({ width: 128 });
  const files = entries.map((entry) => entry.filePath);
  event.sender.startDrag({ file: files[0], files, icon });
});
// A capture's right-click menu. It only says which entry was picked: the window
// that asked already knows how to do each of them.
ipcMain.handle('history:menu', (event, id) => {
  const entry = history.find(id);
  if (!entry) return null;
  const onDisk = !!entry.filePath;
  return new Promise((resolve) => {
    const pick = (action) => () => resolve(action);
    const still = entry.kind !== 'recording';
    const video = !still && onDisk && !/\.gif$/i.test(entry.filePath);
    const menu = Menu.buildFromTemplate([
      { label: 'Show in folder', enabled: onDisk, click: pick('reveal') },
      ...(still ? [{ label: 'Float on screen', click: pick('float') }] : []),
      ...(video ? [{ label: 'Make a GIF...', click: pick('make-gif') }] : []),
      { type: 'separator' },
      { label: entry.url ? 'Upload again' : 'Upload', enabled: uploader.configured(), click: pick('upload') },
      ...(entry.url ? [{ label: 'Copy link', click: pick('copy-link') }] : []),
      { type: 'separator' },
      { label: onDisk ? 'Delete' : 'Remove from list', click: pick('delete') },
    ]);
    // Closing comes with or without a pick, and not always after it.
    menu.popup({ window: senderWindow(event) ?? undefined, callback: () => setTimeout(() => resolve(null), 150) });
  });
});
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
ipcMain.handle('history:copy', async (_event, id) => {
  const entry = history.list().find((item) => item.id === id);
  if (!entry) return false;
  // A recording goes on the clipboard as the file: a GIF pasted as a picture
  // would arrive as its first frame.
  if (entry.kind === 'recording') {
    if (!entry.filePath) return false;
    recorder.copyFileToClipboard(entry.filePath);
    return true;
  }
  const image = entry.filePath ? await codec.loadImage(entry.filePath) : tasks.imageFromDataURL(entry.thumbnail);
  if (image.isEmpty()) return false;
  clipboard.writeImage(image);
  return true;
});
ipcMain.handle('history:float', async (_event, id) => {
  const entry = history.find(id);
  if (!entry || entry.kind === 'recording') return false;
  const image = entry.filePath && fs.existsSync(entry.filePath) ? await codec.loadImage(entry.filePath) : tasks.imageFromDataURL(entry.thumbnail);
  if (image.isEmpty()) return false;
  pin.open(image);
  refreshTrayMenu();
  return true;
});
ipcMain.handle('history:upload', (_event, id) => flow.uploadEntry(id));
ipcMain.handle('history:make-gif', async (_event, id) => !!(await recorder.makeGif(history.find(id))));
ipcMain.handle('history:copy-link', (_event, id) => {
  const url = history.find(id)?.url;
  if (url) clipboard.writeText(url);
  return !!url;
});
ipcMain.handle('history:edit', async (_event, id) => {
  const entry = history.list().find((item) => item.id === id);
  if (!entry?.filePath || !fs.existsSync(entry.filePath)) return false;
  const image = await codec.loadImage(entry.filePath);
  if (image.isEmpty()) return false;
  flow.openInEditor(image, { source: entry.source ?? 'history', entryId: entry.id, filePath: entry.filePath });
  return true;
});

/* ---------------------------------------------------------- settings IPC */

ipcMain.handle('settings:get', () => settings.load());
ipcMain.handle('settings:failed-hotkeys', () => failedHotkeys);
ipcMain.handle('settings:set', (_event, patch) => {
  // The capture folder is only ever set through the folder picker below, so a
  // page can't point "Open captures folder" at a program.
  if (patch && typeof patch === 'object') delete patch.saveFolder;
  const next = settings.save(patch ?? {});
  if (patch?.hotkeys) {
    const failed = registerHotkeys();
    refreshTrayMenu();
    return { settings: next, failedHotkeys: failed };
  }
  if (patch?.general && 'launchOnStartup' in patch.general) applyLaunchOnStartup();
  if (patch?.appearance) theme.broadcast();
  if (patch?.region && 'instantCapture' in patch.region) flow.primeStreams();
  if (patch?.general?.indexText) indexer.backfill();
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
ipcMain.handle('settings:open-folder', () => openCaptureFolder());

// Opens the capture folder in Explorer, and only ever a folder: openPath would
// run a program if the setting somehow named one.
function openCaptureFolder() {
  const folder = settings.load().saveFolder;
  try {
    fs.mkdirSync(folder, { recursive: true });
    if (!fs.statSync(folder).isDirectory()) return 'Not a folder';
  } catch (err) {
    return err.message;
  }
  return shell.openPath(folder);
}

/* --------------------------------------------------------------- app IPC */

// Windows reserves the bare PrintScreen key for the built-in Snipping Tool.
// We only ever read this value; flipping it is the user's call, through the
// Windows Settings page we open for them.
const PRINTSCREEN_KEY = String.raw`HKCU\Control Panel\Keyboard`;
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

const pinSender = (event) => event.sender;
ipcMain.handle('pin:payload', (event) => pin.payload(pinSender(event)));
ipcMain.on('pin:move', (event, point) => pin.moveTo(pinSender(event), point ?? {}));
ipcMain.handle('pin:zoom', (event, options) => pin.zoom(pinSender(event), options ?? {}));
ipcMain.handle('pin:fade', (event, step) => pin.fade(pinSender(event), Number(step) || 0));
ipcMain.handle('pin:copy', (event) => pin.copy(pinSender(event)));
ipcMain.handle('pin:save-as', (event) => pin.saveAs(pinSender(event)));
ipcMain.on('pin:edit', (event) => pin.edit(pinSender(event)));
ipcMain.on('pin:menu', (event) => pin.menu(pinSender(event)));
ipcMain.on('pin:close', (event) => {
  pin.close(pinSender(event));
  setTimeout(refreshTrayMenu, 50);
});

recorder.onChange(trayRecording);
ipcMain.on('recorder:ready', (_event, info) => recorder.ready(info ?? {}));
ipcMain.on('recorder:frame', (_event, data, t) => recorder.frame(data, t));
ipcMain.on('recorder:finish', (_event, result) => recorder.finish(result ?? {}));
ipcMain.on('recorder:failed', (_event, message) => recorder.failed(message));
ipcMain.on('recorder:warn', (_event, message) => recorder.warn(message));
ipcMain.on('recorder:cancel', () => recorder.cancel());

ipcMain.handle('trim:payload', (event) => trim.payload(event.sender));
ipcMain.handle('trim:decide', (event, action) => trim.decide(event.sender, action));
ipcMain.handle('trim:save-video', (event, result) => trim.saveVideo(event.sender, result ?? {}));
ipcMain.handle('trim:gif-begin', (event, size) => trim.gifBegin(event.sender, size ?? {}));
ipcMain.handle('trim:gif-frame', (event, data, t) => trim.gifFrame(event.sender, data, t));
ipcMain.handle('trim:gif-end', (event, info) => trim.gifEnd(event.sender, info ?? {}));

/* ------------------------------------------------------------ upload IPC */

ipcMain.handle('upload:destinations', () => uploader.list());
ipcMain.handle('upload:import', async (event) => {
  const win = senderWindow(event);
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: 'Import ShareX custom uploaders',
    filters: [{ name: 'ShareX custom uploader', extensions: ['sxcu', 'json'] }],
    properties: ['openFile', 'multiSelections'],
  });
  if (canceled || !filePaths.length) return null;
  const result = uploader.importFiles(filePaths);
  const next = settings.load();
  for (const other of BrowserWindow.getAllWindows()) other.webContents.send('settings:changed', next);
  return { ...result, settings: next };
});
ipcMain.handle('upload:remove', (_event, id) => {
  uploader.remove(id);
  return settings.load();
});

ipcMain.on('toast:done', () => toast.hide());
ipcMain.on('toast:activate', () => toast.activate());
ipcMain.on('toast:edit', () => toast.edit());
ipcMain.on('toast:drag', (event) => toast.drag(event.sender));

ipcMain.handle('theme:get', () => theme.payload());

ipcMain.handle('app:version', () => app.getVersion());
ipcMain.handle('app:check-updates', () => updater.check({ manual: true }));
ipcMain.handle('app:open-logs', () => logger.openFolder());
ipcMain.handle('app:report-problem', () => {
  report.open();
});
ipcMain.handle('report:info', () => report.info());
ipcMain.handle('report:send', (_event, input) => report.send(input));
ipcMain.handle('app:open-external', (_event, url) => {
  if (/^https?:\/\//i.test(url)) shell.openExternal(url);
});
ipcMain.on('app:quit', () => {
  quitting = true;
  app.quit();
});

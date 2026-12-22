// Screen recording, to MP4 or GIF, with nothing to install: no ffmpeg, no
// codec packs. The recording itself happens in a small control bar window -
// see src/recorder - which captures the monitor, cuts the rectangle out of it
// and either records that with Chromium's own MediaRecorder or hands the frames
// back here to be encoded as a GIF on a worker thread (gif-worker.cjs).
//
// Both the bar and the outline drawn around the recorded area are excluded
// from capture (WDA_EXCLUDEFROMCAPTURE), so neither ends up in the recording
// even where it overlaps it.
const { BrowserWindow, screen } = require('electron');
const { Worker } = require('node:worker_threads');
const fs = require('node:fs');
const path = require('node:path');
const settings = require('./settings.cjs');
const sources = require('./sources.cjs');
const tasks = require('./tasks.cjs');
const history = require('./history.cjs');
const windows = require('./windows.cjs');
const theme = require('./theme.cjs');
const inputwatch = require('./inputwatch.cjs');
const trim = require('./trim.cjs');
const { runPowerShell, psQuote } = require('./helper.cjs');

const BAR_WIDTH = 284;
const BAR_HEIGHT = 44;
const OUTLINE = 2;

let session = null;
const listeners = new Set();
const onChange = (on) => {
  for (const listener of [...listeners]) listener(on);
};

const active = () => !!session;

// The rectangle, clamped to the one monitor it is mostly on: a capture stream
// is one monitor, and stitching several live is not worth what it costs.
function placeOnDisplay(rect) {
  const display = screen.getDisplayMatching(rect);
  const b = display.bounds;
  const x = Math.max(b.x, rect.x);
  const y = Math.max(b.y, rect.y);
  const right = Math.min(b.x + b.width, rect.x + rect.width);
  const bottom = Math.min(b.y + b.height, rect.y + rect.height);
  return { display, rect: { x, y, width: Math.max(16, right - x), height: Math.max(16, bottom - y) } };
}

// Below the area if there is room, above it if not, and inside its bottom edge
// for a recording that fills the screen.
function barBounds(rect, display) {
  const area = display.workArea;
  const x = Math.round(Math.min(Math.max(area.x + 8, rect.x + rect.width / 2 - BAR_WIDTH / 2), area.x + area.width - BAR_WIDTH - 8));
  let y = rect.y + rect.height + OUTLINE + 8;
  if (y + BAR_HEIGHT > area.y + area.height) y = rect.y - OUTLINE - 8 - BAR_HEIGHT;
  if (y < area.y) y = area.y + area.height - BAR_HEIGHT - 16;
  return { x, y: Math.round(y), width: BAR_WIDTH, height: BAR_HEIGHT };
}

function outlineWindow(rect) {
  const win = new BrowserWindow({
    x: rect.x - OUTLINE,
    y: rect.y - OUTLINE,
    width: rect.width + OUTLINE * 2,
    height: rect.height + OUTLINE * 2,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: false,
    focusable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    enableLargerThanScreen: true,
    webPreferences: { sandbox: true, javascript: false },
  });
  win.setIgnoreMouseEvents(true);
  win.setContentProtection(true);
  win.setAlwaysOnTop(true, 'screen-saver');
  const colour = theme.accent();
  const html = `<html><body style="margin:0;height:100vh;box-sizing:border-box;border:${OUTLINE}px dashed ${colour};background:transparent"></body></html>`;
  win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  win.once('ready-to-show', () => win.showInactive());
  return win;
}

function barWindow(bounds) {
  const win = new BrowserWindow({
    ...bounds,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // It records while the user is busy in other windows.
      backgroundThrottling: false,
    },
  });
  win.setContentProtection(true);
  win.setAlwaysOnTop(true, 'screen-saver');
  win.loadURL(windows.pageURL('recorder'));
  win.once('ready-to-show', () => win.showInactive());
  return win;
}

// Windows has a single always-on-top layer, and whichever topmost window came
// forward last wins it: Task Manager, a pinned video, another app's overlay.
// Set once at the start, the bar and the outline ended up under those, so while
// recording they are put back on top every so often. Turning always-on-top off
// and on again is what makes Windows raise them: setting it when it is already
// set does nothing. Neither step activates the window, so whatever the user is
// typing into keeps the focus. Both windows are excluded from capture, so this
// changes what the user sees, never what is recorded.
const RAISE_EVERY_MS = 750;

function keepOnTop(wins) {
  const raise = () => {
    for (const win of wins) {
      if (win.isDestroyed() || !win.isVisible()) continue;
      win.setAlwaysOnTop(false);
      win.setAlwaysOnTop(true, 'screen-saver');
    }
  };
  const timer = setInterval(raise, RAISE_EVERY_MS);
  timer.unref?.();
  return timer;
}

function gifWorker(filePath, width, height) {
  const source = fs.readFileSync(path.join(__dirname, 'gif-worker.cjs'), 'utf8');
  const worker = new Worker(source, { eval: true, workerData: { filePath, width, height } });
  worker.on('error', (err) => console.error('[recorder] gif worker failed', err.message));
  return worker;
}

// `rect` is in DIPs, as the overlay reports a selection.
async function start(rect) {
  if (session) return stop();
  const { display, rect: area } = placeOnDisplay(rect);
  const known = sources.cached().length ? sources.cached() : await sources.refresh();
  const source = known.find((item) => item.displayId === display.id);
  if (!source?.sourceId) {
    tasks.notify('Could not record', 'No capture source was available for that monitor.', { tone: 'warn' });
    return null;
  }

  const cfg = settings.load().recording;
  const format = cfg.format === 'gif' ? 'gif' : 'mp4';
  const extras = extrasOf(cfg);
  const bar = barWindow(barBounds(area, display));
  const outline = outlineWindow(area);
  session = {
    bar,
    outline,
    format,
    rect: area,
    worker: null,
    filePath: null,
    size: null,
    stopping: false,
    raising: keepOnTop([outline, bar]),
    watch: null,
  };
  onChange(true);
  watchInput(session, extras, display, area).catch((err) => console.warn('[recorder] input watch failed', err.message));

  // Closing the bar any other way - Alt+F4, the app quitting - abandons it.
  bar.on('closed', () => {
    if (session?.bar === bar && !session.stopping) cancel();
  });

  bar.webContents.once('did-finish-load', () => {
    bar.webContents.send('recorder:start', {
      sourceId: source.sourceId,
      display: display.bounds,
      rect: area,
      format,
      fps: cfg.fps,
      gifFps: cfg.gifFps,
      gifMaxWidth: cfg.gifMaxWidth,
      accent: theme.accent(),
      extras,
      trim: cfg.trim === true,
    });
  });
  return { recording: format };
}

// What the recording shows on top of the screen, from the settings.
function extrasOf(cfg) {
  const corners = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
  const sizes = ['small', 'medium', 'large'];
  return {
    clicks: cfg.showClicks === true,
    keys: ['shortcuts', 'all'].includes(cfg.showKeys) ? cfg.showKeys : 'off',
    webcam: cfg.webcam === true,
    webcamCorner: corners.includes(cfg.webcamCorner) ? cfg.webcamCorner : 'bottom-right',
    webcamSize: sizes.includes(cfg.webcamSize) ? cfg.webcamSize : 'medium',
  };
}

// The monitor in physical pixels, which is what the input helper reports in.
function physicalBounds(display) {
  try {
    return screen.dipToScreenRect(null, display.bounds);
  } catch {
    const f = display.scaleFactor || 1;
    const b = display.bounds;
    return { x: b.x * f, y: b.y * f, width: b.width * f, height: b.height * f };
  }
}

// Clicks and keys come from the input helper, which may still have to be
// built: the recording starts without waiting, and they show up once it runs.
async function watchInput(owner, extras, display, rect) {
  const clicks = extras.clicks;
  const keys = extras.keys !== 'off';
  if (!clicks && !keys) return;
  const place = { rect, display: display.bounds, pixels: physicalBounds(display) };
  const tracker = inputwatch.createKeyTracker(extras.keys);
  const send = (event) => {
    if (session !== owner || owner.bar.isDestroyed()) return;
    owner.bar.webContents.send('recorder:input', event);
  };
  const handle = await inputwatch.start({ clicks, keys }, (event) => {
    if (event.type === 'click') {
      const at = inputwatch.toArea(event, place);
      if (at) send({ type: 'click', button: event.button, ...at });
    } else if (event.type === 'keydown') {
      const label = tracker.down(event.vk, event.mods);
      if (label) send({ type: 'key', label });
    } else if (event.type === 'keyup') {
      const label = tracker.up(event.vk);
      if (label) send({ type: 'key', label });
    }
  });
  // The recording ended while the helper was starting.
  if (session !== owner) {
    handle?.stop();
    return;
  }
  if (!handle) {
    tasks.notify('Clicks and keys are not shown', 'The input helper could not start, so this recording goes ahead without them.', {
      tone: 'warn',
    });
    return;
  }
  owner.watch = handle;
}

// The bar has its stream and knows the output size.
function ready({ width, height }) {
  if (!session) return;
  session.size = { width, height };
  if (session.format === 'gif') {
    session.filePath = tasks.planFile({ width, height }, 'gif');
    session.worker = gifWorker(session.filePath, width, height);
  }
}

function frame(data, t) {
  if (!session?.worker) return;
  const owned = data.byteOffset === 0 && data.buffer.byteLength === data.byteLength;
  session.worker.postMessage({ type: 'frame', data, t }, owned ? [data.buffer] : []);
}

function stop() {
  if (!session || session.stopping) return;
  if (!session.bar.isDestroyed()) session.bar.webContents.send('recorder:stop');
}

function cleanup() {
  const ending = session;
  session = null;
  onChange(false);
  if (!ending) return;
  clearInterval(ending.raising);
  ending.watch?.stop();
  for (const win of [ending.bar, ending.outline]) if (win && !win.isDestroyed()) win.destroy();
  return ending;
}

function cancel() {
  const ending = cleanup();
  if (ending?.worker) {
    ending.worker.terminate().finally(() => {
      if (ending.filePath) fs.rm(ending.filePath, { force: true }, () => {});
    });
  }
}

function failed(message) {
  cleanup();
  tasks.notify('Could not record', message || 'The screen could not be captured.', { tone: 'warn' });
}

// Something the recording goes on without, such as the webcam.
function warn(message) {
  if (!session) return;
  tasks.notify('Recording without the webcam', message || 'The webcam could not be opened.', { tone: 'warn' });
}

// The recording is over: write it out, and tell the user it is theirs.
// `trim` opens the trimmer first: the bar's scissors, or the setting.
async function finish({ bytes, ext, duration = 0, thumbnail = null, trim: wantsTrim = false }) {
  if (!session) return;
  session.stopping = true;
  const ending = cleanup();
  let size = ending.size ?? { width: ending.rect.width, height: ending.rect.height };
  let filePath = ending.filePath;

  try {
    if (ending.format === 'gif') {
      await new Promise((resolve, reject) => {
        ending.worker.on('message', (msg) => {
          if (msg.type === 'done') resolve();
          if (msg.type === 'error') reject(new Error(msg.message));
        });
        ending.worker.postMessage({ type: 'end', t: duration });
      });
      ending.worker.terminate();
    } else {
      filePath = tasks.planFile(size, ext || 'mp4');
      await fs.promises.writeFile(filePath, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    }
  } catch (err) {
    console.error('[recorder] save failed', err);
    tasks.notify('Could not save the recording', err.message, { tone: 'warn' });
    return null;
  } finally {
    tasks.release(filePath);
  }

  if (wantsTrim) {
    const fps = ending.format === 'gif' ? settings.load().recording.gifFps : settings.load().recording.fps;
    const result = await trim.open({ filePath, duration, width: size.width, height: size.height, fps, gifWorker });
    if (result.action === 'discard') {
      await fs.promises.rm(filePath, { force: true }).catch(() => {});
      return null;
    }
    if (result.action === 'trimmed') {
      filePath = result.filePath;
      duration = result.duration ?? duration;
      thumbnail = result.thumbnail ?? thumbnail;
      // A crop changes the size too.
      size = { width: result.width ?? size.width, height: result.height ?? size.height };
    }
  }

  const entry = history.add({
    kind: 'recording',
    filePath,
    width: size.width,
    height: size.height,
    duration,
    source: 'record',
    thumbnail,
    // Nothing for the text index to read.
    text: '',
  });
  const main = windows.refs.main;
  if (main && !main.isDestroyed()) main.webContents.send('history:changed');

  const cfg = settings.load();
  if (cfg.recording.copyFile) copyFileToClipboard(filePath);
  const seconds = Math.max(1, Math.round(duration / 1000));
  const kb = (await fs.promises.stat(filePath)).size / 1024;
  const weight = kb > 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${Math.round(kb)} KB`;
  tasks.notify(cfg.recording.copyFile ? 'Recording copied' : 'Recording saved', `${path.basename(filePath)} - ${seconds}s, ${weight}`, {
    filePath,
    thumbnail,
  });
  return { filePath, entry };
}

// A GIF made from a video in the library, in the trimmer's GIF mode. The GIF
// joins the library on its own, and the video stays as it was.
async function makeGif(entry) {
  if (!entry?.filePath || /\.gif$/i.test(entry.filePath)) return null;
  if (!fs.existsSync(entry.filePath)) {
    tasks.notify('Could not make a GIF', 'The video is no longer where it was saved.', { tone: 'warn' });
    return null;
  }
  const cfg = settings.load().recording;
  const result = await trim.open({
    filePath: entry.filePath,
    duration: entry.duration,
    width: entry.width,
    height: entry.height,
    fps: cfg.gifFps,
    gifMaxWidth: cfg.gifMaxWidth,
    gifWorker,
    mode: 'gif',
  });
  if (result.action !== 'made') return null;
  const added = history.add({
    kind: 'recording',
    filePath: result.filePath,
    width: result.width ?? entry.width,
    height: result.height ?? entry.height,
    duration: result.duration ?? entry.duration,
    source: 'gif',
    thumbnail: result.thumbnail ?? entry.thumbnail,
    text: '',
  });
  const main = windows.refs.main;
  if (main && !main.isDestroyed()) main.webContents.send('history:changed');
  if (cfg.copyFile) copyFileToClipboard(result.filePath);
  const kb = (await fs.promises.stat(result.filePath)).size / 1024;
  const weight = kb > 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${Math.round(kb)} KB`;
  tasks.notify(cfg.copyFile ? 'GIF copied' : 'GIF saved', `${path.basename(result.filePath)} - ${weight}`, {
    filePath: result.filePath,
    thumbnail: result.thumbnail,
  });
  return { filePath: result.filePath, entry: added };
}

// A file, not a picture, on the clipboard - what Explorer puts there on Ctrl+C,
// and what a chat app takes as an attachment. Electron's clipboard has no file
// list of its own, so PowerShell is asked to do it; nothing waits on it.
function copyFileToClipboard(filePath) {
  if (process.platform !== 'win32') return;
  runPowerShell(`Set-Clipboard -LiteralPath ${psQuote(filePath)}`, 8000);
}

module.exports = {
  start,
  stop,
  cancel,
  ready,
  frame,
  finish,
  failed,
  warn,
  makeGif,
  active,
  copyFileToClipboard,
  // Told true when a recording starts and false when it ends, however it ends.
  // Returns a function that stops the telling.
  onChange: (handler) => {
    listeners.add(handler);
    return () => listeners.delete(handler);
  },
};

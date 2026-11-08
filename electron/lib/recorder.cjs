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
const { runPowerShell, psQuote } = require('./helper.cjs');

const BAR_WIDTH = 252;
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
  win.setAlwaysOnTop(true, 'pop-up-menu');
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
      sandbox: false,
      // It records while the user is busy in other windows.
      backgroundThrottling: false,
    },
  });
  win.setContentProtection(true);
  win.setAlwaysOnTop(true, 'pop-up-menu');
  win.loadURL(windows.pageURL('recorder'));
  win.once('ready-to-show', () => win.showInactive());
  return win;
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
  const bar = barWindow(barBounds(area, display));
  const outline = outlineWindow(area);
  session = { bar, outline, format, rect: area, worker: null, filePath: null, size: null, stopping: false };
  onChange(true);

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
    });
  });
  return { recording: format };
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

// The recording is over: write it out, and tell the user it is theirs.
async function finish({ bytes, ext, duration = 0, thumbnail = null }) {
  if (!session) return;
  session.stopping = true;
  const ending = cleanup();
  const size = ending.size ?? { width: ending.rect.width, height: ending.rect.height };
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
  active,
  copyFileToClipboard,
  // Told true when a recording starts and false when it ends, however it ends.
  // Returns a function that stops the telling.
  onChange: (handler) => {
    listeners.add(handler);
    return () => listeners.delete(handler);
  },
};

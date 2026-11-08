// WebP in and out.
//
// Electron's nativeImage reads and writes PNG and JPEG and nothing else, but
// Chromium itself does both for WebP. So the work is handed to a hidden page:
// pixels go in and WebP bytes come back, or the other way round. Measured at
// ~250ms for a lossless 2560x1440 capture, none of it on the main process.
//
// The page is a renderer process of its own, so like the confirmation card it
// is built when it is first needed and dropped once it has been idle a while.
// Somebody who saves PNG or JPEG never starts it at all.
const { BrowserWindow, ipcMain, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const windows = require('./windows.cjs');

const IDLE_CLOSE_MS = 30_000;
const JOB_TIMEOUT = 20_000;

let win = null;
let seq = 0;
let idleTimer = null;
const jobs = new Map(); // job id -> settle

function ensureWindow() {
  if (win && !win.isDestroyed()) return win;

  const built = new BrowserWindow({
    width: 200,
    height: 200,
    show: false,
    frame: false,
    skipTaskbar: true,
    focusable: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      // It is never shown, and a throttled page would sit on its jobs.
      backgroundThrottling: false,
    },
  });

  // Death counts as settled, or a page that fails to load would leave every
  // caller waiting on it for good.
  built.whenLoaded = new Promise((resolve) => {
    built.webContents.once('did-finish-load', () => resolve(true));
    built.webContents.once('did-fail-load', () => resolve(false));
    built.webContents.once('render-process-gone', () => resolve(false));
    built.once('closed', () => resolve(false));
  });
  built.webContents.on('render-process-gone', (_event, details) => {
    console.error('[codec] renderer gone:', details.reason);
    if (!built.isDestroyed()) built.destroy();
  });
  built.on('closed', () => {
    if (win === built) win = null;
    // Whoever was waiting on it is not going to get an answer.
    for (const settle of [...jobs.values()]) settle(null);
  });
  built.loadURL(windows.pageURL('codec'));

  win = built;
  return built;
}

function restIfIdle() {
  clearTimeout(idleTimer);
  if (jobs.size) return;
  idleTimer = setTimeout(() => {
    if (win && !win.isDestroyed() && !jobs.size) win.destroy();
  }, IDLE_CLOSE_MS);
}

// Resolves with the page's answer, or null when it could not give one.
async function run(job) {
  const target = ensureWindow();
  clearTimeout(idleTimer);
  const id = ++seq;
  const answer = new Promise((resolve) => {
    const timer = setTimeout(() => settle(null), JOB_TIMEOUT);
    const settle = (value) => {
      clearTimeout(timer);
      jobs.delete(id);
      restIfIdle();
      resolve(value);
    };
    jobs.set(id, settle);
  });
  if ((await target.whenLoaded) && !target.isDestroyed()) target.webContents.send('codec:job', { id, ...job });
  else jobs.get(id)?.(null);
  return answer;
}

ipcMain.on('codec:done', (_event, payload) => {
  if (payload?.error) console.error('[codec]', payload.error);
  jobs.get(payload?.id)?.(payload?.error ? null : payload);
});

const toBuffer = (view) => Buffer.from(view.buffer, view.byteOffset, view.byteLength);

// Raw BGRA pixels to WebP bytes, or null when they could not be encoded.
// `quality` runs 1-100, and 100 is lossless: every pixel comes back as it went
// in. That is not the small option, though - see webpQuality in settings.cjs.
async function encodeWebp(bitmap, width, height, quality = 90) {
  const level = Math.max(1, Math.min(100, Number(quality) || 90)) / 100;
  const done = await run({ op: 'encode', bitmap, width, height, quality: level });
  return done?.bytes ? toBuffer(done.bytes) : null;
}

// The bytes of a picture in any format Chromium reads, as a nativeImage. Null
// when they could not be decoded.
async function decode(bytes) {
  const done = await run({ op: 'decode', bytes });
  if (!done?.bitmap) return null;
  return nativeImage.createFromBitmap(toBuffer(done.bitmap), { width: done.width, height: done.height });
}

const isWebp = (filePath) => /\.webp$/i.test(filePath ?? '');

// A capture back off disk, whichever format it was saved in. Empty, like
// nativeImage.createFromPath, when the file cannot be read.
async function loadImage(filePath) {
  if (!isWebp(filePath)) return nativeImage.createFromPath(filePath);
  try {
    return (await decode(await fs.promises.readFile(filePath))) ?? nativeImage.createEmpty();
  } catch (err) {
    console.error('[codec] could not read', filePath, err.message);
    return nativeImage.createEmpty();
  }
}

module.exports = { encodeWebp, decode, loadImage, isWebp };

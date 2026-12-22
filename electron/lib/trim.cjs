// The trimmer: a window that opens when a recording stops, if asked for, to
// cut its start and end or crop its picture before it joins the library, the clipboard and the
// confirmation card. See src/trim for the page.
//
// The recording is already on disk at its final path when this opens, so
// nothing is lost however the window goes away; closing it keeps the whole
// recording. A trimmed version is written beside the file and renamed over
// it, so a trim that fails part way leaves the original as it was.
//
//   MP4  the page plays the kept range back into a canvas and records that,
//        in real time, with the same MediaRecorder the recording used.
//   GIF  the page decodes the kept frames and hands them back here, one at a
//        time, to the same encoder the recording used (gif-worker.cjs).
//
// The same window also makes a GIF from a video in the library (mode 'gif'):
// the part kept is played back, its frames go to that encoder, and the GIF is
// written beside the video, which is left as it is.
const { BrowserWindow, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const windows = require('./windows.cjs');

const jobs = new Map(); // webContents id -> job

const TITLEBAR = 36;
const CONTROLS = 150;

function windowBounds(width, height) {
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const maxW = Math.min(960, area.width * 0.75);
  const maxH = Math.min(560, area.height * 0.6);
  const scale = Math.min(1, maxW / Math.max(1, width), maxH / Math.max(1, height));
  const w = Math.round(Math.min(area.width, Math.max(740, width * scale + 32)));
  const h = Math.round(Math.min(area.height, Math.max(200, height * scale) + 24 + TITLEBAR + CONTROLS));
  return {
    width: w,
    height: h,
    x: Math.round(area.x + (area.width - w) / 2),
    y: Math.round(area.y + (area.height - h) / 2),
  };
}

const mimeFor = (format) => ({ gif: 'image/gif', webm: 'video/webm', mp4: 'video/mp4' })[format] ?? 'video/mp4';

// Opens the trimmer on a saved recording and waits for the user. Resolves to
//   { action: 'keep' }                                  the whole recording
//   { action: 'discard' }                               delete it
//   { action: 'trimmed', filePath, duration, thumbnail, width, height }
// or, in mode 'gif', to
//   { action: 'keep' }                                  no GIF after all
//   { action: 'made', filePath, duration, thumbnail, width, height }
// `gifWorker(filePath, width, height)` starts an encoder: recorder.cjs's own.
// `gifMaxWidth` caps a GIF made from a video, as it does a GIF recording.
function open({ filePath, duration, width, height, fps, gifWorker, mode = 'trim', gifMaxWidth = 1280 }) {
  return new Promise((resolve) => {
    const format = path.extname(filePath).slice(1).toLowerCase();
    const win = new BrowserWindow({
      ...windowBounds(width, height),
      show: false,
      frame: false,
      resizable: true,
      minWidth: 700,
      minHeight: 360,
      maximizable: false,
      fullscreenable: false,
      backgroundColor: '#16181c',
      title: mode === 'gif' ? 'Make a GIF' : 'Trim or crop recording',
      icon: path.join(__dirname, '..', 'icon.png'),
      webPreferences: { ...windows.baseWebPreferences(), backgroundThrottling: false },
    });
    windows.attachLogging(win, 'trim');
    const id = win.webContents.id;
    let settled = false;
    const job = {
      win,
      filePath,
      format,
      duration,
      width,
      height,
      fps,
      gifWorker,
      mode,
      gifMaxWidth,
      gifSize: null,
      worker: null,
      temp: null,
      settle(result) {
        if (settled) return;
        settled = true;
        resolve(result);
        if (!win.isDestroyed()) win.close();
      },
    };
    jobs.set(id, job);
    win.on('closed', () => {
      jobs.delete(id);
      dropTemp(job);
      job.settle({ action: 'keep' });
    });
    win.loadURL(windows.pageURL('trim'));
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return;
      win.show();
      win.focus();
    });
  });
}

function dropTemp(job) {
  if (job.worker) {
    job.worker.terminate().catch(() => {});
    job.worker = null;
  }
  if (job.temp) {
    fs.rm(job.temp, { force: true }, () => {});
    job.temp = null;
  }
}

const jobOf = (sender) => jobs.get(sender.id) ?? null;

async function payload(sender) {
  const job = jobOf(sender);
  if (!job) return null;
  const bytes = await fs.promises.readFile(job.filePath);
  return {
    format: job.format,
    mime: mimeFor(job.format),
    bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    duration: job.duration,
    width: job.width,
    height: job.height,
    fps: job.fps,
    name: path.basename(job.filePath),
    mode: job.mode,
    gifMaxWidth: job.gifMaxWidth,
  };
}

function decide(sender, action) {
  const job = jobOf(sender);
  if (!job) return false;
  // Making a GIF never deletes the video it is made from.
  job.settle({ action: action === 'discard' && job.mode !== 'gif' ? 'discard' : 'keep' });
  return true;
}

// The finished file is moved into place; its extension follows what was
// actually recorded, which is the same as before unless MP4 went missing.
async function replace(job, temp, ext) {
  const target = ext && ext !== job.format ? job.filePath.replace(/\.[^.\\/]+$/, `.${ext}`) : job.filePath;
  await fs.promises.rename(temp, target);
  if (target !== job.filePath) await fs.promises.rm(job.filePath, { force: true });
  return target;
}

async function saveVideo(sender, { bytes, ext, duration, thumbnail, width, height } = {}) {
  const job = jobOf(sender);
  if (!job) return { ok: false, error: 'The trimmer has closed.' };
  if (!bytes?.byteLength) return { ok: false, error: 'Nothing was recorded.' };
  job.temp = `${job.filePath}.trimming`;
  try {
    await fs.promises.writeFile(job.temp, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    const filePath = await replace(job, job.temp, ext);
    job.temp = null;
    job.settle({ action: 'trimmed', filePath, duration, thumbnail, width: width || job.width, height: height || job.height });
    return { ok: true };
  } catch (err) {
    console.error('[trim] could not save', err);
    dropTemp(job);
    return { ok: false, error: err.message };
  }
}

function gifBegin(sender, { width, height } = {}) {
  const job = jobOf(sender);
  if (!job || !job.gifWorker) return false;
  dropTemp(job);
  job.temp = `${job.filePath}.${job.mode === 'gif' ? 'making-gif' : 'trimming'}`;
  job.gifSize = { width: width || job.width, height: height || job.height };
  job.worker = job.gifWorker(job.temp, job.gifSize.width, job.gifSize.height);
  return true;
}

// Beside the video, with its name: clip.mp4 makes clip.gif, or clip-2.gif
// when that is taken.
function gifPathFor(videoPath) {
  const base = videoPath.replace(/\.[^.\\/]+$/, '');
  for (let n = 1; ; n += 1) {
    const candidate = `${base}${n === 1 ? '' : `-${n}`}.gif`;
    if (!fs.existsSync(candidate)) return candidate;
  }
}

// Resolves once the encoder has taken the frame, so the page never runs ahead
// of it with hundreds of megabytes of frames.
function gifFrame(sender, data, t) {
  const job = jobOf(sender);
  if (!job?.worker) return false;
  const worker = job.worker;
  return new Promise((resolve) => {
    const finish = (ok) => {
      worker.off('message', done);
      worker.off('exit', gone);
      resolve(ok);
    };
    const done = (msg) => {
      if (msg.type === 'ack' || msg.type === 'error') finish(msg.type === 'ack');
    };
    const gone = () => finish(false);
    worker.on('message', done);
    worker.on('exit', gone);
    const owned = data.byteOffset === 0 && data.buffer.byteLength === data.byteLength;
    worker.postMessage({ type: 'frame', data, t, ack: true }, owned ? [data.buffer] : []);
  });
}

async function gifEnd(sender, { t, thumbnail } = {}) {
  const job = jobOf(sender);
  if (!job?.worker) return { ok: false, error: 'The trimmer has closed.' };
  const worker = job.worker;
  try {
    await new Promise((resolve, reject) => {
      worker.on('message', (msg) => {
        if (msg.type === 'done') resolve();
        if (msg.type === 'error') reject(new Error(msg.message));
      });
      worker.once('exit', () => reject(new Error('The GIF encoder stopped.')));
      worker.postMessage({ type: 'end', t });
    });
    await worker.terminate();
    job.worker = null;
    if (job.mode === 'gif') {
      const filePath = gifPathFor(job.filePath);
      await fs.promises.rename(job.temp, filePath);
      job.temp = null;
      job.settle({ action: 'made', filePath, duration: t, thumbnail, ...job.gifSize });
      return { ok: true };
    }
    const filePath = await replace(job, job.temp, 'gif');
    job.temp = null;
    job.settle({ action: 'trimmed', filePath, duration: t, thumbnail, ...job.gifSize });
    return { ok: true };
  } catch (err) {
    console.error('[trim] could not save the GIF', err);
    dropTemp(job);
    return { ok: false, error: err.message };
  }
}

module.exports = { open, payload, decide, saveVideo, gifBegin, gifFrame, gifEnd, windowBounds, gifPathFor };

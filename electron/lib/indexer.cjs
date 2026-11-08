// Reads the text out of every capture, in the background, so the library can
// be searched by what was on screen.
//
// Nothing here is in a hurry and nothing waits on it. A new capture is left
// alone for a moment first - the clipboard, the file and the confirmation come
// before this - and captures are read several to a run, because nearly all of
// what a run costs is PowerShell starting up: see ocr.cjs.
const { app, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const history = require('./history.cjs');
const settings = require('./settings.cjs');
const windows = require('./windows.cjs');
const codec = require('./codec.cjs');
const ocr = require('./ocr.cjs');
const { encodeBitmap } = require('./png.cjs');

const BATCH = 8;
const SETTLE_MS = 1500;
// A page of dense text is a few thousand characters; past that it is noise that
// would be written back to disk with the history on every capture.
const MAX_TEXT = 4000;

// Captures just taken or just edited: id -> the picture, or a data URL of it.
// Only needed where there is no file the engine can open for itself.
const fresh = new Map();
// Captures whose file could not be read, so they are not tried again and again.
const unreadable = new Set();
let timer = null;
let running = false;
// The engine could not be run at all - no OCR language installed, say. There
// is no point asking again until the app is next started.
let unavailable = false;

const enabled = () =>
  process.platform === 'win32' && !unavailable && settings.load().general.indexText !== false;

function schedule() {
  if (running || timer) return;
  timer = setTimeout(() => {
    timer = null;
    run();
  }, SETTLE_MS);
}

// A capture that was just taken, or just changed in the editor.
function queue(id, source) {
  if (!id || !enabled()) return;
  fresh.set(id, source);
  schedule();
}

// Everything already in the library that has never been read.
function backfill() {
  if (enabled()) schedule();
}

let tempSeq = 0;

// The engine opens files, and only the formats Windows has a decoder for. A
// picture with no such file - one that only went to the clipboard, or a WebP -
// is written out as a PNG for it, encoded off the main thread.
async function tempFile(image) {
  if (!image || image.isEmpty()) return null;
  const { width, height } = image.getSize();
  const bytes = (await encodeBitmap(image.toBitmap(), width, height)) ?? image.toPNG();
  const file = path.join(app.getPath('temp'), `snapture-index-${process.pid}-${++tempSeq}.png`);
  await fs.promises.writeFile(file, bytes);
  return file;
}

const toImage = (source) => (typeof source === 'string' ? nativeImage.createFromDataURL(source) : source);

// Where the engine can read this capture from: its own file when that is a PNG
// or a JPEG, and a temporary copy otherwise. Null when it cannot be read yet,
// or at all.
async function readable(entry, source) {
  const onDisk = entry.filePath && !codec.isWebp(entry.filePath);
  if (onDisk) return { id: entry.id, file: entry.filePath };
  const image = source ? toImage(source) : entry.filePath ? await codec.loadImage(entry.filePath) : null;
  const file = await tempFile(image);
  return file ? { id: entry.id, file, temporary: true } : null;
}

async function nextBatch() {
  const batch = [];

  for (const [id, source] of [...fresh]) {
    if (batch.length >= BATCH) return batch;
    const entry = history.find(id);
    // Still being encoded: leave it queued and come back for it.
    if (entry?.filePath && history.pendingFiles.has(entry.filePath)) continue;
    fresh.delete(id);
    const item = entry && (await readable(entry, source));
    if (item) batch.push(item);
  }

  for (const entry of history.list()) {
    if (batch.length >= BATCH) break;
    if (typeof entry.text === 'string' || !entry.filePath) continue;
    if (unreadable.has(entry.id) || fresh.has(entry.id) || batch.some((item) => item.id === entry.id)) continue;
    if (history.pendingFiles.has(entry.filePath)) continue;
    const item = await readable(entry, null);
    if (item) batch.push(item);
    else unreadable.add(entry.id);
  }

  return batch;
}

async function run() {
  running = true;
  try {
    while (enabled()) {
      const batch = await nextBatch();
      if (!batch.length) break;
      const { texts, error } = await ocr.recognizeFiles(batch.map((item) => item.file));
      for (const item of batch) {
        if (item.temporary) fs.rm(item.file, { force: true }, () => {});
      }
      if (error) {
        unavailable = true;
        fresh.clear();
        break;
      }
      history.patchMany(batch.map((item, index) => [item.id, { text: texts[index].slice(0, MAX_TEXT) }]));
      const main = windows.refs.main;
      if (main && !main.isDestroyed()) main.webContents.send('history:indexed');
    }
  } catch (err) {
    console.error('[indexer] failed', err);
  } finally {
    running = false;
    // Whatever was still being written when we looked.
    if (fresh.size && enabled()) schedule();
  }
}

module.exports = { queue, backfill };

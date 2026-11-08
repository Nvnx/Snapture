// PNG encoding off the main thread.
//
// nativeImage.toPNG is synchronous: measured at ~120ms for a 2560x1440 capture,
// during which the main process answers nothing - not the next hotkey, not the
// confirmation card, not the editor asking for its picture. The encode is the
// one slow step nothing is waiting on, so it is handed to a worker thread.
//
// Starting that thread is ~90ms of its own, so it is kept for a run of captures
// and let go once they stop, like the other things an idle app has no use for.
const { Worker } = require('node:worker_threads');
const fs = require('node:fs');
const path = require('node:path');

const IDLE_CLOSE_MS = 30_000;

// Read through fs and run from source rather than by path, so it loads the same
// way from inside a packaged app.asar as it does from a checkout.
let source = null;
const workerSource = () => (source ??= fs.readFileSync(path.join(__dirname, 'png-worker.cjs'), 'utf8'));

let worker = null;
let idleTimer = null;
// Whoever is waiting, oldest first: the worker answers in the order it is asked.
const waiting = [];

function settleAll(thread) {
  if (thread !== worker) return;
  worker = null;
  for (const resolve of waiting.splice(0)) resolve(null);
}

function ensureWorker() {
  if (worker) return worker;
  const thread = new Worker(workerSource(), { eval: true });
  worker = thread;
  thread.on('message', (result) => {
    waiting.shift()?.(result ? Buffer.from(result.buffer, result.byteOffset, result.byteLength) : null);
    if (waiting.length) return;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (worker === thread && !waiting.length) {
        worker = null;
        thread.terminate();
      }
    }, IDLE_CLOSE_MS);
  });
  thread.on('error', (err) => {
    console.error('[png] worker failed', err.message);
    settleAll(thread);
  });
  thread.on('exit', () => settleAll(thread));
  // An app quitting does not wait for a thread that is only resting.
  thread.unref();
  return thread;
}

// Resolves with the PNG bytes, or null when the worker cannot take this picture
// (it has transparency, or the thread failed) and the caller should fall back
// to nativeImage.toPNG.
//
// `bitmap` is given away: where it owns its memory outright the pixels are
// moved to the worker rather than copied, and the caller's view of them is left
// empty. A whole-screen capture is 15MB that there is no reason to hold twice.
function encodeBitmap(bitmap, width, height) {
  return new Promise((resolve) => {
    let thread;
    try {
      thread = ensureWorker();
    } catch (err) {
      console.error('[png] worker unavailable', err.message);
      return resolve(null);
    }
    clearTimeout(idleTimer);
    waiting.push(resolve);
    const owned = bitmap.byteOffset === 0 && bitmap.buffer.byteLength === bitmap.byteLength;
    try {
      thread.postMessage({ bitmap, width, height }, owned ? [bitmap.buffer] : []);
    } catch {
      // Not every buffer can be moved; copying it is always allowed.
      thread.postMessage({ bitmap, width, height });
    }
  });
}

module.exports = { encodeBitmap };

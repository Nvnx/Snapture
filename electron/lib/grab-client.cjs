// Talks to the capture helper: see grabber.cjs for what that is and why. Kept
// free of anything Electron, because it runs in two places - the main process,
// for the captures that need no overlay, and the overlay's own preload, so a
// monitor's worth of pixels goes from the helper straight into the canvas it is
// shown on. Routed through the main process instead, those 15MB were copied
// three more times on the way and took 40ms longer to arrive.
const { spawn } = require('node:child_process');

const GRAB_TIMEOUT = 1000;
// A helper that keeps dying is left dead, and captures go back to the streams.
const RESTART_LIMIT = 3;

function connect(exePath) {
  let child = null;
  // True once the helper has answered a request: allowed to run, and past its
  // first-call start-up costs.
  let ready = false;
  let restarts = 0;
  let seq = 0;
  const pending = new Map(); // request id -> settle

  // The answer being read off the pipe. It arrives in 64KB pieces, so the body
  // is allocated once at its full size and filled in place.
  const head = Buffer.alloc(16);
  let headHave = 0;
  let body = null;
  let bodyHave = 0;

  function onData(chunk) {
    let at = 0;
    while (at < chunk.length) {
      if (!body) {
        const n = Math.min(16 - headHave, chunk.length - at);
        chunk.copy(head, headHave, at, at + n);
        headHave += n;
        at += n;
        if (headHave < 16) return;
        body = Buffer.allocUnsafe(head.readInt32LE(4) * head.readInt32LE(8) * 4);
        bodyHave = 0;
      } else {
        const n = Math.min(body.length - bodyHave, chunk.length - at);
        chunk.copy(body, bodyHave, at, at + n);
        bodyHave += n;
        at += n;
      }
      if (bodyHave === body.length) {
        const id = head.readInt32LE(0);
        const shot = body.length
          ? { bitmap: body, width: head.readInt32LE(4), height: head.readInt32LE(8), took: head.readInt32LE(12) }
          : null;
        body = null;
        headHave = 0;
        // Gone when the request timed out; the late answer is simply dropped.
        pending.get(id)?.(shot);
      }
    }
  }

  function onGone(proc) {
    if (child !== proc) return;
    child = null;
    ready = false;
    body = null;
    headHave = 0;
    for (const settle of [...pending.values()]) settle(null);
    if (++restarts > RESTART_LIMIT) return;
    setTimeout(launch, 500);
  }

  // Starts the helper and has it take one throwaway pixel, so the first real
  // capture does not pay for its start-up.
  async function launch() {
    try {
      const proc = spawn(exePath, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
      child = proc;
      proc.stdout.on('data', onData);
      proc.on('error', () => onGone(proc));
      proc.on('exit', () => onGone(proc));
      // Writing to a helper that has just died must not take the app with it.
      proc.stdin.on('error', () => {});
      ready = !!(await request('bgra', { x: 0, y: 0, width: 1, height: 1 }));
    } catch {
      ready = false;
    }
    return ready;
  }

  // `rect` is in physical pixels; `format` is 'bgra' for nativeImage or 'rgba'
  // for a canvas. Null when the helper cannot answer.
  function request(format, rect) {
    if (!child) return Promise.resolve(null);
    const id = (seq = (seq % 0x7fffffff) + 1);
    return new Promise((resolve) => {
      const timer = setTimeout(() => settle(null), GRAB_TIMEOUT);
      const settle = (shot) => {
        clearTimeout(timer);
        pending.delete(id);
        resolve(shot);
      };
      pending.set(id, settle);
      child.stdin.write(`${id} ${format} ${rect.x} ${rect.y} ${rect.width} ${rect.height}\n`);
    });
  }

  return {
    // Whether the first start worked.
    started: launch(),
    ready: () => ready,
    grab: (rect, format = 'bgra') => (ready ? request(format, rect) : Promise.resolve(null)),
    // The helper ends by itself when its stdin closes, which is also what
    // happens if this process dies without getting here.
    stop() {
      restarts = RESTART_LIMIT;
      ready = false;
      child?.stdin.end();
    },
  };
}

module.exports = { connect };

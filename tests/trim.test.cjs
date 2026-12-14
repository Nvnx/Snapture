const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Worker } = require('node:worker_threads');

const range = () => import('../src/trim/range.js');

test('clampRange keeps the handles inside the recording and apart', async () => {
  const { clampRange, MIN_LENGTH } = await range();
  assert.deepEqual(clampRange({ start: -50, end: 99999 }, 5000), { start: 0, end: 5000 });
  assert.deepEqual(clampRange({ start: 4900, end: 4950 }, 5000), { start: 5000 - MIN_LENGTH, end: 5000 });
  // A recording shorter than the minimum is kept whole.
  assert.deepEqual(clampRange({ start: 0, end: 100 }, 100), { start: 0, end: 100 });
});

test('moveHandle stops a handle short of the other one', async () => {
  const { moveHandle } = await range();
  const r = { start: 1000, end: 3000 };
  assert.deepEqual(moveHandle(r, 'start', 2900, 5000, 250), { start: 2750, end: 3000 });
  assert.deepEqual(moveHandle(r, 'start', -10, 5000, 250), { start: 0, end: 3000 });
  assert.deepEqual(moveHandle(r, 'end', 1100, 5000, 250), { start: 1000, end: 1250 });
  assert.deepEqual(moveHandle(r, 'end', 9000, 5000, 250), { start: 1000, end: 5000 });
});

test('isTrimmed ignores handles left a hair from the ends', async () => {
  const { isTrimmed } = await range();
  assert.equal(isTrimmed({ start: 0, end: 5000 }, 5000), false);
  assert.equal(isTrimmed({ start: 20, end: 4990 }, 5000), false);
  assert.equal(isTrimmed({ start: 500, end: 5000 }, 5000), true);
  assert.equal(isTrimmed({ start: 0, end: 4000 }, 5000), true);
});

test('formatTime', async () => {
  const { formatTime } = await range();
  assert.equal(formatTime(0), '0:00.0');
  assert.equal(formatTime(7449), '0:07.4');
  assert.equal(formatTime(62_050), '1:02.1');
  assert.equal(formatTime(3_727_400), '1:02:07.4');
});

test('framesInRange: the frame on screen at the start opens at 0', async () => {
  const { framesInRange } = await range();
  const frames = [
    { timestamp: 0, duration: 100 },
    { timestamp: 100, duration: 400 },
    { timestamp: 500, duration: 100 },
    { timestamp: 600, duration: 900 },
    { timestamp: 1500, duration: 100 },
  ];
  assert.deepEqual(framesInRange(frames, 250, 1000), {
    frames: [
      { index: 1, t: 0 },
      { index: 2, t: 250 },
      { index: 3, t: 350 },
    ],
    length: 750,
  });
  // A range inside one long frame keeps just that frame.
  assert.deepEqual(framesInRange(frames, 700, 1200), { frames: [{ index: 3, t: 0 }], length: 500 });
  // A start exactly on a frame boundary takes the frame starting there.
  assert.deepEqual(framesInRange(frames, 500, 600).frames, [{ index: 2, t: 0 }]);
});

test('frameAt finds the frame on screen', async () => {
  const { frameAt } = await range();
  const frames = [{ timestamp: 0 }, { timestamp: 100 }, { timestamp: 500 }];
  assert.equal(frameAt(frames, 0), 0);
  assert.equal(frameAt(frames, 99), 0);
  assert.equal(frameAt(frames, 100), 1);
  assert.equal(frameAt(frames, 9999), 2);
});

// The trimmer hands frames to the recording's own encoder and waits for each
// to be taken; a recording sends none of the acknowledgements.
test('the GIF encoder acknowledges frames only when asked, and writes a GIF', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapture-gif-'));
  const filePath = path.join(dir, 'out.gif');
  const width = 8;
  const height = 6;
  const worker = new Worker(path.join(__dirname, '..', 'electron', 'lib', 'gif-worker.cjs'), {
    workerData: { filePath, width, height },
  });
  const messages = [];
  worker.on('message', (msg) => messages.push(msg.type));
  const frame = (shade) => new Uint8Array(width * height * 4).fill(shade).map((v, i) => (i % 4 === 3 ? 255 : v));
  const acked = () =>
    new Promise((resolve) => {
      const done = (msg) => {
        if (msg.type !== 'ack') return;
        worker.off('message', done);
        resolve();
      };
      worker.on('message', done);
    });

  worker.postMessage({ type: 'frame', data: frame(10), t: 0 });
  const first = acked();
  worker.postMessage({ type: 'frame', data: frame(200), t: 100, ack: true });
  await first;
  const second = acked();
  // Unchanged: nothing is written for it, but it is still acknowledged.
  worker.postMessage({ type: 'frame', data: frame(200), t: 200, ack: true });
  await second;
  const done = new Promise((resolve) => worker.on('message', (msg) => msg.type === 'done' && resolve()));
  worker.postMessage({ type: 'end', t: 300 });
  await done;
  await worker.terminate();

  assert.deepEqual(messages, ['ack', 'ack', 'done']);
  const gif = fs.readFileSync(filePath);
  assert.equal(gif.subarray(0, 6).toString('latin1'), 'GIF89a');
  assert.equal(gif.readUInt16LE(6), width);
  assert.equal(gif[gif.length - 1], 0x3b);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('gifSizeOf caps a video GIF at the GIF width and keeps the sides even', async () => {
  const { gifSizeOf } = await range();
  assert.deepEqual(gifSizeOf(1920, 1080, 1280), { width: 1280, height: 720 });
  assert.deepEqual(gifSizeOf(801, 451, 1280), { width: 800, height: 450 });
  assert.deepEqual(gifSizeOf(3000, 1001, 1280), { width: 1280, height: 426 });
  assert.deepEqual(gifSizeOf(1, 1, 1280), { width: 2, height: 2 });
});

test('a GIF made from a video goes beside it, under a free name', () => {
  const trim = loadTrimModule();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapture-gifpath-'));
  const video = path.join(dir, 'clip.mp4');
  fs.writeFileSync(video, '');
  assert.equal(trim.gifPathFor(video), path.join(dir, 'clip.gif'));
  fs.writeFileSync(path.join(dir, 'clip.gif'), '');
  fs.writeFileSync(path.join(dir, 'clip-2.gif'), '');
  assert.equal(trim.gifPathFor(video), path.join(dir, 'clip-3.gif'));
  fs.rmSync(dir, { recursive: true, force: true });
});

// trim.cjs asks for electron and the window helpers, neither of which plain
// Node has; gifPathFor needs neither.
function loadTrimModule() {
  const Module = require('node:module');
  const real = Module._load;
  Module._load = function (request, ...rest) {
    if (request === 'electron') return { BrowserWindow: class {}, screen: {} };
    if (request === './windows.cjs') return {};
    return real.call(this, request, ...rest);
  };
  try {
    return require('../electron/lib/trim.cjs');
  } finally {
    Module._load = real;
  }
}

test('a crop stays inside the picture, on even pixels, and never too small', async () => {
  const { fullCrop, isCropped, moveCrop, resizeCrop, drawCrop, MIN_CROP } = await import('../src/trim/crop.js');
  const full = fullCrop(801, 451);
  assert.deepEqual(full, { x: 0, y: 0, w: 800, h: 450 });
  assert.equal(isCropped(full, 801, 451), false);

  const box = { x: 100, y: 50, w: 200, h: 100 };
  assert.equal(isCropped(box, 801, 451), true);
  assert.deepEqual(moveCrop(box, 11, -500, 801, 451), { x: 112, y: 0, w: 200, h: 100 });
  assert.deepEqual(moveCrop(box, 9999, 9999, 801, 451), { x: 600, y: 350, w: 200, h: 100 });

  assert.deepEqual(resizeCrop(box, 'se', 9999, 9999, 801, 451), { x: 100, y: 50, w: 700, h: 400 });
  assert.deepEqual(resizeCrop(box, 'nw', -5, -5, 801, 451), { x: 0, y: 0, w: 300, h: 150 });
  // Dragged past the far side, a handle stops short of it; the other axis stays.
  assert.deepEqual(resizeCrop(box, 'w', 9999, 0, 801, 451), { x: 300 - MIN_CROP, y: 50, w: MIN_CROP, h: 100 });

  // Drawn up and to the left gives the same box as down and to the right.
  const drawn = { x: 100, y: 50, w: 200, h: 100 };
  assert.deepEqual(drawCrop({ x: 100, y: 50 }, { x: 300, y: 150 }, 801, 451), drawn);
  assert.deepEqual(drawCrop({ x: 300, y: 150 }, { x: 100, y: 50 }, 801, 451), drawn);
  assert.deepEqual(drawCrop({ x: 799, y: 449 }, { x: 801, y: 460 }, 801, 451), { x: 800 - MIN_CROP, y: 450 - MIN_CROP, w: MIN_CROP, h: MIN_CROP });
  // A picture smaller than the minimum can still only be kept whole.
  assert.deepEqual(resizeCrop(fullCrop(20, 20), 'e', 4, 0, 20, 20), { x: 0, y: 0, w: 20, h: 20 });
});

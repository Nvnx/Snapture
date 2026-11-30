const test = require('node:test');
const assert = require('node:assert/strict');
require('./support/fake-electron.cjs');
const { rowsOf, offsetBetween, stitch } = require('../electron/lib/scroll.cjs');

const WIDTH = 8;

// A frame showing `height` rows of a long page from row `from`, under a fixed
// header and over a fixed footer. Every page row has a colour of its own, and
// varies across the row so no row counts as blank.
function frame(from, height, { header = 0, footer = 0 } = {}) {
  const px = new Uint32Array(WIDTH * height);
  for (let y = 0; y < height; y += 1) {
    let colour;
    if (y < header) colour = 0xff0000 + y * 16;
    else if (y >= height - footer) colour = 0x00ff00 + y * 16;
    else colour = 0x100000 + (from + y) * 977;
    for (let x = 0; x < WIDTH; x += 1) px[y * WIDTH + x] = colour + x;
  }
  return { bitmap: Buffer.from(px.buffer), width: WIDTH, height };
}

const firstPixel = (shot, y) => shot.bitmap.readUInt32LE(y * WIDTH * 4);

test('finds how far the page scrolled', () => {
  assert.deepEqual(offsetBetween(rowsOf(frame(0, 40)), rowsOf(frame(12, 40))), { shift: 12, top: 0, bottom: 0 });
});

test('nothing moved: null', () => {
  assert.equal(offsetBetween(rowsOf(frame(0, 40)), rowsOf(frame(0, 40))), null);
});

test('a sticky header and footer are recognised as fixed', () => {
  const opts = { header: 5, footer: 4 };
  assert.deepEqual(offsetBetween(rowsOf(frame(0, 60, opts)), rowsOf(frame(10, 60, opts))), { shift: 10, top: 5, bottom: 4 });
});

test('stitch builds one tall picture with the footer once', () => {
  const opts = { footer: 4 };
  const frames = [frame(0, 30, opts), frame(10, 30, opts), frame(20, 30, opts)];
  const steps = [1, 2].map((i) => offsetBetween(rowsOf(frames[i - 1]), rowsOf(frames[i])));
  const out = stitch(frames, steps);
  assert.equal(out.width, WIDTH);
  assert.equal(out.height, 30 + 10 + 10);
  // The page reads on without a seam...
  for (let y = 0; y < out.height - 4; y += 1) assert.equal(firstPixel(out, y), 0x100000 + y * 977, `row ${y}`);
  // ...and ends with the footer, once.
  assert.equal(firstPixel(out, out.height - 4), 0x00ff00 + 26 * 16);
});

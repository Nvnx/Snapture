const test = require('node:test');
const assert = require('node:assert/strict');
require('./support/fake-electron.cjs');
const { parse, toArea, keyName, createKeyTracker } = require('../electron/lib/inputwatch.cjs');

const CTRL = 0xa2;
const SHIFT = 0xa0;
const WIN = 0x5b;
const A = 0x41;
const S = 0x53;

test('parse: the helper lines, and nonsense ignored', () => {
  assert.deepEqual(parse('ready'), { type: 'ready' });
  assert.deepEqual(parse('d L -120 340\r'), { type: 'click', button: 'L', x: -120, y: 340 });
  assert.deepEqual(parse('k 83 1'), { type: 'keydown', vk: 83, mods: 1 });
  assert.deepEqual(parse('K 83'), { type: 'keyup', vk: 83 });
  assert.equal(parse('d L x y'), null);
  assert.equal(parse('hello'), null);
});

test('key names: letters, digits, F-keys, numpad and punctuation', () => {
  assert.equal(keyName(A), 'A');
  assert.equal(keyName(0x37), '7');
  assert.equal(keyName(0x7b), 'F12');
  assert.equal(keyName(0x63), 'Num 3');
  assert.equal(keyName(0x1b), 'Esc');
  assert.equal(keyName(0x25), '←');
  assert.equal(keyName(0xbe), '.');
  assert.equal(keyName(CTRL), 'Ctrl');
  assert.equal(keyName(0xff), null);
});

test('shortcuts mode never shows typing, with or without Shift', () => {
  const keys = createKeyTracker('shortcuts');
  assert.equal(keys.down(A, 0), null);
  keys.up(A);
  assert.equal(keys.down(A, 4), null);
  keys.up(A);
  assert.equal(keys.down(0x31, 0), null);
});

test('shortcuts mode shows combinations and command keys', () => {
  const keys = createKeyTracker('shortcuts');
  assert.equal(keys.down(CTRL, 0), null);
  assert.equal(keys.down(S, 1), 'Ctrl + S');
  keys.up(S);
  assert.equal(keys.up(CTRL), null);
  assert.equal(keys.down(S, 1 | 4), 'Ctrl + Shift + S');
  keys.up(S);
  assert.equal(keys.down(0x0d, 0), 'Enter');
  keys.up(0x0d);
  assert.equal(keys.down(0x09, 4), 'Shift + Tab');
});

test('a key held down is shown once, not once per repeat', () => {
  const keys = createKeyTracker('all');
  assert.equal(keys.down(A, 0), 'A');
  assert.equal(keys.down(A, 0), null);
  assert.equal(keys.down(A, 0), null);
  keys.up(A);
  assert.equal(keys.down(A, 0), 'A');
});

test('a modifier pressed alone: Win always, the others only with every key', () => {
  const shortcuts = createKeyTracker('shortcuts');
  shortcuts.down(WIN, 8);
  assert.equal(shortcuts.up(WIN), 'Win');
  shortcuts.down(SHIFT, 4);
  assert.equal(shortcuts.up(SHIFT), null);

  const all = createKeyTracker('all');
  all.down(SHIFT, 4);
  assert.equal(all.up(SHIFT), 'Shift');
  // Not alone: it was part of Shift + A.
  all.down(SHIFT, 4);
  assert.equal(all.down(A, 4), 'Shift + A');
  all.up(A);
  assert.equal(all.up(SHIFT), null);
});

test('toArea: physical pixels to a fraction of the recorded area, at 150% scaling', () => {
  // A second monitor to the right of a 1920-wide one, at 150%.
  const display = { x: 1920, y: 0, width: 1280, height: 720 };
  const pixels = { x: 1920, y: 0, width: 1920, height: 1080 };
  const rect = { x: 2020, y: 100, width: 400, height: 200 };
  // The area's corner is 100 DIPs in: 150 physical pixels.
  assert.deepEqual(toArea({ x: 1920 + 150, y: 150 }, { rect, display, pixels }), { x: 0, y: 0 });
  assert.deepEqual(toArea({ x: 1920 + 150 + 300, y: 150 + 150 }, { rect, display, pixels }), { x: 0.5, y: 0.5 });
  assert.equal(toArea({ x: 100, y: 100 }, { rect, display, pixels }), null);
});

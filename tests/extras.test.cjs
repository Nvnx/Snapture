const test = require('node:test');
const assert = require('node:assert/strict');

const extras = () => import('../src/recorder/extras.js');

test('the webcam bubble sits in its corner, inside the frame', async () => {
  const { webcamPlacement } = await extras();
  const br = webcamPlacement(1920, 1080, 'bottom-right', 'medium');
  assert.ok(br.size > 250 && br.size < 350);
  assert.ok(br.x + br.size < 1920 && br.y + br.size < 1080);
  assert.ok(br.x > 1920 / 2 && br.y > 1080 / 2);

  const tl = webcamPlacement(1920, 1080, 'top-left', 'small');
  assert.ok(tl.x < 100 && tl.y < 100);
  assert.ok(tl.size < br.size);

  // A small recording still gets a bubble that fits.
  const tiny = webcamPlacement(120, 80, 'top-right', 'large');
  assert.ok(tiny.size >= 1 && tiny.x + tiny.size <= 120 && tiny.y >= 0 && tiny.y + tiny.size <= 80);
});

test('keys: a repeat counts up, at most three stay, old ones go', async () => {
  const { pushKey, keyText } = await extras();
  let list = [];
  list = pushKey(list, 'Ctrl + C', 0);
  list = pushKey(list, 'Ctrl + C', 100);
  assert.equal(list.length, 1);
  assert.equal(keyText(list[0]), 'Ctrl + C  ×2');
  list = pushKey(list, 'Ctrl + V', 200);
  list = pushKey(list, 'Enter', 300);
  list = pushKey(list, 'Esc', 400);
  assert.deepEqual(list.map((item) => item.label), ['Ctrl + V', 'Enter', 'Esc']);
  list = pushKey(list, 'Tab', 5000);
  assert.deepEqual(list.map((item) => item.label), ['Tab']);
  assert.equal(keyText(list[0]), 'Tab');
});

test('sizes scale with the frame, within limits', async () => {
  const { unitFor } = await extras();
  assert.equal(unitFor(1280, 720), 1);
  assert.equal(unitFor(100, 50), 0.55);
  assert.equal(unitFor(7680, 4320), 2.2);
});

test('the camera picture is cut to its middle square', async () => {
  const { coverSquare } = await extras();
  assert.deepEqual(coverSquare(640, 480), { sx: 80, sy: 0, side: 480 });
  assert.deepEqual(coverSquare(480, 640), { sx: 0, sy: 80, side: 480 });
});

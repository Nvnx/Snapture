const test = require('node:test');
const assert = require('node:assert/strict');
require('./support/fake-electron.cjs');
const { findIn } = require('../electron/lib/redact.cjs');

// One line of OCR words, one every 60px.
const line = (text) =>
  text.split(' ').map((word, i) => ({ text: word, line: 0, x: i * 60, y: 0, width: 50, height: 20 }));

const kinds = (text) => findIn(line(text)).map((box) => box.kind);

test('finds emails, keys, JWTs and labelled secrets', () => {
  assert.deepEqual(kinds('mail me at someone@example.com today'), ['email']);
  assert.deepEqual(kinds('ghp_abcdefghijklmnopqrstuvwxyz0123'), ['key']);
  assert.deepEqual(kinds('AKIAABCDEFGHIJKLMNOP'), ['key']);
  assert.deepEqual(kinds('eyJhbGciOi.eyJzdWIiOi.SflKxwRJSM'), ['jwt']);
  assert.deepEqual(kinds('password: hunter22'), ['secret']);
});

test('a labelled secret covers the value, not the label', () => {
  const [box] = findIn(line('password: hunter22'));
  // "hunter22" is the second word, at x = 60; the label is left readable.
  assert.ok(box.x > 0 && box.x <= 60, `box starts at ${box.x}`);
});

test('card numbers need a valid Luhn checksum', () => {
  assert.deepEqual(kinds('4111 1111 1111 1111'), ['card']);
  assert.deepEqual(kinds('4111 1111 1111 1112'), []);
});

test('loopback addresses are left alone', () => {
  assert.deepEqual(kinds('server 203.0.113.9 up'), ['ip']);
  assert.deepEqual(kinds('server 127.0.0.1 up'), []);
});

test('a git commit id is not treated as a token', () => {
  assert.deepEqual(kinds('commit 3305554a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e'), []);
});

test('ordinary text has nothing to hide', () => {
  assert.deepEqual(kinds('The quick brown fox jumps over the lazy dog'), []);
});

test('boxes are padded so no stroke peeks out', () => {
  const [box] = findIn(line('someone@example.com'));
  assert.ok(box.x < 0 && box.y < 0 && box.width > 50 && box.height > 20);
});

test('keys still match when the OCR splits or misreads them', () => {
  // An underscore read as the gap between two words.
  assert.deepEqual(kinds('sk_test 51NxDemoKeyR7wQpL2vZ9mK4aB8cT'), ['key']);
  assert.deepEqual(kinds('ghp abcdefghijklmnopqrstuvwxyz0123'), ['key']);
  // A capital I read as a lowercase l.
  assert.deepEqual(kinds('AKIAlOSFODNN7EXAMPLE'), ['key']);
});

// A two-column table as the OCR reports it: each label and each value a line
// of its own, matched up only by sitting on the same row.
const cell = (text, line, x, y) => ({ text, line, x, y, width: text.length * 10, height: 20 });

test('a value beside a secret label is covered', () => {
  const words = [cell('API', 0, 0, 100), cell('key', 0, 40, 100), cell('Qx7Lm2', 1, 300, 102), cell('Server', 2, 0, 140), cell('db1', 3, 300, 140)];
  const boxes = findIn(words, 800);
  assert.equal(boxes.length, 1);
  assert.equal(boxes[0].kind, 'secret');
  assert.ok(boxes[0].x < 300 && boxes[0].x + boxes[0].width > 360, 'covers Qx7Lm2');
  assert.ok(boxes[0].y < 102 && boxes[0].y + boxes[0].height > 122);
});

test('a secret label with no value read covers the rest of its row', () => {
  // Long random strings are what the engine most often drops altogether.
  const words = [cell('Access', 0, 0, 100), cell('key', 0, 70, 100), cell('Contact', 1, 0, 140)];
  const [box] = findIn(words, 800);
  assert.equal(box.kind, 'secret');
  assert.ok(box.x > 100 && box.x + box.width >= 800, `box ${box.x}..${box.x + box.width}`);
  assert.ok(box.y <= 100 && box.y + box.height >= 120);
});

test('a secret named in a sentence is not a label', () => {
  assert.deepEqual(kinds('Rotate your API key every month'), []);
});

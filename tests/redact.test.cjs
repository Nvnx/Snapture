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

const test = require('node:test');
const assert = require('node:assert/strict');
require('./support/fake-electron.cjs');
const { expandPattern, extensionFor } = require('../electron/lib/tasks.cjs');

test('expandPattern fills date, size and app tokens', () => {
  const name = expandPattern('%Y-%M-%D_%h-%m-%s_%ms %widthx%height %pn', { width: 800, height: 600 });
  assert.match(name, /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}_\d{3} 800x600 Snapture$/);
});

test('%ms is not eaten by %m', () => {
  assert.match(expandPattern('%ms'), /^\d{3}$/);
});

test('characters Windows forbids in file names are replaced', () => {
  assert.equal(expandPattern('a<b>c:d"e/f\\g|h?i*j'), 'a-b-c-d-e-f-g-h-i-j');
});

test('an empty pattern falls back to the default, and a blank result to "capture"', () => {
  assert.match(expandPattern(''), /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}$/);
  assert.equal(expandPattern('   '), 'capture');
});

test('long names are cut to 180 characters', () => {
  assert.equal(expandPattern('x'.repeat(400)).length, 180);
});

test('extensionFor maps formats and defaults to png', () => {
  assert.equal(extensionFor('JPG'), 'jpg');
  assert.equal(extensionFor('webp'), 'webp');
  assert.equal(extensionFor('bmp'), 'png');
});

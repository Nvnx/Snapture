const test = require('node:test');
const assert = require('node:assert/strict');
require('./support/fake-electron.cjs');
const qr = require('../electron/lib/qr.cjs');
const { render } = require('./support/qr-encode.cjs');

test('reads a link out of a QR code and calls it a link', () => {
  const found = qr.decode(render('https://example.com/path?q=1'));
  assert.deepEqual(found, { text: 'https://example.com/path?q=1', kind: 'link' });
});

test('reads plain text, including text that is not ASCII', () => {
  const found = qr.decode(render('Wi-Fi: Café 42'));
  assert.equal(found.text, 'Wi-Fi: Café 42');
  assert.equal(found.kind, 'text');
});

test('finds a code inside a larger selection', () => {
  const shot = render('https://snapture.example/x', { width: 900, height: 600, at: { x: 520, y: 260 }, background: 235 });
  assert.equal(qr.decode(shot)?.text, 'https://snapture.example/x');
});

test('a code drawn one pixel per module is scaled up until it reads', () => {
  const found = qr.decode(render('tiny', { scale: 1 }));
  assert.equal(found?.text, 'tiny');
});

test('light-on-dark codes read too', () => {
  assert.equal(qr.decode(render('dark mode', { invert: true }))?.text, 'dark mode');
});

test('no code, or nothing to read, is null', () => {
  const blank = { bitmap: Buffer.alloc(200 * 200 * 4, 255), width: 200, height: 200 };
  assert.equal(qr.decode(blank), null);
  assert.equal(qr.decode(null), null);
  assert.equal(qr.decode({ bitmap: Buffer.alloc(16), width: 2, height: 2 }), null);
});

test('BGRA comes out as RGBA, opaque', () => {
  const rgba = qr.toRGBA(Uint8Array.from([10, 20, 30, 0]), 1, 1);
  assert.deepEqual([...rgba], [30, 20, 10, 255]);
});

test('classify: web addresses are links, everything else is text', () => {
  assert.equal(qr.classify('http://a.b'), 'link');
  assert.equal(qr.classify('  HTTPS://example.com/x  '), 'link');
  assert.equal(qr.classify('www.example.com'), 'link');
  assert.equal(qr.classify('javascript:alert(1)'), 'text');
  assert.equal(qr.classify('WIFI:S:home;T:WPA;P:secret;;'), 'text');
  assert.equal(qr.classify('https://has space.com'), 'text');
});

test('preview cuts long text and counts the other lines', () => {
  assert.equal(qr.preview('one\ntwo\nthree'), 'one  (+2 more lines)');
  const long = qr.preview('x'.repeat(200), 10);
  assert.equal([...long].length, 10);
  assert.ok(long.endsWith('…'));
});

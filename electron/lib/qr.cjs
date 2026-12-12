// Reads a QR code out of a capture: the overlay's Q key. Chromium's own
// BarcodeDetector is not there on Windows, so the decoding is jsQR's, a small
// pure-JS reader with no dependencies of its own.
//
// It runs on the main process, but only when asked for, on a selection, and a
// QR code is usually a small part of the screen: a few tens of milliseconds for
// a typical selection, a few hundred for a whole 4K monitor.
const jsQR = require('jsqr');

// A capture arrives as BGRA (see tasks.decode); jsQR wants RGBA. Its
// greyscale weighs the channels differently, so the swap is worth doing.
function toRGBA(bitmap, width, height, format = 'bgra') {
  const count = width * height * 4;
  const out = new Uint8ClampedArray(count);
  if (format === 'rgba') {
    out.set(bitmap.subarray(0, count));
    return out;
  }
  for (let i = 0; i < count; i += 4) {
    out[i] = bitmap[i + 2];
    out[i + 1] = bitmap[i + 1];
    out[i + 2] = bitmap[i];
    out[i + 3] = 255;
  }
  return out;
}

// Nearest-neighbour scale. A code captured off a screen can be drawn with one
// pixel per module, which is too fine for jsQR's binariser to find its finder
// patterns; doubling it gives it the edges it looks for.
function scale(rgba, width, height, factor) {
  const w = Math.max(1, Math.round(width * factor));
  const h = Math.max(1, Math.round(height * factor));
  const out = new Uint8ClampedArray(w * h * 4);
  const src = new Uint32Array(rgba.buffer, rgba.byteOffset, width * height);
  const dst = new Uint32Array(out.buffer);
  for (let y = 0; y < h; y += 1) {
    const sy = Math.min(height - 1, Math.floor(y / factor)) * width;
    for (let x = 0; x < w; x += 1) dst[y * w + x] = src[sy + Math.min(width - 1, Math.floor(x / factor))];
  }
  return { rgba: out, width: w, height: h };
}

// The sizes worth trying, in order: as captured, then larger for a small
// selection, or smaller for a very large one.
function attempts(width, height) {
  const longest = Math.max(width, height);
  const list = [1];
  if (longest <= 600) list.push(2, 3);
  else if (longest > 2400) list.push(0.5);
  return list;
}

// What a decoded code is: something to open, or just text.
function classify(text) {
  const value = String(text ?? '').trim();
  if (/^https?:\/\/\S+$/i.test(value)) return 'link';
  if (/^www\.[^\s.]+\.\S+$/i.test(value)) return 'link';
  return 'text';
}

// `shot` is { bitmap, width, height } in BGRA, as the overlay hands it over.
// Returns { text, kind } or null when there is no readable code.
function decode(shot, { format = 'bgra' } = {}) {
  if (!shot?.bitmap) return null;
  const { width, height } = shot;
  if (!(width >= 8 && height >= 8)) return null;
  const bitmap = shot.bitmap instanceof Uint8Array ? shot.bitmap : new Uint8Array(shot.bitmap);
  const base = toRGBA(bitmap, width, height, format);
  for (const factor of attempts(width, height)) {
    const img = factor === 1 ? { rgba: base, width, height } : scale(base, width, height, factor);
    let found = null;
    try {
      found = jsQR(img.rgba, img.width, img.height, { inversionAttempts: 'attemptBoth' });
    } catch (err) {
      console.warn('[qr] decoder failed', err?.message ?? err);
    }
    // An empty payload is a code, but not one worth copying.
    if (found && found.data) return { text: found.data, kind: classify(found.data) };
  }
  return null;
}

// One line for the confirmation card: long text is cut, extra lines counted.
function preview(text, max = 80) {
  const lines = String(text).split(/\r?\n/);
  let first = lines[0];
  if ([...first].length > max) first = `${[...first].slice(0, max - 1).join('')}…`;
  return lines.length > 1 ? `${first}  (+${lines.length - 1} more lines)` : first;
}

module.exports = { decode, classify, preview, toRGBA, attempts };

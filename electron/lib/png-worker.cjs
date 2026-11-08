// Runs in a worker thread: turns raw BGRA pixels into PNG bytes. See png.cjs.
const { parentPort } = require('node:worker_threads');
const zlib = require('node:zlib');

function chunk(type, data) {
  const out = Buffer.allocUnsafe(data.length + 12);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE(zlib.crc32(out.subarray(4, data.length + 8)), data.length + 8);
  return out;
}

// 24-bit RGB, one filter per row, with the choice made by counting rather than
// by trying them all. Screenshots are mostly flat colour and repeated rows, and
// on our captures this came within 1.4% of the size of trying all five filters
// on every row, in under a third of the time. A row identical to the one above
// is settled by the comparison alone. Returns null when the picture is not
// fully opaque; the caller has an encoder that handles alpha.
function encode(bgra, width, height) {
  // Read a pixel at a time, which takes four-byte alignment.
  const bytes = bgra.byteOffset % 4 ? new Uint8Array(bgra) : bgra;
  const px = new Uint32Array(bytes.buffer, bytes.byteOffset, width * height);
  for (let i = 0; i < px.length; i += 1) if (px[i] < 0xff000000) return null;

  const stride = width * 3 + 1;
  const raw = Buffer.allocUnsafe(stride * height);

  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    const above = row - width;
    let at = y * stride;

    let same = y > 0;
    for (let i = 0; same && i < width; i += 1) same = px[row + i] === px[above + i];
    if (same) {
      raw[at] = 2;
      raw.fill(0, at + 1, at + stride);
      continue;
    }

    // The filter that leaves more of the row as zeros.
    let left = 0;
    let up = 0;
    for (let i = 1; i < width; i += 1) {
      const v = px[row + i];
      if (v === px[row + i - 1]) left += 1;
      if (y > 0 && v === px[above + i]) up += 1;
    }

    let src = row * 4;
    if (up > left) {
      raw[at++] = 2;
      const past = src - width * 4;
      for (let i = 0; i < width * 4; i += 4, at += 3) {
        raw[at] = bytes[src + i + 2] - bytes[past + i + 2];
        raw[at + 1] = bytes[src + i + 1] - bytes[past + i + 1];
        raw[at + 2] = bytes[src + i] - bytes[past + i];
      }
    } else {
      raw[at++] = 1;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let i = 0; i < width; i += 1, src += 4, at += 3) {
        const nr = bytes[src + 2];
        const ng = bytes[src + 1];
        const nb = bytes[src];
        raw[at] = nr - r;
        raw[at + 1] = ng - g;
        raw[at + 2] = nb - b;
        r = nr;
        g = ng;
        b = nb;
      }
    }
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // colour type: RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

parentPort.on('message', ({ bitmap, width, height }) => {
  const png = encode(bitmap, width, height);
  // A copy of its own to move across: a small Buffer shares memory with others.
  const out = png && new Uint8Array(png.buffer, png.byteOffset, png.byteLength).slice();
  parentPort.postMessage(out, out ? [out.buffer] : []);
});

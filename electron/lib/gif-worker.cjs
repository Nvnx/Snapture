// Runs in a worker thread: turns a stream of RGBA frames into an animated GIF,
// written to disk as it goes, so a long recording never sits in memory whole.
// See recorder.cjs.
//
// Screen recordings are mostly still, so each frame is cut down to the
// rectangle that changed since the one before, and inside that rectangle every
// pixel that did not change is left transparent - what was there shows
// through. A frame that changed nothing at all is not written; the one before
// it simply stays up longer. A cursor blinking in an editor costs a few hundred
// bytes a frame, not a whole screenful.
//
// Colour: a frame with 256 colours or fewer - most of a desktop UI - keeps its
// colours exactly. Past that, the most common colours are kept, averaged over
// 5-bit-per-channel buckets, and everything else goes to its nearest.
const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs');

const { filePath, width, height } = workerData;
const fd = fs.openSync(filePath, 'w');

let prev = null; // the last frame written, as RGBA words
let pending = null; // { image: Buffer, transparent: bool, t: ms }
let lastTime = 0;
let bytes = 0;

function write(buffer) {
  fs.writeSync(fd, buffer);
  bytes += buffer.length;
}

/* --------------------------------------------------------------- output */

class Out {
  constructor(size = 1 << 16) {
    this.buf = Buffer.allocUnsafe(size);
    this.at = 0;
  }
  ensure(n) {
    if (this.at + n <= this.buf.length) return;
    const next = Buffer.allocUnsafe(Math.max(this.buf.length * 2, this.at + n));
    this.buf.copy(next, 0, 0, this.at);
    this.buf = next;
  }
  byte(b) {
    this.ensure(1);
    this.buf[this.at++] = b;
  }
  u16(v) {
    this.ensure(2);
    this.buf[this.at++] = v & 0xff;
    this.buf[this.at++] = (v >> 8) & 0xff;
  }
  bytes(list) {
    this.ensure(list.length);
    for (const b of list) this.buf[this.at++] = b;
  }
  done() {
    return this.buf.subarray(0, this.at);
  }
}

function header() {
  const out = new Out(64);
  out.bytes([...Buffer.from('GIF89a', 'latin1')]);
  out.u16(width);
  out.u16(height);
  out.byte(0x00); // no global colour table: every frame brings its own
  out.byte(0); // background colour index
  out.byte(0); // pixel aspect ratio
  // Loop forever.
  out.bytes([0x21, 0xff, 0x0b, ...Buffer.from('NETSCAPE2.0', 'latin1'), 0x03, 0x01, 0x00, 0x00, 0x00]);
  write(out.done());
}

/* -------------------------------------------------------------- the LZW */

// prefix * 256 + byte -> code, shared by every frame. Entries are stamped with
// the run of codes they belong to, so starting a fresh dictionary - every
// frame, and at every clear code - is a counter bump rather than wiping 4MB.
const TABLE = new Int32Array(4096 * 256);
let STAMP = 0;
function nextStamp() {
  STAMP += 1 << 12;
  if (STAMP > 0x7fff0000) {
    TABLE.fill(0);
    STAMP = 1 << 12;
  }
  return STAMP;
}

// GIF's variant: codes LSB-first, packed into sub-blocks of up to 255 bytes,
// the code size growing with the dictionary and a clear code at 4096.
function lzw(out, indices, minCodeSize) {
  out.byte(minCodeSize);
  const clear = 1 << minCodeSize;
  const eoi = clear + 1;
  let codeSize = minCodeSize + 1;
  let next = eoi + 1;
  let stamp = nextStamp();

  let block = Buffer.allocUnsafe(255);
  let blockLen = 0;
  let acc = 0;
  let bits = 0;

  const flushByte = (b) => {
    block[blockLen++] = b;
    if (blockLen === 255) {
      out.byte(255);
      out.ensure(255);
      block.copy(out.buf, out.at, 0, 255);
      out.at += 255;
      blockLen = 0;
    }
  };
  const emit = (code) => {
    acc |= code << bits;
    bits += codeSize;
    while (bits >= 8) {
      flushByte(acc & 0xff);
      acc >>>= 8;
      bits -= 8;
    }
  };

  emit(clear);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i += 1) {
    const k = indices[i];
    const key = (prefix << 8) | k;
    const hit = TABLE[key];
    if ((hit & ~0xfff) === stamp) {
      prefix = hit & 0xfff;
      continue;
    }
    emit(prefix);
    if (next === 4096) {
      emit(clear);
      next = eoi + 1;
      codeSize = minCodeSize + 1;
      stamp = nextStamp();
    } else {
      if (next >= 1 << codeSize) codeSize += 1;
      TABLE[key] = stamp | next;
      next += 1;
    }
    prefix = k;
  }
  emit(prefix);
  emit(eoi);
  if (bits > 0) flushByte(acc & 0xff);
  if (blockLen) {
    out.byte(blockLen);
    out.ensure(blockLen);
    block.copy(out.buf, out.at, 0, blockLen);
    out.at += blockLen;
  }
  out.byte(0);
}

/* --------------------------------------------------------- the colours */

// The words are RGBA in memory, so read little-endian as 0xAABBGGRR.
const rgbOf = (w) => w & 0xffffff;

function paletteFor(px, keep, bx, by, bw, bh, reserve) {
  const limit = 256 - reserve;

  // Exact, while it fits.
  const exact = new Map();
  let exactFits = true;
  for (let y = by; y < by + bh && exactFits; y += 1) {
    let at = y * width + bx;
    for (let x = 0; x < bw; x += 1, at += 1) {
      if (keep && keep[at]) continue;
      const c = rgbOf(px[at]);
      if (exact.has(c)) continue;
      if (exact.size === limit) {
        exactFits = false;
        break;
      }
      exact.set(c, exact.size + reserve);
    }
  }
  if (exactFits) {
    const colours = [...exact.keys()];
    return { colours, index: (c) => exact.get(c) };
  }

  // Median cut over 5-bit-per-channel buckets: split the colour space where the
  // pixels are, until there are as many boxes as palette entries, and give
  // each box the average of the pixels in it.
  const count = new Uint32Array(32768);
  const sr = new Float64Array(32768);
  const sg = new Float64Array(32768);
  const sb = new Float64Array(32768);
  for (let y = by; y < by + bh; y += 1) {
    let at = y * width + bx;
    for (let x = 0; x < bw; x += 1, at += 1) {
      if (keep && keep[at]) continue;
      const w = px[at];
      const r = w & 0xff;
      const g = (w >>> 8) & 0xff;
      const b = (w >>> 16) & 0xff;
      const bin = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      count[bin] += 1;
      sr[bin] += r;
      sg[bin] += g;
      sb[bin] += b;
    }
  }
  const used = [];
  for (let bin = 0; bin < 32768; bin += 1) if (count[bin]) used.push(bin);
  const axisOf = [(bin) => bin >> 10, (bin) => (bin >> 5) & 31, (bin) => bin & 31];
  const makeBox = (bins) => {
    let pop = 0;
    const lo = [31, 31, 31];
    const hi = [0, 0, 0];
    for (const bin of bins) {
      pop += count[bin];
      for (let a = 0; a < 3; a += 1) {
        const v = axisOf[a](bin);
        if (v < lo[a]) lo[a] = v;
        if (v > hi[a]) hi[a] = v;
      }
    }
    const spans = hi.map((h, a) => h - lo[a]);
    const axis = spans.indexOf(Math.max(...spans));
    return { bins, pop, axis, score: pop * (spans[axis] + 1) };
  };
  const boxes = [makeBox(used)];
  while (boxes.length < limit) {
    let pick = -1;
    for (let i = 0; i < boxes.length; i += 1) {
      if (boxes[i].bins.length > 1 && (pick < 0 || boxes[i].score > boxes[pick].score)) pick = i;
    }
    if (pick < 0) break;
    const box = boxes[pick];
    const key = axisOf[box.axis];
    box.bins.sort((a, b) => key(a) - key(b));
    let seen = 0;
    let cut = 1;
    for (let i = 0; i < box.bins.length - 1; i += 1) {
      seen += count[box.bins[i]];
      cut = i + 1;
      if (seen * 2 >= box.pop) break;
    }
    boxes.splice(pick, 1, makeBox(box.bins.slice(0, cut)), makeBox(box.bins.slice(cut)));
  }
  const pr = [];
  const pg = [];
  const pb = [];
  for (const box of boxes) {
    let r = 0;
    let g = 0;
    let b = 0;
    for (const bin of box.bins) {
      r += sr[bin];
      g += sg[bin];
      b += sb[bin];
    }
    pr.push(Math.round(r / box.pop));
    pg.push(Math.round(g / box.pop));
    pb.push(Math.round(b / box.pop));
  }
  const chosen = boxes;
  const colours = boxes.map((_box, i) => pr[i] | (pg[i] << 8) | (pb[i] << 16));

  // Every bucket in use, pointed once at the palette colour nearest to the
  // average of what fell in it.
  const lut = new Int16Array(32768).fill(-1);
  for (const bin of used) {
    const r = sr[bin] / count[bin];
    const g = sg[bin] / count[bin];
    const b = sb[bin] / count[bin];
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < chosen.length; i += 1) {
      const dr = r - pr[i];
      const dg = g - pg[i];
      const db = b - pb[i];
      const d = dr * dr * 2 + dg * dg * 4 + db * db * 3;
      if (d < bestD) {
        bestD = d;
        best = i;
        if (d === 0) break;
      }
    }
    lut[bin] = best + reserve;
  }
  return {
    colours,
    index: (c) => lut[(((c & 0xff) >> 3) << 10) | ((((c >>> 8) & 0xff) >> 3) << 5) | (((c >>> 16) & 0xff) >> 3)],
  };
}

/* ------------------------------------------------------------ the frames */

// The rectangle that differs between two frames, or null if none does.
function changed(a, b) {
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    let left = -1;
    for (let x = 0; x < width; x += 1) {
      if (a[row + x] !== b[row + x]) {
        left = x;
        break;
      }
    }
    if (left < 0) continue;
    let right = left;
    for (let x = width - 1; x > left; x -= 1) {
      if (a[row + x] !== b[row + x]) {
        right = x;
        break;
      }
    }
    if (left < x0) x0 = left;
    if (right > x1) x1 = right;
    if (y < y0) y0 = y;
    y1 = y;
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

function encodeFrame(px) {
  const box = prev ? changed(prev, px) : { x: 0, y: 0, w: width, h: height };
  if (!box) return null;

  // Pixels that are the same as last time stay transparent. Only worth it
  // after the first frame, and only when something in the box is unchanged.
  let keep = null;
  if (prev) {
    keep = new Uint8Array(width * height);
    for (let y = box.y; y < box.y + box.h; y += 1) {
      let at = y * width + box.x;
      for (let x = 0; x < box.w; x += 1, at += 1) if (prev[at] === px[at]) keep[at] = 1;
    }
  }
  const reserve = keep ? 1 : 0;
  const { colours, index } = paletteFor(px, keep, box.x, box.y, box.w, box.h, reserve);

  const total = colours.length + reserve;
  let tableBits = 1;
  while (1 << tableBits < total) tableBits += 1;

  const indices = new Uint8Array(box.w * box.h);
  let o = 0;
  for (let y = box.y; y < box.y + box.h; y += 1) {
    let at = y * width + box.x;
    for (let x = 0; x < box.w; x += 1, at += 1) {
      indices[o++] = keep && keep[at] ? 0 : index(rgbOf(px[at]));
    }
  }

  const out = new Out(box.w * box.h + 1024);
  out.byte(0x2c);
  out.u16(box.x);
  out.u16(box.y);
  out.u16(box.w);
  out.u16(box.h);
  out.byte(0x80 | (tableBits - 1)); // local colour table
  for (let i = 0; i < 1 << tableBits; i += 1) {
    const c = i < reserve ? 0 : (colours[i - reserve] ?? 0);
    out.bytes([c & 0xff, (c >>> 8) & 0xff, (c >>> 16) & 0xff]);
  }
  lzw(out, indices, Math.max(2, tableBits));
  return { image: Buffer.from(out.done()), transparent: !!keep };
}

// The graphic control block goes in front of a frame's image but carries how
// long it stays up, which is only known once the next frame arrives.
function flushPending(until) {
  if (!pending) return;
  const delay = Math.max(2, Math.round((until - pending.t) / 10));
  const gce = Buffer.from([
    0x21,
    0xf9,
    0x04,
    // Disposal 1, leave in place; plus the transparency flag.
    (1 << 2) | (pending.transparent ? 1 : 0),
    delay & 0xff,
    (delay >> 8) & 0xff,
    0x00, // transparent index
    0x00,
  ]);
  write(gce);
  write(pending.image);
  pending = null;
}

header();

parentPort.on('message', (msg) => {
  try {
    if (msg.type === 'frame') {
      const view = msg.data;
      const aligned =
        view.byteOffset % 4 === 0 ? view : new Uint8Array(view);
      const px = new Uint32Array(aligned.buffer, aligned.byteOffset, width * height);
      lastTime = msg.t;
      const frame = encodeFrame(px);
      if (frame) {
        flushPending(msg.t);
        pending = { ...frame, t: msg.t };
        prev = px;
      }
      // The trimmer feeds frames as fast as it can decode them, so it waits
      // for each to be taken; a recording, which arrives in real time, does not.
      if (msg.ack) parentPort.postMessage({ type: 'ack' });
      return;
    }
    if (msg.type === 'end') {
      flushPending(Math.max(msg.t ?? lastTime, (pending?.t ?? 0) + 100));
      write(Buffer.from([0x3b]));
      fs.closeSync(fd);
      parentPort.postMessage({ type: 'done', bytes });
    }
  } catch (err) {
    parentPort.postMessage({ type: 'error', message: err.message });
  }
});

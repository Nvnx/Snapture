// A minimal QR encoder, for the tests only: byte mode, error correction level
// L, versions 1 to 5 (one Reed-Solomon block each), mask pattern 0. Enough to
// make real codes for the reader in electron/lib/qr.cjs to find, without a
// dependency. Follows the layout in ISO/IEC 18004.

// Data codewords and error-correction codewords per version, at level L.
const VERSIONS = {
  1: { data: 19, ec: 7, align: null },
  2: { data: 34, ec: 10, align: 18 },
  3: { data: 55, ec: 15, align: 22 },
  4: { data: 80, ec: 20, align: 26 },
  5: { data: 108, ec: 26, align: 30 },
};

function gfMul(x, y) {
  let z = 0;
  for (let i = 7; i >= 0; i -= 1) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z & 0xff;
}

function rsDivisor(degree) {
  const result = new Array(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i += 1) {
    for (let j = 0; j < degree; j += 1) {
      result[j] = gfMul(result[j], root);
      if (j + 1 < degree) result[j] ^= result[j + 1];
    }
    root = gfMul(root, 0x02);
  }
  return result;
}

function rsRemainder(data, divisor) {
  const result = divisor.map(() => 0);
  for (const b of data) {
    const factor = b ^ result.shift();
    result.push(0);
    divisor.forEach((coef, i) => {
      result[i] ^= gfMul(coef, factor);
    });
  }
  return result;
}

function codewords(bytes, version) {
  const { data: capacity, ec } = VERSIONS[version];
  const bits = [];
  const put = (value, length) => {
    for (let i = length - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1);
  };
  put(0b0100, 4); // byte mode
  put(bytes.length, 8);
  for (const b of bytes) put(b, 8);
  const cap = capacity * 8;
  put(0, Math.min(4, cap - bits.length));
  while (bits.length % 8) bits.push(0);
  const out = [];
  for (let i = 0; i < bits.length; i += 8) out.push(bits.slice(i, i + 8).reduce((acc, bit) => (acc << 1) | bit, 0));
  for (let pad = 0xec; out.length < capacity; pad ^= 0xec ^ 0x11) out.push(pad);
  return [...out, ...rsRemainder(out, rsDivisor(ec))];
}

// Returns a square of booleans, true for a dark module, without quiet zone.
function encode(text) {
  const bytes = [...Buffer.from(text, 'utf8')];
  const version = Object.keys(VERSIONS)
    .map(Number)
    .find((v) => bytes.length <= VERSIONS[v].data - 2);
  if (!version) throw new Error('too long for the test encoder');
  const size = 17 + version * 4;
  const modules = Array.from({ length: size }, () => new Array(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (x, y, dark) => {
    modules[y][x] = dark;
    fixed[y][x] = true;
  };

  for (let i = 0; i < size; i += 1) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy += 1) {
      for (let dx = -4; dx <= 4; dx += 1) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= size || y >= size) continue;
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        set(x, y, dist !== 2 && dist !== 4);
      }
    }
  }
  const align = VERSIONS[version].align;
  if (align) {
    for (let dy = -2; dy <= 2; dy += 1) {
      for (let dx = -2; dx <= 2; dx += 1) set(align + dx, align + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }

  // Format information: level L (01), mask 0.
  const data = (1 << 3) | 0;
  let rem = data;
  for (let i = 0; i < 10; i += 1) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  const format = ((data << 10) | rem) ^ 0x5412;
  const bit = (i) => ((format >>> i) & 1) === 1;
  for (let i = 0; i <= 5; i += 1) set(8, i, bit(i));
  set(8, 7, bit(6));
  set(8, 8, bit(7));
  set(7, 8, bit(8));
  for (let i = 9; i < 15; i += 1) set(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i += 1) set(size - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i += 1) set(8, size - 15 + i, bit(i));
  set(8, size - 8, true);

  const words = codewords(bytes, version);
  let i = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert += 1) {
      for (let j = 0; j < 2; j += 1) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (fixed[y][x]) continue;
        let dark = false;
        if (i < words.length * 8) {
          dark = ((words[i >>> 3] >>> (7 - (i & 7))) & 1) === 1;
          i += 1;
        }
        // Mask pattern 0.
        modules[y][x] = (x + y) % 2 === 0 ? !dark : dark;
      }
    }
  }
  return modules;
}

// Draws a code as BGRA pixels, the way the overlay hands a capture over.
// `at` places it inside a larger picture of `width` x `height`; `invert` makes
// it light on dark.
function render(text, { scale = 4, quiet = 4, width, height, at = { x: 0, y: 0 }, invert = false, background = 255 } = {}) {
  const modules = encode(text);
  const side = (modules.length + quiet * 2) * scale;
  const w = width ?? side;
  const h = height ?? side;
  const bitmap = Buffer.alloc(w * h * 4, background);
  const dark = invert ? 255 : 0;
  const light = invert ? 0 : 255;
  for (let py = 0; py < side; py += 1) {
    for (let px = 0; px < side; px += 1) {
      const mx = Math.floor(px / scale) - quiet;
      const my = Math.floor(py / scale) - quiet;
      const on = mx >= 0 && my >= 0 && mx < modules.length && my < modules.length && modules[my][mx];
      const x = at.x + px;
      const y = at.y + py;
      if (x >= w || y >= h) continue;
      const o = (y * w + x) * 4;
      const v = on ? dark : light;
      bitmap[o] = v;
      bitmap[o + 1] = v;
      bitmap[o + 2] = v;
      bitmap[o + 3] = 255;
    }
  }
  return { bitmap, width: w, height: h };
}

module.exports = { encode, render };

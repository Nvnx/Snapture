// Finds what should not leave the machine in a capture - email addresses, API
// keys and tokens, card numbers, IP addresses, the value after "password:" -
// using the word boxes Windows' OCR engine reports, and covers them.
//
// Covered means painted over with a solid bar. Pixelating or blurring text
// looks gentler, but both can be undone often enough (Depix and friends) that
// they are no place for a secret.
const { nativeImage } = require('electron');
const ocr = require('./ocr.cjs');

// Matched against each line of text, rebuilt from its words with one space
// between them. Each entry is [kind, pattern, check?]. Patterns using a capture
// group cover only that group: the label stays readable, the value does not.
const RULES = [
  ['email', /[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/gi],
  // Provider keys with a recognisable prefix.
  ['key', /\b(?:sk|pk|rk)[-_](?:live|test|proj|ant[-_]api\d*)?[-_]?[A-Za-z0-9_-]{16,}/g],
  ['key', /\bgh[pousr]_[A-Za-z0-9]{20,}/g],
  ['key', /\bgithub_pat_[A-Za-z0-9_]{20,}/g],
  ['key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ['key', /\bxox[abposr]-[A-Za-z0-9-]{10,}/g],
  ['key', /\bAIza[0-9A-Za-z_-]{30,}/g],
  ['key', /\bglpat-[A-Za-z0-9_-]{20,}/g],
  ['key', /\bnpm_[A-Za-z0-9]{30,}/g],
  ['jwt', /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/g],
  ['card', /\b(?:\d[ -]?){12,18}\d\b/g, (match) => luhn(match.replace(/\D/g, ''))],
  ['ip', /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g, (match) => !/^(?:0|127|255)\./.test(match)],
  ['phone', /(?:\+\d{1,3}[ .-]?)?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b/g],
  // Whatever follows a label that says it is a secret.
  ['secret', /\b(?:password|passwd|pwd|passcode|secret|token|api[ _-]?key|access[ _-]?key|client[ _-]?secret|private[ _-]?key)\s*[:=]\s*(\S{3,})/gi],
  // Anything long and random-looking: letters and digits mixed, 32 or more.
  // A git commit id is long and random too, but nobody needs it hidden.
  ['token', /\b[A-Za-z0-9_\-+/=]{32,}\b/g, (match) => /\d/.test(match) && /[A-Za-z]/.test(match) && !/^[0-9a-f]{40}$/.test(match)],
];

function luhn(digits) {
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i += 1) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

// Groups the engine's words back into lines, remembering where in each line's
// text every word starts and ends.
function linesOf(words) {
  const lines = new Map();
  for (const word of words) {
    let line = lines.get(word.line);
    if (!line) lines.set(word.line, (line = { text: '', spans: [] }));
    if (line.text) line.text += ' ';
    line.spans.push({ start: line.text.length, end: line.text.length + word.text.length, word });
    line.text += word.text;
  }
  return [...lines.values()];
}

// The boxes to cover, in the picture's pixels, each a little larger than the
// words so no stroke of a letter peeks out from under it.
function findIn(words) {
  const boxes = [];
  for (const line of linesOf(words)) {
    const covered = new Set();
    for (const [kind, pattern, check] of RULES) {
      pattern.lastIndex = 0;
      const indexed = new RegExp(pattern.source, `${pattern.flags.replace('d', '')}d`);
      for (const match of line.text.matchAll(indexed)) {
        if (check && !check(match[0])) continue;
        const [start, end] = match.indices[1] ?? match.indices[0];
        const hit = line.spans.filter((span) => span.start < end && span.end > start && !covered.has(span));
        if (!hit.length) continue;
        for (const span of hit) covered.add(span);
        boxes.push({ kind, ...union(hit.map((span) => span.word)) });
      }
    }
  }
  return boxes;
}

function union(words) {
  const x0 = Math.min(...words.map((w) => w.x));
  const y0 = Math.min(...words.map((w) => w.y));
  const x1 = Math.max(...words.map((w) => w.x + w.width));
  const y1 = Math.max(...words.map((w) => w.y + w.height));
  const pad = Math.max(2, Math.round((y1 - y0) * 0.25));
  return {
    x: Math.floor(x0 - pad),
    y: Math.floor(y0 - pad),
    width: Math.ceil(x1 - x0 + pad * 2),
    height: Math.ceil(y1 - y0 + pad * 2),
  };
}

// Resolves with { boxes } or { error }.
async function find(image) {
  const { words, error } = await ocr.recognizeWords(image);
  if (error) return { error };
  return { boxes: findIn(words) };
}

const BAR = [0x1c, 0x1c, 0x1e]; // B, G, R: near-black, the usual redaction bar

// A copy of `image` with every box painted over.
function cover(image, boxes) {
  if (!boxes.length) return image;
  const { width, height } = image.getSize();
  const pixels = Buffer.from(image.toBitmap());
  for (const box of boxes) {
    const x0 = Math.max(0, box.x);
    const y0 = Math.max(0, box.y);
    const x1 = Math.min(width, box.x + box.width);
    const y1 = Math.min(height, box.y + box.height);
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        const at = (y * width + x) * 4;
        pixels[at] = BAR[0];
        pixels[at + 1] = BAR[1];
        pixels[at + 2] = BAR[2];
        pixels[at + 3] = 255;
      }
    }
  }
  return nativeImage.createFromBitmap(pixels, { width, height });
}

// The whole job for the after-capture pipeline: the covered image and how many
// things were covered. An OCR failure leaves the picture as it was; it is
// reported, not swallowed, by whoever called.
async function apply(image) {
  const { boxes, error } = await find(image);
  if (error) return { image, count: 0, error };
  return { image: cover(image, boxes), count: boxes.length };
}

module.exports = { find, findIn, cover, apply };

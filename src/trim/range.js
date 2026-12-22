// The arithmetic behind the trimmer, kept apart from the page so it can be
// tested: where the handles may go, and which GIF frames a range keeps.
// Times are in milliseconds throughout.

// The shortest recording a trim can leave.
export const MIN_LENGTH = 250;
// Handles this close to the ends count as not moved.
const SLACK = 40;

export function clampRange({ start, end }, duration, min = MIN_LENGTH) {
  const total = Math.max(0, duration);
  const length = Math.min(min, total);
  let s = Math.min(Math.max(0, start), total - length);
  let e = Math.max(Math.min(total, end), s + length);
  if (e > total) {
    e = total;
    s = Math.max(0, e - length);
  }
  return { start: s, end: e };
}

// One handle dragged to `t`; the other stays put and the dragged one stops
// short of it.
export function moveHandle(range, which, t, duration, min = MIN_LENGTH) {
  const length = Math.min(min, duration);
  if (which === 'start') return { start: Math.max(0, Math.min(t, range.end - length)), end: range.end };
  return { start: range.start, end: Math.min(duration, Math.max(t, range.start + length)) };
}

export function isTrimmed(range, duration) {
  return range.start > SLACK || range.end < duration - SLACK;
}

// 0:07.4, or 1:02:07.4 past the hour.
export function formatTime(ms) {
  const tenths = Math.max(0, Math.round(ms / 100));
  const s = Math.floor(tenths / 10);
  const frac = tenths % 10;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}.${frac}` : `${m}:${sec}.${frac}`;
}

// `frames` are [{ timestamp, duration }], as a GIF's frames play. Returns the
// ones a range keeps and when each should now start: the frame on screen at
// `start` opens the new recording at 0, and every later frame that begins
// before `end` follows at its own offset. `length` is how long the last one
// stays up for: until `end`.
export function framesInRange(frames, start, end) {
  const kept = [];
  for (let index = 0; index < frames.length; index += 1) {
    const { timestamp, duration } = frames[index];
    const until = timestamp + Math.max(duration, 0);
    if (timestamp >= end) break;
    if (until <= start && index < frames.length - 1) continue;
    kept.push({ index, t: Math.max(0, Math.round(timestamp - start)) });
  }
  return { frames: kept, length: Math.max(0, Math.round(end - start)) };
}

// The frame on screen at time `t`.
export function frameAt(frames, t) {
  let lo = 0;
  let hi = frames.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (frames[mid].timestamp <= t) lo = mid;
    else hi = mid - 1;
  }
  return Math.max(0, lo);
}

// The GIF made from a video is never wider than GIF recordings are, and its
// sides are even, as theirs are.
export function gifSizeOf(width, height, maxWidth) {
  let w = Math.max(1, Math.round(width));
  let h = Math.max(1, Math.round(height));
  if (maxWidth > 0 && w > maxWidth) {
    h = Math.round((h * maxWidth) / w);
    w = maxWidth;
  }
  return { width: Math.max(2, w - (w % 2)), height: Math.max(2, h - (h % 2)) };
}

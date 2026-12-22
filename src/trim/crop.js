// The arithmetic behind cropping a recording, kept apart from the page so it
// can be tested. Rectangles are { x, y, w, h } in the recording's own pixels,
// always on even numbers: H.264 takes no odd sides.

// The smallest side a crop can have.
export const MIN_CROP = 32;

const even = (n) => Math.round(n / 2) * 2;
const floorEven = (n) => Math.floor(n / 2) * 2;
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

export function fullCrop(width, height) {
  return { x: 0, y: 0, w: floorEven(width), h: floorEven(height) };
}

export function isCropped(rect, width, height) {
  const full = fullCrop(width, height);
  return rect.x > 0 || rect.y > 0 || rect.w < full.w || rect.h < full.h;
}

// The whole box moved, stopping at the edges of the picture.
export function moveCrop(rect, dx, dy, width, height) {
  const full = fullCrop(width, height);
  return {
    ...rect,
    x: clamp(even(rect.x + dx), 0, full.w - rect.w),
    y: clamp(even(rect.y + dy), 0, full.h - rect.h),
  };
}

// One side or corner dragged to (x, y): `edge` is made of n, s, e and w. The
// opposite side stays put and the dragged one stops short of it.
export function resizeCrop(rect, edge, x, y, width, height) {
  const full = fullCrop(width, height);
  const minW = Math.min(MIN_CROP, full.w);
  const minH = Math.min(MIN_CROP, full.h);
  let left = rect.x;
  let top = rect.y;
  let right = rect.x + rect.w;
  let bottom = rect.y + rect.h;
  if (edge.includes('w')) left = clamp(even(x), 0, right - minW);
  if (edge.includes('e')) right = clamp(even(x), left + minW, full.w);
  if (edge.includes('n')) top = clamp(even(y), 0, bottom - minH);
  if (edge.includes('s')) bottom = clamp(even(y), top + minH, full.h);
  return { x: left, y: top, w: right - left, h: bottom - top };
}

// A new box drawn from one point to another, in any direction.
export function drawCrop(from, to, width, height) {
  const full = fullCrop(width, height);
  const side = (a, b, total) => {
    const min = Math.min(MIN_CROP, total);
    const start = clamp(even(a), 0, total);
    const end = clamp(even(b), 0, total);
    const size = Math.max(min, Math.abs(end - start));
    const at = end >= start ? start : start - size;
    return [clamp(at, 0, total - size), size];
  };
  const [x, w] = side(from.x, to.x, full.w);
  const [y, h] = side(from.y, to.y, full.h);
  return { x, y, w, h };
}

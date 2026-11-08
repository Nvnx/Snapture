// Where the overlay's floating bits go.
//
// The overlay window spans the bounding box of every monitor, so its own width
// and height are NOT a safe place to clamp against: on any multi-monitor
// arrangement that is not a perfect row, the box contains dead space that no
// physical screen covers. Clamping to it is how the confirm toolbar ended up
// somewhere the user could not see - most obviously when the selection is a
// whole screen, where the toolbar has nowhere below it to sit and gets pushed
// to the top edge of the *box* rather than of a monitor.
//
// Everything here works in overlay-local coordinates and touches no DOM, so
// the arrangement maths can be tested on its own.

const GAP = 8; // between the selection and the toolbar
const EDGE = 4; // smallest gap to a monitor edge

const right = (r) => r.x + r.width;
const bottom = (r) => r.y + r.height;

export const containsPoint = (r, pt) =>
  pt.x >= r.x && pt.x <= right(r) && pt.y >= r.y && pt.y <= bottom(r);

function overlap(a, b) {
  const w = Math.min(right(a), right(b)) - Math.max(a.x, b.x);
  const h = Math.min(bottom(a), bottom(b)) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

// Never returns a value outside [lo, hi]; when the monitor is somehow smaller
// than the thing being placed, the low edge wins so it stays reachable.
const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));

// The monitor a floating element belongs on: the one under the corner it hangs
// off, else the one under the pointer, else whichever the selection covers most
// of. Falling back through those keeps it sensible for a selection dragged
// across two screens.
export function screenFor(rect, screens, pointer = null) {
  if (!screens || !screens.length) return null;
  const corner = { x: right(rect), y: bottom(rect) };
  return (
    screens.find((s) => containsPoint(s, corner)) ??
    (pointer ? screens.find((s) => containsPoint(s, pointer)) : null) ??
    screens.reduce((best, s) => (overlap(rect, s) > overlap(rect, best) ? s : best), screens[0])
  );
}

// Keeps a box wholly inside one monitor.
export function clampToScreen(box, screens, anchor = null) {
  const bounds = screenFor(box, screens, anchor);
  if (!bounds) return { x: box.x, y: box.y };
  return {
    x: clamp(box.x, bounds.x + EDGE, right(bounds) - box.width - EDGE),
    y: clamp(box.y, bounds.y + EDGE, bottom(bounds) - box.height - EDGE),
  };
}

// Right-aligned with the selection and just below it. Above it when that would
// hang off the monitor, and tucked inside its bottom-right corner when the
// selection is tall enough to leave no room either side - which is exactly what
// selecting a whole screen does. The result is always inside a real monitor.
export function toolbarSpot({ sel, size, screens, pointer = null }) {
  const bounds = screenFor(sel, screens, pointer);
  if (!bounds) return { x: EDGE, y: EDGE };

  let y = bottom(sel) + GAP;
  if (y + size.height > bottom(bounds) - EDGE) {
    const above = sel.y - size.height - GAP;
    y = above >= bounds.y + EDGE ? above : bottom(sel) - size.height - GAP;
  }

  return clampToScreen(
    { x: right(sel) - size.width, y, width: size.width, height: size.height },
    [bounds],
  );
}

import { icon } from '../shared/icons.js';
import { bitmapFromTransfer } from '../shared/bitmap.js';

// The screenshot is painted once, into one canvas per monitor, and is never
// redrawn. Everything that moves while the user drags - the dim, the selection
// frame, the crosshair, the magnifier, the readout - is a separate layer moved
// with transforms, so each frame only damages the few pixels that changed.

const el = (id) => document.getElementById(id);
const shots = el('shots');
const bands = {
  top: el('band-top'),
  bottom: el('band-bottom'),
  left: el('band-left'),
  right: el('band-right'),
};
const crosshair = el('crosshair');
const hairV = el('hair-v');
const hairH = el('hair-h');
const sel = el('sel');
const windowLabel = el('window-label');
const magnifier = el('magnifier');
const magCtx = magnifier.getContext('2d');
const hud = el('hud');
const hudPos = el('hud-pos');
const hudSize = el('hud-size');
const hudColor = el('hud-color');
const hudSwatch = el('hud-swatch');
const toolbar = el('toolbar');
const hint = el('hint');

const dpr = window.devicePixelRatio || 1;
const sampler = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
sampler.canvas.width = 1;
sampler.canvas.height = 1;

const MAG_SIZE = 132;
const MAG_ZOOM = 8;
const MAG_CELLS = Math.round(MAG_SIZE / MAG_ZOOM);

const state = {
  origin: { x: 0, y: 0 },
  screens: [],
  windows: [],
  options: {
    showMagnifier: true,
    showCrosshair: true,
    showInfo: true,
    detectWindows: true,
    dimOpacity: 0.45,
    accentColor: '#4cc2ff',
    confirmOnRelease: false,
  },
  pointer: { x: -1, y: -1 },
  sel: null,
  drag: null,
  hoverWindow: null,
  colorHex: '#000000',
  colorDirty: true,
  magnifierOn: true,
  active: false,
  done: true,
};

let frame = 0;
let hintTimer = 0;
let hudBox = { w: 150, h: 60 };

const schedule = () => {
  if (!frame) frame = requestAnimationFrame(paint);
};

/* ------------------------------------------------------------------ init */

buildToolbar();
magnifier.width = MAG_SIZE * dpr;
magnifier.height = MAG_SIZE * dpr;
magnifier.style.width = `${MAG_SIZE}px`;
magnifier.style.height = `${MAG_SIZE}px`;
magCtx.scale(dpr, dpr);
magCtx.imageSmoothingEnabled = false;

window.nano.region.onBegin(begin);
window.nano.region.onWindows((rows) => {
  if (!state.active || !state.options.detectWindows) return;
  state.windows = rows.map((w) => ({ title: w.title, ...toLocalRect(w) }));
  updateHover();
  schedule();
});

// Called every time the overlay is summoned. The window is kept alive and
// hidden between captures, so nothing here is built from scratch.
async function begin(payload) {
  state.origin = { x: payload.virtualBounds.x, y: payload.virtualBounds.y };
  Object.assign(state.options, payload.settings ?? {});
  state.magnifierOn = state.options.showMagnifier;
  state.sel = null;
  state.drag = null;
  state.hoverWindow = null;
  state.done = false;
  state.active = true;
  state.colorDirty = true;

  document.body.style.setProperty('--dim', String(state.options.dimOpacity));
  document.body.style.setProperty('--accent', state.options.accentColor);

  state.screens = await Promise.all(
    payload.displays.map(async (display) => ({
      bitmap: await bitmapFromTransfer(display),
      rect: toLocalRect(display.bounds),
      pixelWidth: display.width,
      pixelHeight: display.height,
      scale: display.width / display.bounds.width,
    })),
  );

  state.windows = state.options.detectWindows
    ? (payload.windows ?? []).map((w) => ({ title: w.title, ...toLocalRect(w) }))
    : [];

  paintScreenshot();

  const cursor = payload.cursor ?? { x: state.origin.x, y: state.origin.y };
  state.pointer = { x: cursor.x - state.origin.x, y: cursor.y - state.origin.y };
  updateHover();
  updateColor();

  toolbar.hidden = true;
  crosshair.hidden = !state.options.showCrosshair;
  hint.classList.remove('faded');
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => hint.classList.add('faded'), 4000);

  // Lay out directly rather than through requestAnimationFrame, which does not
  // fire while the window is still hidden.
  paint();
  hudBox = { w: hud.offsetWidth, h: hud.offsetHeight };
  paint();
  window.nano.region.ready();
}

// The one and only time the screenshot pixels are drawn. One canvas per
// monitor at that monitor's exact native resolution, so nothing is rescaled
// and mixed-DPI setups stay sharp.
function paintScreenshot() {
  shots.replaceChildren();
  for (const screen of state.screens) {
    const canvas = document.createElement('canvas');
    canvas.width = screen.pixelWidth;
    canvas.height = screen.pixelHeight;
    canvas.style.left = `${screen.rect.x}px`;
    canvas.style.top = `${screen.rect.y}px`;
    canvas.style.width = `${screen.rect.width}px`;
    canvas.style.height = `${screen.rect.height}px`;
    canvas.getContext('2d').drawImage(screen.bitmap, 0, 0);
    shots.appendChild(canvas);
  }
}

function toLocalRect(rect) {
  return { x: rect.x - state.origin.x, y: rect.y - state.origin.y, width: rect.width, height: rect.height };
}

/* -------------------------------------------------------------- geometry */

const norm = (a, b) => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  width: Math.abs(b.x - a.x),
  height: Math.abs(b.y - a.y),
});

const inside = (rect, pt) =>
  pt.x >= rect.x && pt.x <= rect.x + rect.width && pt.y >= rect.y && pt.y <= rect.y + rect.height;

function screenAt(pt) {
  return state.screens.find((s) => inside(s.rect, pt)) ?? state.screens[0] ?? null;
}

function clampToDesktop(rect) {
  const x = Math.max(0, Math.min(rect.x, window.innerWidth - 1));
  const y = Math.max(0, Math.min(rect.y, window.innerHeight - 1));
  return {
    x,
    y,
    width: Math.max(1, Math.min(rect.width, window.innerWidth - x)),
    height: Math.max(1, Math.min(rect.height, window.innerHeight - y)),
  };
}

function updateHover() {
  if (!state.options.detectWindows || state.drag || state.sel) {
    state.hoverWindow = null;
    return;
  }
  state.hoverWindow = state.windows.find((w) => inside(w, state.pointer)) ?? null;
}

function updateColor() {
  state.colorDirty = false;
  const screen = screenAt(state.pointer);
  if (!screen) return;
  const px = Math.floor((state.pointer.x - screen.rect.x) * screen.scale);
  const py = Math.floor((state.pointer.y - screen.rect.y) * screen.scale);
  if (px < 0 || py < 0 || px >= screen.pixelWidth || py >= screen.pixelHeight) return;
  sampler.clearRect(0, 0, 1, 1);
  sampler.drawImage(screen.bitmap, px, py, 1, 1, 0, 0, 1, 1);
  const [r, g, b] = sampler.getImageData(0, 0, 1, 1).data;
  state.colorHex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

/* ---------------------------------------------------------------- layout */

function paint() {
  frame = 0;
  if (!state.screens.length) return;
  if (state.colorDirty) updateColor();

  const live = state.sel ?? state.hoverWindow;
  layoutMask(live);
  layoutSelection(live);
  layoutCrosshair();
  layoutMagnifier();
  layoutHud();
}

// The hole in the dim is made by four solid rectangles, not by repainting the
// screenshot. Solid colour fills are cheap; image blits are not.
function layoutMask(live) {
  const w = window.innerWidth;
  const h = window.innerHeight;
  if (!live || live.width < 1 || live.height < 1) {
    place(bands.top, 0, 0, w, h);
    place(bands.bottom, 0, 0, 0, 0);
    place(bands.left, 0, 0, 0, 0);
    place(bands.right, 0, 0, 0, 0);
    return;
  }
  const right = live.x + live.width;
  const bottom = live.y + live.height;
  place(bands.top, 0, 0, w, live.y);
  place(bands.bottom, 0, bottom, w, h - bottom);
  place(bands.left, 0, live.y, live.x, live.height);
  place(bands.right, right, live.y, w - right, live.height);
}

function place(node, x, y, width, height) {
  node.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  node.style.width = `${Math.max(0, Math.round(width))}px`;
  node.style.height = `${Math.max(0, Math.round(height))}px`;
}

function layoutSelection(live) {
  if (!live || live.width < 1 || live.height < 1) {
    sel.hidden = true;
    windowLabel.hidden = true;
    return;
  }
  sel.hidden = false;
  sel.style.transform = `translate(${Math.round(live.x)}px, ${Math.round(live.y)}px)`;
  sel.style.width = `${Math.round(live.width)}px`;
  sel.style.height = `${Math.round(live.height)}px`;
  sel.classList.toggle('roomy', live.width >= 60 && live.height >= 60);
  sel.classList.toggle('adjustable', !!state.sel && !state.options.confirmOnRelease && !state.drag);
  sel.classList.toggle('window-hover', !state.sel);

  if (state.sel || !state.hoverWindow?.title) {
    windowLabel.hidden = true;
    return;
  }
  if (windowLabel.textContent !== state.hoverWindow.title) {
    windowLabel.textContent = state.hoverWindow.title.slice(0, 70);
  }
  windowLabel.hidden = false;
  const labelY = live.y + 28 > window.innerHeight ? live.y - 28 : live.y + 6;
  const labelX = Math.min(live.x + 6, window.innerWidth - windowLabel.offsetWidth - 6);
  windowLabel.style.transform = `translate(${Math.round(labelX)}px, ${Math.round(labelY)}px)`;
}

function layoutCrosshair() {
  if (!state.options.showCrosshair) return;
  hairV.style.transform = `translateX(${Math.round(state.pointer.x)}px)`;
  hairH.style.transform = `translateY(${Math.round(state.pointer.y)}px)`;
}

// The only thing still redrawn per frame, and it is 132x132 pixels.
function layoutMagnifier() {
  if (!state.magnifierOn) {
    magnifier.hidden = true;
    return;
  }
  const screen = screenAt(state.pointer);
  if (!screen) {
    magnifier.hidden = true;
    return;
  }
  magnifier.hidden = false;

  const half = Math.floor(MAG_CELLS / 2);
  const px = Math.floor((state.pointer.x - screen.rect.x) * screen.scale);
  const py = Math.floor((state.pointer.y - screen.rect.y) * screen.scale);

  magCtx.fillStyle = '#000';
  magCtx.fillRect(0, 0, MAG_SIZE, MAG_SIZE);
  magCtx.drawImage(
    screen.bitmap,
    px - half,
    py - half,
    MAG_CELLS,
    MAG_CELLS,
    0,
    0,
    MAG_CELLS * MAG_ZOOM,
    MAG_CELLS * MAG_ZOOM,
  );

  magCtx.strokeStyle = 'rgba(0,0,0,0.22)';
  magCtx.lineWidth = 1;
  magCtx.beginPath();
  for (let i = 1; i < MAG_CELLS; i += 1) {
    magCtx.moveTo(i * MAG_ZOOM + 0.5, 0);
    magCtx.lineTo(i * MAG_ZOOM + 0.5, MAG_SIZE);
    magCtx.moveTo(0, i * MAG_ZOOM + 0.5);
    magCtx.lineTo(MAG_SIZE, i * MAG_ZOOM + 0.5);
  }
  magCtx.stroke();

  magCtx.strokeStyle = state.options.accentColor;
  magCtx.lineWidth = 1.5;
  magCtx.strokeRect(half * MAG_ZOOM - 0.5, half * MAG_ZOOM - 0.5, MAG_ZOOM + 1, MAG_ZOOM + 1);

  let x = state.pointer.x + 22;
  let y = state.pointer.y + 22;
  if (x + MAG_SIZE + 8 > window.innerWidth) x = state.pointer.x - MAG_SIZE - 22;
  if (y + MAG_SIZE + 8 > window.innerHeight) y = state.pointer.y - MAG_SIZE - 22;
  magnifier.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
}

function layoutHud() {
  if (!state.options.showInfo) {
    hud.hidden = true;
    return;
  }
  hud.hidden = false;
  const current = state.sel ?? state.hoverWindow;
  hudPos.textContent = `${Math.round(state.pointer.x + state.origin.x)}, ${Math.round(state.pointer.y + state.origin.y)}`;
  hudSize.textContent = current ? `${Math.round(current.width)} x ${Math.round(current.height)}` : '-';
  hudColor.textContent = state.colorHex;
  hudSwatch.style.background = state.colorHex;

  const offset = state.magnifierOn ? MAG_SIZE + 30 : 24;
  let x = state.pointer.x + 22;
  let y = state.pointer.y + offset;
  if (x + hudBox.w + 10 > window.innerWidth) x = state.pointer.x - hudBox.w - 22;
  if (y + hudBox.h + 10 > window.innerHeight) y = state.pointer.y - hudBox.h - offset;
  hud.style.transform = `translate(${Math.round(Math.max(4, x))}px, ${Math.round(Math.max(4, y))}px)`;
}

/* --------------------------------------------------------------- toolbar */

function buildToolbar() {
  toolbar.innerHTML = `
    <button data-act="edit" title="Edit before finishing (E)">${icon('edit', 16)}</button>
    <button data-act="confirm" class="accent" title="Capture to clipboard (Enter)">${icon('check', 17)}</button>`;
  toolbar.addEventListener('mousedown', (event) => event.stopPropagation());
  toolbar.addEventListener('contextmenu', (event) => event.preventDefault());
  toolbar.addEventListener('click', (event) => {
    const act = event.target.closest('button')?.dataset.act;
    if (act === 'confirm') confirmSelection();
    if (act === 'edit') confirmSelection({ openEditor: true });
  });
}

function placeToolbar() {
  const current = state.sel;
  if (!current || state.options.confirmOnRelease || state.drag) {
    toolbar.hidden = true;
    return;
  }
  toolbar.hidden = false;
  const width = toolbar.offsetWidth;
  const height = toolbar.offsetHeight;
  let x = current.x + current.width - width;
  let y = current.y + current.height + 8;
  if (y + height > window.innerHeight - 4) y = Math.max(4, current.y - height - 8);
  x = Math.max(4, Math.min(x, window.innerWidth - width - 4));
  toolbar.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
}

/* ---------------------------------------------------------------- output */

// Rebuilds the selected rectangle at full device resolution, stitching across
// monitors when the selection straddles two of them.
function cropSelection(rect) {
  const centre = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  const scale = (screenAt(centre) ?? state.screens[0]).scale;

  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(rect.width * scale));
  out.height = Math.max(1, Math.round(rect.height * scale));
  const c = out.getContext('2d');
  c.imageSmoothingEnabled = false;

  for (const screen of state.screens) {
    const ix = Math.max(rect.x, screen.rect.x);
    const iy = Math.max(rect.y, screen.rect.y);
    const ir = Math.min(rect.x + rect.width, screen.rect.x + screen.rect.width);
    const ib = Math.min(rect.y + rect.height, screen.rect.y + screen.rect.height);
    if (ir <= ix || ib <= iy) continue;

    c.drawImage(
      screen.bitmap,
      (ix - screen.rect.x) * screen.scale,
      (iy - screen.rect.y) * screen.scale,
      (ir - ix) * screen.scale,
      (ib - iy) * screen.scale,
      (ix - rect.x) * scale,
      (iy - rect.y) * scale,
      (ir - ix) * scale,
      (ib - iy) * scale,
    );
  }
  return out;
}

function confirmSelection(options = {}) {
  const current = state.sel;
  if (state.done || !current || current.width < 2 || current.height < 2) return;
  state.done = true;
  state.active = false;
  const rect = clampToDesktop(current);
  const dataURL = cropSelection(rect).toDataURL('image/png');
  window.nano.region.confirm({
    dataURL,
    openEditor: options.openEditor === true ? true : undefined,
    rect: {
      x: Math.round(rect.x + state.origin.x),
      y: Math.round(rect.y + state.origin.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    },
  });
}

function cancel() {
  if (state.done) return;
  state.done = true;
  state.active = false;
  window.nano.region.cancel();
}

/* ----------------------------------------------------------- interaction */

const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

function handlePoint(rect, id) {
  return {
    x: rect.x + (id.includes('w') ? 0 : id.includes('e') ? rect.width : rect.width / 2),
    y: rect.y + (id.includes('n') ? 0 : id.includes('s') ? rect.height : rect.height / 2),
  };
}

function hitHandle(pt) {
  if (!state.sel || state.options.confirmOnRelease) return null;
  return (
    HANDLES.find((id) => {
      const p = handlePoint(state.sel, id);
      return Math.abs(p.x - pt.x) <= 7 && Math.abs(p.y - pt.y) <= 7;
    }) ?? null
  );
}

window.addEventListener('mousedown', (event) => {
  if (!state.active) return;
  if (event.button === 2) {
    if (state.drag) {
      // Mid-drag: abandon this rectangle but stay in the overlay.
      state.drag = null;
      state.sel = null;
      toolbar.hidden = true;
      updateHover();
      schedule();
    } else {
      cancel();
    }
    return;
  }
  if (event.button !== 0) return;

  const pt = { x: event.clientX, y: event.clientY };
  const handle = hitHandle(pt);
  if (handle) {
    state.drag = { kind: 'resize', handle, start: pt, origin: { ...state.sel } };
    toolbar.hidden = true;
    return;
  }
  if (state.sel && !state.options.confirmOnRelease && inside(state.sel, pt)) {
    state.drag = { kind: 'move', start: pt, origin: { ...state.sel } };
    toolbar.hidden = true;
    return;
  }
  state.drag = { kind: 'new', anchor: pt, moved: false };
  state.sel = { x: pt.x, y: pt.y, width: 0, height: 0 };
  state.hoverWindow = null;
  toolbar.hidden = true;
  hint.classList.add('faded');
  schedule();
});

window.addEventListener('mousemove', (event) => {
  if (!state.active) return;
  const pt = { x: event.clientX, y: event.clientY };
  if (pt.x !== state.pointer.x || pt.y !== state.pointer.y) state.colorDirty = true;
  state.pointer = pt;
  const drag = state.drag;

  if (drag?.kind === 'new') {
    drag.moved = drag.moved || Math.abs(pt.x - drag.anchor.x) > 2 || Math.abs(pt.y - drag.anchor.y) > 2;
    let end = pt;
    if (event.shiftKey) {
      const size = Math.max(Math.abs(pt.x - drag.anchor.x), Math.abs(pt.y - drag.anchor.y));
      end = {
        x: drag.anchor.x + Math.sign(pt.x - drag.anchor.x) * size,
        y: drag.anchor.y + Math.sign(pt.y - drag.anchor.y) * size,
      };
    }
    state.sel = norm(drag.anchor, end);
  } else if (drag?.kind === 'move') {
    state.sel = clampToDesktop({
      ...drag.origin,
      x: drag.origin.x + (pt.x - drag.start.x),
      y: drag.origin.y + (pt.y - drag.start.y),
    });
  } else if (drag?.kind === 'resize') {
    state.sel = resizeRect(drag.origin, drag.handle, pt.x - drag.start.x, pt.y - drag.start.y);
  } else {
    updateHover();
  }

  schedule();
});

window.addEventListener('mouseup', (event) => {
  if (!state.active || event.button !== 0 || !state.drag) return;
  const drag = state.drag;
  state.drag = null;

  if (drag.kind === 'new' && !drag.moved) {
    // A plain click grabs the window under the cursor, ShareX style.
    const target = state.windows.find((w) => inside(w, state.pointer));
    if (target) {
      state.sel = clampToDesktop(target);
      if (state.options.confirmOnRelease) return confirmSelection();
      placeToolbar();
      schedule();
      return;
    }
    state.sel = null;
    updateHover();
    schedule();
    return;
  }

  if (state.sel && state.sel.width >= 2 && state.sel.height >= 2 && state.options.confirmOnRelease) {
    confirmSelection();
    return;
  }
  placeToolbar();
  schedule();
});

function resizeRect(rect, handle, dx, dy) {
  let { x, y, width, height } = rect;
  if (handle.includes('w')) {
    x += dx;
    width -= dx;
  }
  if (handle.includes('e')) width += dx;
  if (handle.includes('n')) {
    y += dy;
    height -= dy;
  }
  if (handle.includes('s')) height += dy;
  if (width < 0) {
    x += width;
    width = Math.abs(width);
  }
  if (height < 0) {
    y += height;
    height = Math.abs(height);
  }
  return clampToDesktop({ x, y, width, height });
}

window.addEventListener('contextmenu', (event) => event.preventDefault());

window.addEventListener('keydown', (event) => {
  if (!state.active) return;
  const key = event.key;
  if (key === 'Escape') return cancel();
  if (key === 'Enter') return confirmSelection();
  if (key === 'e' || key === 'E') return confirmSelection({ openEditor: true });

  if (key === 'c' || key === 'C') {
    state.done = true;
    state.active = false;
    window.nano.region.pickColor(state.colorHex);
    return;
  }
  if (key === 'm' || key === 'M') {
    state.magnifierOn = !state.magnifierOn;
    return schedule();
  }
  if ((key === 'a' || key === 'A') && event.ctrlKey) {
    const screen = screenAt(state.pointer);
    if (screen) {
      state.sel = { ...screen.rect };
      if (state.options.confirmOnRelease) return confirmSelection();
      placeToolbar();
      schedule();
    }
    return;
  }

  const step = event.shiftKey ? 10 : 1;
  const deltas = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
  const delta = deltas[key];
  if (!delta) return;
  event.preventDefault();
  if (state.sel) {
    if (event.ctrlKey) {
      state.sel = clampToDesktop({
        ...state.sel,
        width: Math.max(1, state.sel.width + delta[0]),
        height: Math.max(1, state.sel.height + delta[1]),
      });
    } else {
      state.sel = clampToDesktop({ ...state.sel, x: state.sel.x + delta[0], y: state.sel.y + delta[1] });
    }
    placeToolbar();
  } else {
    state.pointer = {
      x: Math.max(0, Math.min(window.innerWidth - 1, state.pointer.x + delta[0])),
      y: Math.max(0, Math.min(window.innerHeight - 1, state.pointer.y + delta[1])),
    };
    state.colorDirty = true;
    updateHover();
  }
  schedule();
});

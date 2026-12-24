import { icon } from '../shared/icons.js';
import { grabFrames, grabDisplay, setKeepWarm, idleDown, waitForFreshFrames, warm } from './streams.js';
import { toolbarSpot, clampToScreen } from './place.js';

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

// An odd number of cells, so the pixel under the cursor is exactly central.
const MAG_ZOOM = 8;
const MAG_CELLS = 17;
const MAG_SIZE = MAG_CELLS * MAG_ZOOM;

const state = {
  origin: { x: 0, y: 0 },
  screens: [],
  windows: [],
  options: {
    showMagnifier: true,
    magnifierShape: 'square',
    showCrosshair: true,
    showInfo: true,
    iconButtons: false,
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
  // What this selection is for: null for a capture, or 'record' / 'scroll'.
  intent: null,
};

let frame = 0;
let hintTimer = 0;
let hudBox = { w: 150, h: 60 };
// Resolves once every monitor has been frozen. The overlay goes up on the first
// one, so the crop has to wait for this before it reads pixels from a monitor
// the selection reaches onto.
let allFrames = null;
// Whether the overlay is actually in front of the user. Work that is not needed
// to get it there is held back until it is.
let onScreen = false;

// Stage timings for the one path that has to feel instant, off unless
// SNAPTURE_TRACE is set. console.error because that is the only renderer level
// the main process forwards to the terminal.
let traceOn = false;
let traceFrom = 0;
function mark(stage) {
  if (!traceOn) return;
  console.error(`[trace] overlay ${stage} +${Date.now() - traceFrom}ms`);
}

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

// Priming says whether the streams may linger between captures, and - when the
// user is plainly at the keyboard - opens them once so a capture taken shortly
// after launch is already warm. They are dropped again on the usual idle timer,
// so an app left in the tray still costs nothing: holding them open from startup
// for good cost the better part of a CPU core.
window.snapture.region.onPrime(({ keepWarm, warmNow, displays }) => {
  setKeepWarm(keepWarm);
  if (keepWarm && warmNow) warm(displays ?? []);
  rehearse(displays ?? []).catch((err) => console.error('[region] rehearsal failed', err?.message ?? err));
});

window.snapture.region.onBegin(begin);
window.snapture.region.onWindows((rows) => {
  if (!state.active || !state.options.detectWindows) return;
  state.windows = rows.map((w) => ({ title: w.title, ...toLocalRect(w) }));
  updateHover();
  schedule();
});

// Full screen, active window and last region: no selection to make, so the
// overlay never shows. It freezes the monitors asked for - one for a full
// screen, every one `rect` touches otherwise - cuts the picture out and hands
// the pixels straight back. An answer with no bitmap sends the main process to
// its own, slower way of taking the shot.
window.snapture.region.onGrab(async ({ id, displays, rect, awaitDisplays }) => {
  let shot = null;
  try {
    await waitForFreshFrames(awaitDisplays);
    const frames = await Promise.all(displays.map((display) => grabDisplay(display)));
    const area = visiblePart(rect, frames);
    // Always through a scratch canvas, even for a whole monitor: reading pixels
    // back out of the monitor's own canvas would tip Chromium into keeping it
    // in main memory, and that canvas is the one the overlay paints with.
    if (area && frames.every((frame) => frame.live)) {
      const cut = cropSelection(area, frames);
      shot = toBitmap(cut);
      cut.width = 0;
      cut.height = 0;
    }
  } catch (err) {
    console.error('[region] direct grab failed', err?.message ?? err);
  }
  // Start the countdown to releasing the streams, unless a region capture has
  // begun in the meantime and is relying on them.
  if (!state.active) idleDown();
  window.snapture.region.grabbed({ id, ...shot });
});

// The part of `rect` that is actually on a monitor, in desktop coordinates: a
// window hanging off the edge of the desk is cut where the screens end rather
// than padded out with nothing. No `rect` means the whole of the first monitor.
function visiblePart(rect, frames) {
  if (!rect) return frames[0]?.rect ?? null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const { rect: screen } of frames) {
    const left = Math.max(rect.x, screen.x);
    const top = Math.max(rect.y, screen.y);
    const right = Math.min(rect.x + rect.width, screen.x + screen.width);
    const bottom = Math.min(rect.y + rect.height, screen.y + screen.height);
    if (right <= left || bottom <= top) continue;
    x0 = Math.min(x0, left);
    y0 = Math.min(y0, top);
    x1 = Math.max(x1, right);
    y1 = Math.max(y1, bottom);
  }
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null;
}

// Two frames: one to draw, one to be sure the first went out. The timer is for a
// window that is not being composited, where animation frames never come.
function presented() {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 100);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        clearTimeout(timer);
        resolve();
      }),
    );
  });
}

// One capture run through in private when the app starts, so the first real one
// does not pay for a canvas, the GPU's first upload and code nothing has run yet:
// that came to ~190ms.
async function rehearse(displays) {
  const display = displays[0];
  if (!display || state.active) return;
  const frame = await grabDisplay(display);
  if (state.active) return;
  addScreen(frame);
  paint();
  await presented();
  if (state.active) return;
  state.screens = [];
  shots.replaceChildren();
  idleDown();
}

// Called every time the overlay is summoned. The window is kept alive and
// parked between captures, so nothing here is built from scratch.
async function begin(payload) {
  traceOn = !!payload.trace;
  traceFrom = payload.sentAt || Date.now();
  mark('begin');

  state.origin = { x: payload.virtualBounds.x, y: payload.virtualBounds.y };
  Object.assign(state.options, payload.settings ?? {});
  state.magnifierOn = state.options.showMagnifier;
  magnifier.classList.toggle('circle', state.options.magnifierShape === 'circle');
  state.screens = [];
  state.sel = null;
  state.drag = null;
  state.hoverWindow = null;
  state.done = false;
  state.active = true;
  state.intent = payload.intent ?? null;
  paintToolbar();
  onScreen = false;
  state.colorDirty = true;
  shots.replaceChildren();

  document.body.style.setProperty('--dim', String(state.options.dimOpacity));
  document.body.style.setProperty('--accent', state.options.accentColor);

  const cursor = payload.cursor ?? { x: state.origin.x, y: state.origin.y };
  state.pointer = { x: cursor.x - state.origin.x, y: cursor.y - state.origin.y };

  state.windows = state.options.detectWindows
    ? (payload.windows ?? []).map((w) => ({ title: w.title, ...toLocalRect(w) }))
    : [];

  // awaitDisplays names the monitors our own windows were just hidden from, so
  // we hold off until those have actually repainted into the stream. It is
  // empty whenever there was nothing to hide - the usual case for a hotkey with
  // the app in the tray - and then this costs nothing.
  await waitForFreshFrames(payload.awaitDisplays);
  mark('desktop repainted');

  // Freeze the monitor under the cursor first and go up on that one alone.
  // Opening a capturer cold costs a few hundred milliseconds each, so waiting
  // for every monitor before showing anything made a cold capture on a
  // multi-monitor desk take over a second. The others appear underneath while
  // the user is still moving the mouse.
  // Tells the main process the overlay is on time, so it need not take a
  // picture of its own: see watchKeypress there.
  window.snapture.region.freezing();
  const grab = grabFrames(payload.displays, {
    first: payload.priorityDisplayId,
    onFrame: addScreen,
    keyAt: payload.keyAt ?? 0,
  });
  const lead = await grab.first;
  mark(lead?.fromKeypress ? `first monitor frozen (keypress frame, own was +${lead.lag}ms)` : 'first monitor frozen');

  updateHover();

  toolbar.hidden = true;
  crosshair.hidden = !state.options.showCrosshair;
  setHotHandle(null);
  document.body.style.cursor = 'none';
  hint.classList.remove('faded');
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => hint.classList.add('faded'), 4000);

  // The readout can only be placed once it has been measured, and measuring it
  // needs it on screen with its real contents in. Filling it and measuring it
  // here is what lets the overlay lay itself out in one pass; it used to paint
  // twice, and a full paint of a multi-monitor overlay is not free.
  hud.hidden = !state.options.showInfo;
  if (state.options.showInfo) {
    fillHud();
    hudBox = { w: hud.offsetWidth, h: hud.offsetHeight };
  }

  paint();
  mark('laid out');
  // The window is about to be moved into view with whatever it last presented,
  // so the new picture has to be through the compositor first.
  await presented();
  mark('presented');
  window.snapture.region.ready({ lag: lead?.lag ?? 0, fromKeypress: !!lead?.fromKeypress });

  // Everything from here happens behind an overlay that is already up.
  onScreen = true;
  // The colour readout needs a pixel read back out of the screenshot, and doing
  // that to a canvas that has only just had a fresh frame drawn into it makes
  // the GPU catch up first: measured at ~100ms on a cold capture, a third of the
  // time to get the overlay on screen. It is worth one stale frame instead.
  schedule();

  // Only now bring in the other monitors. Starting their capturers is work the
  // browser process does at this renderer's expense, and there is no reason for
  // the overlay to be waiting behind it.
  allFrames = grab.rest();
  allFrames.then(() => {
    mark('all monitors frozen');
    // Every monitor is in hand; the pictures taken at the keypress are not
    // needed any more.
    window.snapture.region.releaseKeypressFrames();
  });
}

// A monitor has been frozen: position its canvas and show it. Called as each
// one lands rather than once for the whole set, so the overlay never waits on a
// monitor the user is not pointing at. A monitor still opening has no canvas in
// the document at all, and the overlay's own black background stands in for it.
function addScreen(frame) {
  const screen = { ...frame, rect: toLocalRect(frame.rect) };
  state.screens.push(screen);

  const canvas = screen.canvas;
  canvas.style.left = `${screen.rect.x}px`;
  canvas.style.top = `${screen.rect.y}px`;
  canvas.style.width = `${screen.rect.width}px`;
  canvas.style.height = `${screen.rect.height}px`;
  shots.appendChild(canvas);

  // Whatever was sampled from the monitors already up may now be wrong - the
  // cursor could be sitting on this one.
  state.colorDirty = true;
  schedule();
}

// Raw BGRA rather than PNG. Encoding the selection here and decoding it again
// in the main process cost a few hundred milliseconds on a large capture, every
// bit of it after the click: nativeImage takes these bytes as they are, so the
// clipboard is ready almost at once and the one PNG encode still needed happens
// on the way to disk, where nothing is waiting for it.
function toBitmap(canvas) {
  const { width, height } = canvas;
  const data = canvas.getContext('2d').getImageData(0, 0, width, height).data;
  const px = new Uint32Array(data.buffer);
  // Little-endian: canvas pixels read as 0xAABBGGRR and nativeImage wants
  // 0xAARRGGBB, so only red and blue move. Both formats agree on the two cases
  // we ever produce - fully opaque, and fully transparent black - so there is
  // no premultiplied-alpha conversion to do.
  for (let i = 0; i < px.length; i += 1) {
    const p = px[i];
    px[i] = (p & 0xff00ff00) | ((p & 0x00ff0000) >>> 16) | ((p & 0x000000ff) << 16);
  }
  return { bitmap: new Uint8Array(data.buffer), width, height };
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

function screenAt(pt, screens = state.screens) {
  return screens.find((s) => inside(s.rect, pt)) ?? screens[0] ?? null;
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
  sampler.drawImage(screen.canvas, px, py, 1, 1, 0, 0, 1, 1);
  const [r, g, b] = sampler.getImageData(0, 0, 1, 1).data;
  state.colorHex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

/* ---------------------------------------------------------------- layout */

function paint() {
  frame = 0;
  if (!state.screens.length) return;
  // Not before the overlay is up: see the note where onScreen is set.
  if (state.colorDirty && onScreen) updateColor();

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

// The only thing still redrawn per frame, and it is 136x136 pixels.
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
    screen.canvas,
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

// The readout's contents, without placing it. Split out so begin can fill it,
// measure it once and lay the overlay out in a single pass.
function fillHud() {
  const current = state.sel ?? state.hoverWindow;
  hudPos.textContent = `${Math.round(state.pointer.x + state.origin.x)}, ${Math.round(state.pointer.y + state.origin.y)}`;
  hudSize.textContent = current ? `${Math.round(current.width)} x ${Math.round(current.height)}` : '-';
  hudColor.textContent = state.colorHex;
  hudSwatch.style.background = state.colorHex;
}

function layoutHud() {
  if (!state.options.showInfo) {
    hud.hidden = true;
    return;
  }
  hud.hidden = false;
  fillHud();

  // Flip the readout to the other side of the cursor near a monitor edge, then
  // pin it to the monitor the cursor is actually on - not to the overlay, whose
  // bounds cover dead space between mismatched screens.
  const monitor = screenAt(state.pointer)?.rect;
  const limitX = monitor ? monitor.x + monitor.width : window.innerWidth;
  const limitY = monitor ? monitor.y + monitor.height : window.innerHeight;
  const offset = state.magnifierOn ? MAG_SIZE + 34 : 24;
  let x = state.pointer.x + 22;
  let y = state.pointer.y + offset;
  if (x + hudBox.w + 10 > limitX) x = state.pointer.x - hudBox.w - 22;
  if (y + hudBox.h + 10 > limitY) y = state.pointer.y - hudBox.h - offset;

  const spot = clampToScreen(
    { x, y, width: hudBox.w, height: hudBox.h },
    state.screens.map((s) => s.rect),
    state.pointer,
  );
  hud.style.transform = `translate(${Math.round(spot.x)}px, ${Math.round(spot.y)}px)`;
}

/* --------------------------------------------------------------- toolbar */

// The default action - the accented button, and what Enter does - follows the
// intent: an ordinary capture finishes on Done, one opened to record on Record.
// A declaration rather than a const: buildToolbar runs while the module is
// still loading, before a const this far down would exist.
function defaultMode() {
  return state.intent ?? 'done';
}

function buildToolbar() {
  toolbar.innerHTML = `
    <button data-mode="record" title="Record this area (R)">${icon('record', 15)}<span>Record</span></button>
    <button data-mode="scroll" title="Scrolling capture: scroll the window and stitch it into one long picture (S)">${icon('scroll', 15)}<span>Scroll</span></button>
    <button data-mode="text" title="Extract the text in the selection (T)">${icon('text', 15)}<span>Extract</span></button>
    <button data-mode="qr" title="Read the QR code in the selection and copy its link or text (Q)">${icon('qr', 15)}<span>QR</span></button>
    <button data-mode="done" title="Copy and save (Enter)">${icon('check', 16)}<span>Done</span></button>
    <button data-mode="edit" title="Open in the editor (E)">${icon('edit', 15)}<span>Edit</span></button>`;
  paintToolbar();
  toolbar.addEventListener('mousedown', (event) => event.stopPropagation());
  toolbar.addEventListener('contextmenu', (event) => event.preventDefault());
  toolbar.addEventListener('click', (event) => {
    const mode = event.target.closest('button')?.dataset.mode;
    if (mode) confirmSelection({ mode });
  });
}

function paintToolbar() {
  const primary = defaultMode();
  toolbar.classList.toggle('icons-only', state.options.iconButtons);
  for (const button of toolbar.querySelectorAll('button')) {
    const mode = button.dataset.mode;
    const lead = mode === primary;
    button.classList.toggle('accent', lead);
    // Scroll is only there when the overlay was opened for it, as the way to
    // finish it. Record is always there: it has no hotkey of its own.
    if (mode === 'scroll') button.hidden = !lead;
    // Each button's own key, or Enter for the one Enter now takes.
    button.dataset.title ??= button.title;
    const base = button.dataset.title;
    button.title = lead ? base.replace(/\([^)]*\)$/, '(Enter)') : base.replace(/ \(Enter\)$/, '');
  }
}

function placeToolbar() {
  const current = state.sel;
  if (!current || state.options.confirmOnRelease || state.drag) {
    toolbar.hidden = true;
    return;
  }
  toolbar.hidden = false;
  const spot = toolbarSpot({
    sel: current,
    size: { width: toolbar.offsetWidth, height: toolbar.offsetHeight },
    screens: state.screens.map((s) => s.rect),
    pointer: state.pointer,
  });
  toolbar.style.transform = `translate(${Math.round(spot.x)}px, ${Math.round(spot.y)}px)`;
}

/* ---------------------------------------------------------------- output */

// Rebuilds the selected rectangle at full device resolution, stitching across
// monitors when the selection straddles two of them. `rect` is in the same
// space as every screen's rect: overlay-local for a selection, desktop
// coordinates for a direct grab.
function cropSelection(rect, screens = state.screens) {
  const centre = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  const scale = screenAt(centre, screens)?.scale ?? 1;

  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(rect.width * scale));
  out.height = Math.max(1, Math.round(rect.height * scale));
  const c = out.getContext('2d');
  c.imageSmoothingEnabled = false;

  for (const screen of screens) {
    const ix = Math.max(rect.x, screen.rect.x);
    const iy = Math.max(rect.y, screen.rect.y);
    const ir = Math.min(rect.x + rect.width, screen.rect.x + screen.rect.width);
    const ib = Math.min(rect.y + rect.height, screen.rect.y + screen.rect.height);
    if (ir <= ix || ib <= iy) continue;

    c.drawImage(
      screen.canvas,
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

async function confirmSelection(options = {}) {
  const current = state.sel;
  if (state.done || !current || current.width < 2 || current.height < 2) return;
  state.done = true;
  state.active = false;
  const rect = clampToDesktop(current);
  // Take the overlay off the screen before encoding rather than after. The
  // encode runs off canvases we already hold, so it does not need the overlay
  // up, and the selection should disappear on the click rather than a beat
  // later.
  window.snapture.region.dismiss();
  // A monitor the selection reaches onto may still have been opening its
  // capturer when the overlay went up, and its canvas would be empty.
  if (allFrames) await allFrames;
  const cut = cropSelection(rect);
  const shot = toBitmap(cut);
  // Hands the copy's memory back now rather than whenever it is collected.
  cut.width = 0;
  cut.height = 0;
  // The overlay is down and the pixels are in hand: the streams have done their
  // job and start counting down to release.
  idleDown();
  window.snapture.region.confirm({
    ...shot,
    // Which button finished the selection: see finishFromRegion.
    mode: options.mode ?? 'done',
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
  idleDown();
  window.snapture.region.cancel();
}

/* ----------------------------------------------------------- interaction */

const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

function handlePoint(rect, id) {
  return {
    x: rect.x + (id.includes('w') ? 0 : id.includes('e') ? rect.width : rect.width / 2),
    y: rect.y + (id.includes('n') ? 0 : id.includes('s') ? rect.height : rect.height / 2),
  };
}

// Which way each handle stretches the selection.
const RESIZE_CURSOR = {
  nw: 'nwse-resize', se: 'nwse-resize',
  ne: 'nesw-resize', sw: 'nesw-resize',
  n: 'ns-resize', s: 'ns-resize',
  e: 'ew-resize', w: 'ew-resize',
};

let hotHandle = null;
function setHotHandle(id) {
  if (id === hotHandle) return;
  if (hotHandle) sel.querySelector(`.handle.${hotHandle}`)?.classList.remove('hot');
  if (id) sel.querySelector(`.handle.${id}`)?.classList.add('hot');
  hotHandle = id;
}

// The overlay hides the system cursor and draws a crosshair instead. That is
// right while aiming, but it leaves the handles and the toolbar looking dead:
// nothing tells you they can be grabbed. So whenever the pointer is over
// something grabbable, hand the real cursor back to say what will happen, grow
// the handle underneath it, and drop the crosshair while that is showing.
function updateAffordance(overToolbar = false) {
  const drag = state.drag;
  let cursor = 'none';
  let hot = null;

  if (drag?.kind === 'resize') {
    hot = drag.handle;
    cursor = RESIZE_CURSOR[drag.handle];
  } else if (drag?.kind === 'move') {
    cursor = 'grabbing';
  } else if (!drag) {
    if (overToolbar) {
      cursor = 'pointer';
    } else {
      hot = hitHandle(state.pointer);
      if (hot) {
        cursor = RESIZE_CURSOR[hot];
      } else if (state.sel && !state.options.confirmOnRelease && inside(state.sel, state.pointer)) {
        cursor = 'grab';
      }
    }
  }

  setHotHandle(hot);
  document.body.style.cursor = cursor;
  // Leave it alone entirely when the user has turned the crosshair off.
  if (state.options.showCrosshair) crosshair.hidden = cursor !== 'none';
}

const overToolbar = (event) =>
  event.target instanceof Element && event.target.closest('#toolbar') !== null;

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
    updateAffordance();
    return;
  }
  if (state.sel && !state.options.confirmOnRelease && inside(state.sel, pt)) {
    state.drag = { kind: 'move', start: pt, origin: { ...state.sel } };
    toolbar.hidden = true;
    updateAffordance();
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

  updateAffordance(overToolbar(event));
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
      if (state.options.confirmOnRelease) return confirmSelection({ mode: defaultMode() });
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
    confirmSelection({ mode: defaultMode() });
    return;
  }
  placeToolbar();
  updateAffordance();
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
  if (key === 'Enter') return confirmSelection({ mode: defaultMode() });
  if (key === 'e' || key === 'E') return confirmSelection({ mode: 'edit' });
  if (key === 't' || key === 'T') return confirmSelection({ mode: 'text' });
  if ((key === 'q' || key === 'Q') && !event.ctrlKey) return confirmSelection({ mode: 'qr' });
  if ((key === 'f' || key === 'F') && !event.ctrlKey) return confirmSelection({ mode: 'pin' });
  if ((key === 'r' || key === 'R') && !event.ctrlKey) return confirmSelection({ mode: 'record' });
  if ((key === 's' || key === 'S') && !event.ctrlKey) return confirmSelection({ mode: 'scroll' });
  // Before the bare C below, which copies the colour under the cursor.
  if ((key === 'c' || key === 'C') && event.ctrlKey) return confirmSelection({ mode: 'copy' });

  if (key === 'c' || key === 'C') {
    state.done = true;
    state.active = false;
    idleDown();
    window.snapture.region.pickColor(state.colorHex);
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
      if (state.options.confirmOnRelease) return confirmSelection({ mode: defaultMode() });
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

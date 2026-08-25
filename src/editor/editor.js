import { icon } from '../shared/icons.js';
import { bitmapFromTransfer } from '../shared/bitmap.js';
import { followSystemAccent } from '../shared/accent.js';
import {
  SHAPES_WITH_ENDS,
  bounds,
  createObject,
  drawObject,
  measureText,
  normalized,
  topmostAt,
  translate,
} from './scene.js';

const el = (id) => document.getElementById(id);
const canvas = el('canvas');
const ctx = canvas.getContext('2d');
const holder = el('canvas-holder');
const stageWrap = el('stage');
const textInput = el('text-input');
const propsBar = el('props');
const toolsBar = el('tools');
const dpr = window.devicePixelRatio || 1;

const TOOLS = [
  { id: 'select', icon: 'cursor', label: 'Select / move', key: '1' },
  { id: 'rect', icon: 'rect', label: 'Rectangle', key: '2' },
  { id: 'ellipse', icon: 'ellipse', label: 'Ellipse', key: '3' },
  { id: 'arrow', icon: 'arrow', label: 'Arrow', key: '4' },
  { id: 'line', icon: 'line', label: 'Line', key: '5' },
  { id: 'pen', icon: 'pen', label: 'Freehand pen', key: '6' },
  { id: 'highlighter', icon: 'highlighter', label: 'Highlighter', key: '7' },
  { id: 'text', icon: 'text', label: 'Text', key: '8' },
  { id: 'counter', icon: 'counter', label: 'Step counter', key: '9' },
  { id: 'blur', icon: 'blur', label: 'Blur', key: 'b' },
  { id: 'pixelate', icon: 'pixelate', label: 'Pixelate', key: 'p' },
  { id: 'spotlight', icon: 'image', label: 'Spotlight (dim outside)', key: 'l' },
  { id: 'crop', icon: 'crop', label: 'Crop', key: 'r' },
];

const PALETTE = [
  '#ff3b30',
  '#ff9500',
  '#ffd60a',
  '#34c759',
  '#4cc2ff',
  '#0a84ff',
  '#bf5af2',
  '#ff2d95',
  '#ffffff',
  '#8e8e93',
  '#000000',
];

const state = {
  source: null, // untouched capture, an ImageBitmap
  crop: { x: 0, y: 0, w: 0, h: 0 },
  objects: [],
  selected: null,
  tool: 'select',
  drag: null,
  zoom: 1,
  fitted: true,
  counter: 1,
  meta: {},
  editing: null,
  style: {
    stroke: '#ff3b30',
    fill: 'transparent',
    width: 4,
    opacity: 1,
    fontSize: 28,
    fontFamily: 'Segoe UI',
    bold: true,
    italic: false,
    radius: 0,
    shadow: true,
    amount: 12,
    counterText: '#ffffff',
  },
};

let accentColor = '#4cc2ff';
const history = { past: [], future: [] };
const scene = document.createElement('canvas');
const sceneCtx = scene.getContext('2d');
let sceneDirty = true;
let frame = 0;

const invalidate = (dirty = true) => {
  if (dirty) sceneDirty = true;
  if (!frame) frame = requestAnimationFrame(paint);
};

/* ------------------------------------------------------------------ init */

init();

async function init() {
  followSystemAccent((palette) => {
    accentColor = palette.accent;
    invalidate(false);
  });
  buildTools();
  wireChrome();
  wireCanvas();
  wireKeyboard();

  const payload = await window.nano.payload();
  if (!payload) {
    el('readout-size').textContent = 'No capture loaded';
    return;
  }
  Object.assign(state.style, payload.settings ?? {}, {
    stroke: payload.settings?.strokeColor ?? state.style.stroke,
    fill: payload.settings?.fillColor ?? 'transparent',
    width: payload.settings?.strokeWidth ?? state.style.width,
    fontSize: payload.settings?.fontSize ?? state.style.fontSize,
    fontFamily: payload.settings?.fontFamily ?? state.style.fontFamily,
    shadow: payload.settings?.shadow ?? true,
    amount: payload.settings?.blurRadius ?? 12,
  });
  state.meta = payload.meta ?? {};

  state.source = await bitmapFromTransfer(payload);
  state.crop = { x: 0, y: 0, w: state.source.width, h: state.source.height };

  renderProps();
  updateHistoryButtons();
  layout();
  await fitWindowToImage();
  invalidate();
}

/* ---------------------------------------------------------------- chrome */

function buildTools() {
  toolsBar.innerHTML = TOOLS.map(
    (tool) =>
      `<button class="dock-btn" data-tool="${tool.id}" title="${tool.label} (${tool.key.toUpperCase()})">${icon(tool.icon, 16)}</button>`,
  ).join('');
  toolsBar.addEventListener('click', (event) => {
    const id = event.target.closest('button')?.dataset.tool;
    if (id) setTool(id);
  });
  syncToolButtons();
}

function syncToolButtons() {
  for (const button of toolsBar.querySelectorAll('button')) {
    button.classList.toggle('active', button.dataset.tool === state.tool);
  }
  canvas.classList.toggle('tool-select', state.tool === 'select');
}

function wireChrome() {
  el('win-min').innerHTML = icon('minimize', 13);
  el('win-close').innerHTML = icon('close', 13);
  el('undo').innerHTML = icon('undo', 15);
  el('redo').innerHTML = icon('redo', 15);
  el('act-copy').innerHTML = icon('copy', 15);
  el('act-saveas').innerHTML = icon('save', 15);
  el('act-print').innerHTML = icon('print', 15);
  el('act-done').innerHTML = `${icon('check', 15)}<span>Done</span>`;

  el('win-min').onclick = () => window.nano.window.minimize();
  el('win-close').onclick = () => window.close();
  el('undo').onclick = undo;
  el('redo').onclick = redo;
  el('act-copy').onclick = copyToClipboard;
  el('act-saveas').onclick = saveAs;
  el('act-print').onclick = () => window.nano.editor.print(exportDataURL());
  el('act-done').onclick = finish;

  window.addEventListener('resize', () => {
    if (state.fitted) fitToWindow();
    // Resizing may have re-wrapped the dock; if its height moved, the window
    // needs fitting again around the new chrome.
    if (state.source && Math.abs(chromeHeight() - reportedChrome) > 1) fitWindowToImage(false);
  });
}

/* ------------------------------------------------------------------ view */

function viewScale() {
  return state.zoom / dpr;
}

function fitToWindow() {
  if (!state.source) return;
  const availableW = stageWrap.clientWidth;
  const availableH = stageWrap.clientHeight;
  const ratio = Math.min(availableW / (state.crop.w / dpr), availableH / (state.crop.h / dpr), 1);
  state.zoom = Math.max(0.05, ratio);
  state.fitted = true;
  layout();
}

// Asks the main process to wrap the window tightly around the picture: the
// image at 100% plus the dock, with the aspect ratio locked so it can never be
// dragged out to leave empty space around the image.
//
// The dock wraps in narrow windows, so its height depends on the width we are
// about to ask for. Measure, resize, then re-measure until it settles.
let reportedChrome = -1;
let fitPasses = 0;

function chromeHeight() {
  return Math.ceil(el('dockbar').getBoundingClientRect().height);
}

async function fitWindowToImage(reset = true) {
  if (!state.source) return;
  if (reset) fitPasses = 0;
  if (fitPasses > 4) return;
  fitPasses += 1;

  const chrome = chromeHeight();
  reportedChrome = chrome;
  const applied = await window.nano.editor.fitWindow({
    imageWidth: Math.round(state.crop.w / dpr),
    imageHeight: Math.round(state.crop.h / dpr),
    chromeHeight: chrome,
  });
  if (!applied) return;
  state.fitted = true;
  fitToWindow();
}

function setZoom(zoom) {
  state.zoom = Math.max(0.05, Math.min(8, zoom));
  state.fitted = false;
  layout();
}

function layout() {
  const scale = viewScale();
  const cssW = Math.max(1, Math.round(state.crop.w * scale));
  const cssH = Math.max(1, Math.round(state.crop.h * scale));
  holder.style.width = `${cssW}px`;
  holder.style.height = `${cssH}px`;
  canvas.style.width = `${cssW}px`;
  canvas.style.height = `${cssH}px`;
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  el('readout-size').textContent = `${state.crop.w} x ${state.crop.h} - ${Math.round(state.zoom * 100)}%`;
  positionTextInput();
  invalidate(false);
}

function toImage(event) {
  const rect = canvas.getBoundingClientRect();
  const scale = viewScale();
  return { x: (event.clientX - rect.left) / scale, y: (event.clientY - rect.top) / scale };
}

/* --------------------------------------------------------------- painting */

function renderSceneCanvas() {
  scene.width = state.crop.w;
  scene.height = state.crop.h;
  sceneCtx.setTransform(1, 0, 0, 1, 0, 0);
  sceneCtx.clearRect(0, 0, scene.width, scene.height);
  sceneCtx.drawImage(
    state.source,
    state.crop.x,
    state.crop.y,
    state.crop.w,
    state.crop.h,
    0,
    0,
    state.crop.w,
    state.crop.h,
  );
  for (const obj of state.objects) {
    if (state.editing && state.editing.id === obj.id) continue;
    drawObject(sceneCtx, obj, scene);
  }
  sceneDirty = false;
}

function paint() {
  frame = 0;
  if (!state.source) return;
  if (sceneDirty) renderSceneCanvas();

  const scale = viewScale() * dpr;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = state.zoom < 1;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(scene, 0, 0, canvas.width, canvas.height);

  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  const unit = 1 / viewScale(); // one CSS pixel expressed in image units

  if (state.drag?.preview) drawObject(ctx, state.drag.preview, scene);
  if (state.tool === 'crop' && state.drag?.cropRect) drawCropOverlay(state.drag.cropRect, unit);
  if (state.selected && !state.editing) drawSelection(state.selected, unit);
}

function drawSelection(obj, unit) {
  const b = bounds(obj);
  ctx.save();
  ctx.strokeStyle = accentColor;
  ctx.lineWidth = unit;
  ctx.setLineDash([4 * unit, 3 * unit]);
  ctx.strokeRect(b.x - 2 * unit, b.y - 2 * unit, b.w + 4 * unit, b.h + 4 * unit);
  ctx.setLineDash([]);
  for (const point of handlePoints(obj)) {
    ctx.fillStyle = accentColor;
    ctx.strokeStyle = '#0b0d10';
    ctx.beginPath();
    ctx.rect(point.x - 4 * unit, point.y - 4 * unit, 8 * unit, 8 * unit);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

function drawCropOverlay(rect, unit) {
  const n = normalized({ ...rect, type: 'rect' });
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  ctx.beginPath();
  ctx.rect(0, 0, state.crop.w, state.crop.h);
  ctx.rect(n.x, n.y, n.w, n.h);
  ctx.fill('evenodd');
  ctx.strokeStyle = accentColor;
  ctx.lineWidth = unit;
  ctx.strokeRect(n.x, n.y, n.w, n.h);
  ctx.restore();
}

function handlePoints(obj) {
  if (SHAPES_WITH_ENDS.has(obj.type)) {
    return [
      { id: 'start', x: obj.x, y: obj.y },
      { id: 'end', x: obj.x + obj.w, y: obj.y + obj.h },
    ];
  }
  if (obj.type === 'pen' || obj.type === 'highlighter' || obj.type === 'text' || obj.type === 'counter') {
    return [];
  }
  const b = bounds(obj);
  return [
    { id: 'nw', x: b.x, y: b.y },
    { id: 'n', x: b.x + b.w / 2, y: b.y },
    { id: 'ne', x: b.x + b.w, y: b.y },
    { id: 'e', x: b.x + b.w, y: b.y + b.h / 2 },
    { id: 'se', x: b.x + b.w, y: b.y + b.h },
    { id: 's', x: b.x + b.w / 2, y: b.y + b.h },
    { id: 'sw', x: b.x, y: b.y + b.h },
    { id: 'w', x: b.x, y: b.y + b.h / 2 },
  ];
}

/* -------------------------------------------------------------- documents */

function snapshot() {
  return { objects: structuredClone(state.objects), crop: { ...state.crop }, counter: state.counter };
}

function commit() {
  history.past.push(snapshot());
  if (history.past.length > 80) history.past.shift();
  history.future.length = 0;
  updateHistoryButtons();
}

function restore(entry) {
  state.objects = structuredClone(entry.objects);
  state.counter = entry.counter;
  const cropChanged = entry.crop.w !== state.crop.w || entry.crop.h !== state.crop.h;
  state.crop = { ...entry.crop };
  state.selected = null;
  if (cropChanged) layout();
  invalidate();
  renderProps();
}

function undo() {
  const entry = history.past.pop();
  if (!entry) return;
  history.future.push(snapshot());
  restore(entry);
  updateHistoryButtons();
}

function redo() {
  const entry = history.future.pop();
  if (!entry) return;
  history.past.push(snapshot());
  restore(entry);
  updateHistoryButtons();
}

function updateHistoryButtons() {
  el('undo').disabled = history.past.length === 0;
  el('redo').disabled = history.future.length === 0;
}

/* ------------------------------------------------------------------ tools */

function setTool(id) {
  commitTextEdit();
  if (id !== 'crop') state.drag = null;
  state.tool = id;
  if (id !== 'select') state.selected = null;
  syncToolButtons();
  renderProps();
  invalidate(false);
}

function styleTarget() {
  return state.selected ? state.selected.style : state.style;
}

function applyStyle(patch) {
  if (state.selected) {
    commit();
    Object.assign(state.selected.style, patch);
    if (state.selected.type === 'text') measureText(sceneCtx, state.selected);
    invalidate();
  }
  Object.assign(state.style, patch);
  renderProps();
  if (state.editing) styleTextInput();
}

/* ------------------------------------------------------------- properties */

function renderProps() {
  const tool = state.selected ? state.selected.type : state.tool;
  const style = styleTarget();
  const parts = [];

  const colorRow = (label, key, allowNone) =>
    `<div class="prop"><label>${label}</label><div class="swatches" data-key="${key}">
      ${allowNone ? `<i class="swatch none${style[key] === 'transparent' ? ' active' : ''}" data-color="transparent" title="None"></i>` : ''}
      ${PALETTE.map(
        (color) =>
          `<i class="swatch${style[key]?.toLowerCase() === color ? ' active' : ''}" data-color="${color}" style="background:${color}"></i>`,
      ).join('')}
      <input type="color" data-key="${key}" value="${style[key] && style[key] !== 'transparent' ? style[key] : '#ffffff'}" />
    </div></div>`;

  const slider = (label, key, min, max, step, suffix = '') =>
    `<div class="prop"><label>${label}</label>
      <input type="range" data-key="${key}" min="${min}" max="${max}" step="${step}" value="${style[key]}" />
      <span class="value">${style[key]}${suffix}</span></div>`;

  const toggle = (label, key) =>
    `<label class="prop toggle"><input type="checkbox" data-key="${key}" ${style[key] ? 'checked' : ''} />${label}</label>`;

  if (tool === 'select' && !state.selected) {
    parts.push('<div class="prop note">Pick a tool, or click a shape to edit it</div>');
  } else if (tool === 'blur' || tool === 'pixelate') {
    parts.push(slider(tool === 'blur' ? 'Strength' : 'Block size', 'amount', 2, 60, 1, 'px'));
  } else if (tool === 'spotlight') {
    parts.push(slider('Dim', 'amount', 0.1, 0.95, 0.05));
    parts.push(slider('Corner', 'radius', 0, 60, 1, 'px'));
  } else if (tool === 'crop') {
    parts.push('<div class="prop note">Drag a region, then press Enter</div>');
    if (state.drag?.cropRect) parts.push('<div class="prop"><button class="mini" data-act="apply-crop">Apply crop</button></div>');
  } else if (tool === 'text') {
    parts.push(colorRow('Text', 'stroke', false));
    parts.push(colorRow('Box', 'fill', true));
    parts.push(slider('Size', 'fontSize', 10, 140, 1, 'px'));
    parts.push(toggle('Bold', 'bold'));
    parts.push(toggle('Italic', 'italic'));
    parts.push(toggle('Shadow', 'shadow'));
  } else if (tool === 'counter') {
    parts.push(colorRow('Colour', 'stroke', false));
    parts.push(colorRow('Number', 'counterText', false));
    parts.push(slider('Size', 'fontSize', 12, 90, 1, 'px'));
    if (!state.selected) {
      parts.push(
        `<div class="prop"><label>Next</label><input type="number" id="counter-next" min="1" value="${state.counter}" style="width:62px" /></div>`,
      );
    }
  } else {
    parts.push(colorRow('Colour', 'stroke', false));
    if (tool === 'rect' || tool === 'ellipse') parts.push(colorRow('Fill', 'fill', true));
    parts.push(slider('Width', 'width', 1, 40, 1, 'px'));
    if (tool === 'rect') parts.push(slider('Corner', 'radius', 0, 60, 1, 'px'));
    parts.push(slider('Opacity', 'opacity', 0.1, 1, 0.05));
    if (tool !== 'highlighter') parts.push(toggle('Shadow', 'shadow'));
  }

  if (state.selected) {
    parts.push(`<div class="prop"><button class="mini" data-act="duplicate">Duplicate</button>
      <button class="mini danger" data-act="delete">${icon('trash', 13)}Delete</button></div>`);
  }

  propsBar.innerHTML = parts.join('');
  wireProps();
}

function wireProps() {
  propsBar.querySelectorAll('.swatch').forEach((swatch) => {
    swatch.addEventListener('click', () => {
      const key = swatch.parentElement.dataset.key;
      applyStyle({ [key]: swatch.dataset.color });
    });
  });
  propsBar.querySelectorAll('input[type="color"]').forEach((input) => {
    input.addEventListener('input', () => applyStyle({ [input.dataset.key]: input.value }));
  });
  propsBar.querySelectorAll('input[type="range"]').forEach((input) => {
    input.addEventListener('input', () => {
      const value = Number(input.value);
      input.nextElementSibling.textContent = `${value}${input.nextElementSibling.textContent.replace(/^[\d.]+/, '')}`;
      if (state.selected) {
        Object.assign(state.selected.style, { [input.dataset.key]: value });
        if (state.selected.type === 'text') measureText(sceneCtx, state.selected);
        invalidate();
      }
      state.style[input.dataset.key] = value;
      if (state.editing) styleTextInput();
    });
    input.addEventListener('change', () => {
      if (state.selected) commit();
    });
  });
  propsBar.querySelectorAll('input[type="checkbox"]').forEach((input) => {
    input.addEventListener('change', () => applyStyle({ [input.dataset.key]: input.checked }));
  });
  const counterNext = el('counter-next');
  if (counterNext) counterNext.addEventListener('change', () => (state.counter = Number(counterNext.value) || 1));

  propsBar.querySelectorAll('[data-act]').forEach((button) => {
    button.addEventListener('click', () => {
      const act = button.dataset.act;
      if (act === 'delete') deleteSelected();
      if (act === 'duplicate') duplicateSelected();
      if (act === 'apply-crop') applyCrop();
    });
  });
}

/* ----------------------------------------------------------- canvas input */

function wireCanvas() {
  canvas.addEventListener('mousedown', onMouseDown);
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup', onMouseUp);
  canvas.addEventListener('dblclick', onDoubleClick);
  canvas.addEventListener('mousemove', (event) => {
    const pt = toImage(event);
    el('readout-pos').textContent = `${Math.round(pt.x)}, ${Math.round(pt.y)}`;
  });
  stageWrap.addEventListener(
    'wheel',
    (event) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      setZoom(state.zoom * (event.deltaY < 0 ? 1.12 : 1 / 1.12));
    },
    { passive: false },
  );
}

function onMouseDown(event) {
  if (event.button !== 0) return;
  commitTextEdit();
  const pt = toImage(event);
  const unit = 1 / viewScale();

  if (state.tool === 'select') {
    if (state.selected) {
      const handle = handlePoints(state.selected).find(
        (p) => Math.abs(p.x - pt.x) <= 6 * unit && Math.abs(p.y - pt.y) <= 6 * unit,
      );
      if (handle) {
        state.drag = { mode: 'resize', handle: handle.id, start: pt, origin: structuredClone(state.selected) };
        return;
      }
    }
    const hit = topmostAt(state.objects, pt, 6 * unit);
    state.selected = hit;
    if (hit) state.drag = { mode: 'move', start: pt, origin: structuredClone(hit) };
    renderProps();
    invalidate(false);
    return;
  }

  if (state.tool === 'crop') {
    state.drag = { mode: 'crop', start: pt, cropRect: { x: pt.x, y: pt.y, w: 0, h: 0 } };
    invalidate(false);
    return;
  }

  if (state.tool === 'text') {
    startTextObject(pt);
    return;
  }

  if (state.tool === 'counter') {
    commit();
    const obj = createObject('counter', state.style, { x: pt.x, y: pt.y, number: state.counter });
    state.objects.push(obj);
    state.counter += 1;
    renderProps();
    invalidate();
    return;
  }

  commit();
  const style = { ...state.style };
  if (state.tool === 'blur' || state.tool === 'pixelate') style.amount = state.style.amount;
  const obj = createObject(state.tool, style, { x: pt.x, y: pt.y, w: 0, h: 0 });
  if (state.tool === 'pen' || state.tool === 'highlighter') obj.points = [pt];
  state.drag = { mode: 'create', start: pt, preview: obj };
  invalidate(false);
}

function onMouseMove(event) {
  const drag = state.drag;
  if (!drag) return;
  const pt = toImage(event);

  if (drag.mode === 'create') {
    const obj = drag.preview;
    if (obj.type === 'pen' || obj.type === 'highlighter') {
      const last = obj.points[obj.points.length - 1];
      if (Math.hypot(pt.x - last.x, pt.y - last.y) > 1.2) obj.points.push(pt);
    } else {
      let end = pt;
      if (event.shiftKey) end = constrain(drag.start, pt, obj.type);
      obj.w = end.x - drag.start.x;
      obj.h = end.y - drag.start.y;
    }
    invalidate(false);
    return;
  }

  if (drag.mode === 'move') {
    if (!drag.committed) {
      drag.committed = true;
      commit();
    }
    const dx = pt.x - drag.start.x;
    const dy = pt.y - drag.start.y;
    const fresh = structuredClone(drag.origin);
    translate(fresh, dx, dy);
    Object.assign(state.selected, fresh);
    invalidate();
    return;
  }

  if (drag.mode === 'resize') {
    if (!drag.committed) {
      drag.committed = true;
      commit();
    }
    resizeSelected(drag, pt, event.shiftKey);
    invalidate();
    return;
  }

  if (drag.mode === 'crop') {
    drag.cropRect = { x: drag.start.x, y: drag.start.y, w: pt.x - drag.start.x, h: pt.y - drag.start.y };
    invalidate(false);
  }
}

function onMouseUp() {
  const drag = state.drag;
  if (!drag) return;

  if (drag.mode === 'create') {
    const obj = drag.preview;
    const big =
      obj.points.length > 1 || Math.abs(obj.w) > 3 || Math.abs(obj.h) > 3;
    if (big) {
      state.objects.push(obj);
      state.selected = null;
    } else {
      history.past.pop();
      updateHistoryButtons();
    }
    state.drag = null;
    invalidate();
    return;
  }

  if (drag.mode === 'crop') {
    state.drag = { mode: null, cropRect: drag.cropRect };
    renderProps();
    invalidate(false);
    return;
  }

  state.drag = null;
  invalidate(false);
}

function constrain(start, pt, type) {
  if (SHAPES_WITH_ENDS.has(type)) {
    const dx = pt.x - start.x;
    const dy = pt.y - start.y;
    const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
    const length = Math.hypot(dx, dy);
    return { x: start.x + Math.cos(angle) * length, y: start.y + Math.sin(angle) * length };
  }
  const size = Math.max(Math.abs(pt.x - start.x), Math.abs(pt.y - start.y));
  return { x: start.x + Math.sign(pt.x - start.x) * size, y: start.y + Math.sign(pt.y - start.y) * size };
}

function resizeSelected(drag, pt, square) {
  const obj = state.selected;
  const origin = drag.origin;
  if (SHAPES_WITH_ENDS.has(obj.type)) {
    const end = square ? constrain({ x: origin.x, y: origin.y }, pt, obj.type) : pt;
    if (drag.handle === 'start') {
      obj.x = end.x;
      obj.y = end.y;
      obj.w = origin.x + origin.w - end.x;
      obj.h = origin.y + origin.h - end.y;
    } else {
      obj.w = end.x - obj.x;
      obj.h = end.y - obj.y;
    }
    return;
  }
  const dx = pt.x - drag.start.x;
  const dy = pt.y - drag.start.y;
  const b = bounds(origin);
  let { x, y, w, h } = b;
  if (drag.handle.includes('w')) {
    x += dx;
    w -= dx;
  }
  if (drag.handle.includes('e')) w += dx;
  if (drag.handle.includes('n')) {
    y += dy;
    h -= dy;
  }
  if (drag.handle.includes('s')) h += dy;
  obj.x = x;
  obj.y = y;
  obj.w = w;
  obj.h = h;
}

function onDoubleClick(event) {
  const pt = toImage(event);
  const hit = topmostAt(state.objects, pt, 6 / viewScale());
  if (hit?.type === 'text') {
    state.selected = hit;
    beginTextEdit(hit);
  }
}

/* -------------------------------------------------------------- text tool */

function startTextObject(pt) {
  commit();
  const obj = createObject('text', state.style, { x: pt.x, y: pt.y, text: '' });
  state.objects.push(obj);
  state.selected = obj;
  beginTextEdit(obj);
}

function beginTextEdit(obj) {
  state.editing = obj;
  textInput.hidden = false;
  textInput.value = obj.text;
  styleTextInput();
  positionTextInput();
  invalidate();
  requestAnimationFrame(() => {
    textInput.focus();
    textInput.setSelectionRange(textInput.value.length, textInput.value.length);
  });
}

function styleTextInput() {
  const obj = state.editing;
  if (!obj) return;
  const scale = viewScale();
  const style = state.selected === obj ? obj.style : state.style;
  textInput.style.font = `${style.italic ? 'italic ' : ''}${style.bold ? '600 ' : ''}${style.fontSize * scale}px "${style.fontFamily}", "Segoe UI", sans-serif`;
  textInput.style.color = style.stroke;
  autoSizeTextInput();
}

function positionTextInput() {
  const obj = state.editing;
  if (!obj) return;
  const scale = viewScale();
  textInput.style.left = `${obj.x * scale - 2}px`;
  textInput.style.top = `${obj.y * scale - 2}px`;
  autoSizeTextInput();
}

function autoSizeTextInput() {
  textInput.style.width = '10px';
  textInput.style.height = '10px';
  textInput.style.width = `${textInput.scrollWidth + 8}px`;
  textInput.style.height = `${textInput.scrollHeight + 4}px`;
}

textInput.addEventListener('input', () => {
  if (!state.editing) return;
  state.editing.text = textInput.value;
  autoSizeTextInput();
});

textInput.addEventListener('keydown', (event) => {
  event.stopPropagation();
  if (event.key === 'Escape' || (event.key === 'Enter' && event.ctrlKey)) {
    event.preventDefault();
    commitTextEdit();
  }
});

textInput.addEventListener('blur', commitTextEdit);

function commitTextEdit() {
  const obj = state.editing;
  if (!obj) return;
  state.editing = null;
  textInput.hidden = true;
  obj.text = textInput.value;
  if (!obj.text.trim()) {
    state.objects = state.objects.filter((item) => item.id !== obj.id);
    if (state.selected?.id === obj.id) state.selected = null;
  } else {
    measureText(sceneCtx, obj);
  }
  renderProps();
  invalidate();
}

/* ------------------------------------------------------------------ crop */

function applyCrop() {
  const rect = state.drag?.cropRect;
  if (!rect) return;
  const n = normalized({ ...rect, type: 'rect' });
  const x = Math.max(0, Math.round(n.x));
  const y = Math.max(0, Math.round(n.y));
  const w = Math.max(1, Math.min(Math.round(n.w), state.crop.w - x));
  const h = Math.max(1, Math.min(Math.round(n.h), state.crop.h - y));
  if (w < 4 || h < 4) return;

  commit();
  state.crop = { x: state.crop.x + x, y: state.crop.y + y, w, h };
  for (const obj of state.objects) translate(obj, -x, -y);
  state.drag = null;
  state.selected = null;
  setTool('select');
  layout();
  fitWindowToImage();
  invalidate();
}

/* --------------------------------------------------------------- editing */

function deleteSelected() {
  if (!state.selected) return;
  commit();
  state.objects = state.objects.filter((obj) => obj.id !== state.selected.id);
  state.selected = null;
  renderProps();
  invalidate();
}

function duplicateSelected() {
  if (!state.selected) return;
  commit();
  const copy = structuredClone(state.selected);
  copy.id = Date.now();
  translate(copy, 16, 16);
  state.objects.push(copy);
  state.selected = copy;
  renderProps();
  invalidate();
}

function nudge(dx, dy) {
  if (!state.selected) return;
  translate(state.selected, dx, dy);
  invalidate();
}

/* ---------------------------------------------------------------- output */

function exportDataURL() {
  if (sceneDirty) renderSceneCanvas();
  return scene.toDataURL('image/png');
}

async function copyToClipboard() {
  await window.nano.editor.copy(exportDataURL());
  flash(el('act-copy'), 'Copied');
}

async function saveAs() {
  const filePath = await window.nano.editor.saveAs({ dataURL: exportDataURL(), meta: state.meta });
  if (filePath) flash(el('act-saveas'), 'Saved');
}

function finish() {
  window.nano.editor.complete({
    dataURL: exportDataURL(),
    meta: { ...state.meta, width: state.crop.w, height: state.crop.h },
  });
}

function flash(button, label) {
  const original = button.innerHTML;
  button.innerHTML = `${icon('check', 15)}<span>${label}</span>`;
  setTimeout(() => (button.innerHTML = original), 1100);
}

/* -------------------------------------------------------------- keyboard */

function wireKeyboard() {
  window.addEventListener('keydown', (event) => {
    if (event.target === textInput) return;
    const key = event.key.toLowerCase();

    if (event.ctrlKey && key === 'z') {
      event.preventDefault();
      return event.shiftKey ? redo() : undo();
    }
    if (event.ctrlKey && key === 'y') {
      event.preventDefault();
      return redo();
    }
    if (event.ctrlKey && key === 'c') {
      event.preventDefault();
      return copyToClipboard();
    }
    if (event.ctrlKey && event.shiftKey && key === 's') {
      event.preventDefault();
      return saveAs();
    }
    if (event.ctrlKey && key === 's') {
      event.preventDefault();
      return finish();
    }
    if (event.ctrlKey && key === 'd') {
      event.preventDefault();
      return duplicateSelected();
    }
    if (event.ctrlKey && (key === '0' || key === '=' || key === '-')) {
      event.preventDefault();
      if (key === '0') return fitToWindow();
      return setZoom(state.zoom * (key === '=' ? 1.25 : 1 / 1.25));
    }

    if (key === 'escape') {
      if (state.selected) {
        state.selected = null;
        renderProps();
        return invalidate(false);
      }
      return window.close();
    }
    if (key === 'enter' && state.tool === 'crop') {
      event.preventDefault();
      return applyCrop();
    }
    if (key === 'delete' || key === 'backspace') {
      event.preventDefault();
      return deleteSelected();
    }
    if (key === '[' || key === ']') {
      const next = Math.max(1, Math.min(40, state.style.width + (key === ']' ? 1 : -1)));
      return applyStyle({ width: next });
    }

    const arrows = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] };
    if (arrows[key]) {
      event.preventDefault();
      const step = event.shiftKey ? 10 : 1;
      return nudge(arrows[key][0] * step, arrows[key][1] * step);
    }

    if (event.ctrlKey || event.altKey) return;
    const tool = TOOLS.find((item) => item.key === key);
    if (tool) setTool(tool.id);
  });
}

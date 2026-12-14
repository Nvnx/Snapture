// The trimmer: cut the start and end off a recording, or crop its picture,
// before it is saved.
// The recording is already on disk; this page only shows it, lets the two
// handles and the crop box be dragged, and makes the new version when asked. Main replaces
// the file with it (see electron/lib/trim.cjs).
//
//   MP4  shown in a <video>. Trimming plays the kept part back into a canvas
//        and records that with MediaRecorder, so it takes as long as the part
//        kept. No ffmpeg, as with recording.
//   GIF  read frame by frame with ImageDecoder. Trimming hands the kept frames
//        back to the app's own GIF encoder, which is quick.
//
// In GIF mode, opened from a video in the library, the page makes a GIF of the
// part kept instead: the video plays through it once and its frames go to the
// same encoder. The video itself is never changed or deleted.
import { icon } from '../shared/icons.js';
import { followSystemAccent } from '../shared/accent.js';
import { clampRange, moveHandle, isTrimmed, formatTime, framesInRange, frameAt, gifSizeOf } from './range.js';
import { fullCrop, isCropped, moveCrop, resizeCrop, drawCrop } from './crop.js';

const api = window.snapture.trim;
const el = (id) => document.getElementById(id);
const video = el('video');
const gifCanvas = el('gif');
const timeline = el('timeline');
const playButton = el('play');
const status = el('status');
const cropButton = el('crop');
const cropLayer = el('crop-layer');
const cropBox = el('crop-box');

const MP4_TYPES = [
  'video/mp4;codecs=avc1.640028',
  'video/mp4;codecs=avc1.42E01F',
  'video/mp4;codecs=avc1',
  'video/mp4',
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
];

const state = {
  // 'trim', or 'gif' to make a GIF from a video.
  mode: 'trim',
  gifMaxWidth: 1280,
  format: 'mp4',
  duration: 0,
  range: { start: 0, end: 0 },
  // The picture's own size, and the part of it kept. The box is remembered
  // while cropping is switched off, but only counts while it is on.
  size: { width: 0, height: 0 },
  crop: { x: 0, y: 0, w: 0, h: 0 },
  cropping: false,
  playhead: 0,
  playing: false,
  busy: false,
  ready: false,
  fps: 30,
  gif: null, // { decoder, frames, width, height, ctx, shown }
  showToken: 0,
  frameRequest: 0,
};

function say(text, tone = '') {
  status.textContent = text;
  status.className = `status${tone ? ` ${tone}` : ''}`;
}

function once(target, name, timeout) {
  return new Promise((resolve) => {
    const done = (value) => {
      target.removeEventListener(name, onEvent);
      clearTimeout(timer);
      resolve(value);
    };
    const onEvent = () => done(true);
    const timer = setTimeout(() => done(false), timeout);
    target.addEventListener(name, onEvent);
  });
}

/* ---------------------------------------------------------------- load */

async function load() {
  let job = null;
  try {
    job = await api.payload();
  } catch {
    job = null;
  }
  if (!job) {
    el('loading').textContent = 'The recording could not be opened.';
    return;
  }
  state.mode = job.mode === 'gif' ? 'gif' : 'trim';
  state.gifMaxWidth = job.gifMaxWidth || 1280;
  el('title').textContent = state.mode === 'gif' ? `Make a GIF from ${job.name}` : `Trim or crop ${job.name}`;
  if (state.mode === 'gif') enterGifMode();
  state.format = job.format;
  state.fps = job.fps || 30;
  try {
    if (job.format === 'gif') await loadGif(job);
    else await loadVideo(job);
  } catch (err) {
    el('loading').textContent = `The recording could not be opened: ${err?.message ?? err}`;
    return;
  }
  el('loading').hidden = true;
  state.size = state.gif
    ? { width: state.gif.width, height: state.gif.height }
    : { width: video.videoWidth, height: video.videoHeight };
  state.crop = fullCrop(state.size.width, state.size.height);
  state.ready = true;
  state.range = clampRange({ start: 0, end: state.duration }, state.duration);
  paint();
  setPlayhead(0);
}

async function loadVideo(job) {
  video.src = URL.createObjectURL(new Blob([job.bytes], { type: job.mime }));
  await new Promise((resolve, reject) => {
    video.onloadedmetadata = resolve;
    video.onerror = () => reject(new Error(video.error?.message || 'the format is not supported'));
  });
  video.onerror = null;
  let ms = Number.isFinite(video.duration) && video.duration > 0 ? video.duration * 1000 : 0;
  // A file straight out of MediaRecorder often does not say how long it is
  // until it has been read to the end; asking for a time past the end makes
  // the browser do that.
  if (!ms) {
    video.currentTime = 1e7;
    await once(video, 'seeked', 3000);
    if (Number.isFinite(video.duration) && video.duration > 0) ms = video.duration * 1000;
  }
  state.duration = ms || job.duration;
  video.hidden = false;
  await seek(0);
}

async function loadGif(job) {
  if (!('ImageDecoder' in window)) throw new Error('GIF frames cannot be read here');
  const decoder = new ImageDecoder({ data: job.bytes, type: 'image/gif' });
  await decoder.tracks.ready;
  await decoder.completed;
  const count = decoder.tracks.selectedTrack.frameCount;
  const frames = [];
  let width = 0;
  let height = 0;
  let at = 0;
  for (let i = 0; i < count; i += 1) {
    const { image } = await decoder.decode({ frameIndex: i });
    if (!i) {
      width = image.displayWidth;
      height = image.displayHeight;
    }
    // Durations in microseconds; the start of each frame is the sum of the
    // ones before it.
    const duration = Math.max(10, (image.duration ?? 100_000) / 1000);
    frames.push({ timestamp: at, duration });
    at += duration;
    image.close();
    if (i % 25 === 0) el('loading').textContent = `Reading frames… ${Math.round((i / count) * 100)}%`;
  }
  if (!frames.length) throw new Error('the GIF has no frames');
  gifCanvas.width = width;
  gifCanvas.height = height;
  state.gif = { decoder, frames, width, height, ctx: gifCanvas.getContext('2d'), shown: -1 };
  state.duration = at;
  gifCanvas.hidden = false;
  await showGif(0);
}

/* ------------------------------------------------------------- showing */

async function seek(ms) {
  const target = Math.max(0, ms) / 1000;
  if (Math.abs(video.currentTime - target) < 0.001) return true;
  video.currentTime = target;
  return once(video, 'seeked', 2000);
}

async function showGif(ms) {
  const g = state.gif;
  const index = frameAt(g.frames, ms);
  if (index === g.shown) return;
  const token = (state.showToken += 1);
  const { image } = await g.decoder.decode({ frameIndex: index });
  if (token === state.showToken) {
    g.ctx.clearRect(0, 0, g.width, g.height);
    g.ctx.drawImage(image, 0, 0);
    g.shown = index;
  }
  image.close();
}

const pct = (ms) => (state.duration ? (ms / state.duration) * 100 : 0);

function paint() {
  const { start, end } = state.range;
  el('handle-start').style.left = `${pct(start)}%`;
  el('handle-end').style.left = `${pct(end)}%`;
  el('range').style.left = `${pct(start)}%`;
  el('range').style.width = `${pct(end - start)}%`;
  el('shade-left').style.width = `${pct(start)}%`;
  el('shade-right').style.width = `${100 - pct(end)}%`;
  el('handle-start').setAttribute('aria-valuetext', formatTime(start));
  el('handle-end').setAttribute('aria-valuetext', formatTime(end));
  el('times').textContent = `${formatTime(start)} – ${formatTime(end)}  ·  ${formatTime(end - start)} of ${formatTime(state.duration)}`;
  // A GIF can be made of the whole video; a save needs something cut.
  el('save').disabled = state.busy || !state.ready || (!isChanged() && state.mode !== 'gif');
  if (state.mode !== 'gif') {
    el('save').textContent = cropped() ? 'Save changes' : 'Save trimmed';
    el('save').title = cropped() ? 'Save the cropped picture, from handle to handle (Enter)' : 'Save only the part between the handles (Enter)';
  }
  cropButton.disabled = state.busy || !state.ready;
  paintCrop();
  el('keep').disabled = state.busy;
  el('discard').disabled = state.busy;
  playButton.disabled = state.busy || !state.ready;
}

function setPlayhead(ms, { show = true } = {}) {
  state.playhead = Math.max(0, Math.min(state.duration, ms));
  el('playhead').style.left = `${pct(state.playhead)}%`;
  if (!show || !state.ready) return;
  if (state.gif) showGif(state.playhead);
  else video.currentTime = state.playhead / 1000;
}

/* ------------------------------------------------------------ cropping */

const cropped = () => state.cropping && isCropped(state.crop, state.size.width, state.size.height);
const isChanged = () => cropped() || isTrimmed(state.range, state.duration);

// What an export reads from each frame: the crop, or the picture as it is.
function sourceRect() {
  return cropped() ? state.crop : { x: 0, y: 0, w: state.size.width, h: state.size.height };
}

// Where the picture sits in the stage, and how much it is scaled down. Asked of
// the layout each time, since the window can be resized.
function pictureBox() {
  const box = (state.gif ? gifCanvas : video).getBoundingClientRect();
  const layer = cropLayer.getBoundingClientRect();
  const scale = Math.min(box.width / state.size.width, box.height / state.size.height) || 1;
  return {
    scale,
    x: box.left - layer.left + (box.width - state.size.width * scale) / 2,
    y: box.top - layer.top + (box.height - state.size.height * scale) / 2,
  };
}

function paintCrop() {
  cropLayer.hidden = !state.cropping;
  cropButton.classList.toggle('on', state.cropping);
  cropButton.setAttribute('aria-pressed', String(state.cropping));
  cropButton.title = state.cropping ? 'Turn the crop off and keep the whole picture (C)' : 'Crop the picture (C)';
  if (!state.cropping) return;
  const at = pictureBox();
  const { x, y, w, h } = state.crop;
  Object.assign(cropBox.style, {
    left: `${at.x + x * at.scale}px`,
    top: `${at.y + y * at.scale}px`,
    width: `${w * at.scale}px`,
    height: `${h * at.scale}px`,
  });
  cropBox.classList.toggle('full', !cropped());
  el('crop-size').textContent = `${w} x ${h}`;
}

function toggleCrop() {
  if (state.busy || !state.ready) return;
  state.cropping = !state.cropping;
  paint();
}

// Drag a handle to resize, the box to move it, or anywhere else to draw a new
// one. The box covers everything to begin with, so dragging in it draws too.
cropLayer.addEventListener('pointerdown', (event) => {
  if (state.busy || event.button !== 0) return;
  event.preventDefault();
  cropBox.focus({ preventScroll: true });
  cropLayer.setPointerCapture(event.pointerId);
  const { width, height } = state.size;
  const pointAt = (ev) => {
    const layer = cropLayer.getBoundingClientRect();
    const at = pictureBox();
    return { x: (ev.clientX - layer.left - at.x) / at.scale, y: (ev.clientY - layer.top - at.y) / at.scale };
  };
  const edge = event.target.dataset.edge;
  const moving = !edge && cropped() && cropBox.contains(event.target);
  const from = pointAt(event);
  const original = state.crop;
  let drawing = false;
  const move = (ev) => {
    const to = pointAt(ev);
    if (edge) state.crop = resizeCrop(original, edge, to.x, to.y, width, height);
    else if (moving) state.crop = moveCrop(original, to.x - from.x, to.y - from.y, width, height);
    else {
      // A plain click leaves the box alone.
      drawing ||= Math.hypot(ev.clientX - event.clientX, ev.clientY - event.clientY) > 4;
      if (!drawing) return;
      state.crop = drawCrop(from, to, width, height);
    }
    paint();
  };
  const up = () => {
    cropLayer.removeEventListener('pointermove', move);
    cropLayer.removeEventListener('pointerup', up);
    cropLayer.removeEventListener('pointercancel', up);
  };
  cropLayer.addEventListener('pointermove', move);
  cropLayer.addEventListener('pointerup', up);
  cropLayer.addEventListener('pointercancel', up);
});

// Arrow keys move the box two pixels, or twenty with Shift. With Ctrl they
// resize it from its right and bottom sides.
cropBox.addEventListener('keydown', (event) => {
  const step = event.shiftKey ? 20 : 2;
  const by = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
  if (!by || state.busy) return;
  event.preventDefault();
  event.stopPropagation();
  const { width, height } = state.size;
  const { x, y, w, h } = state.crop;
  state.crop = event.ctrlKey
    ? resizeCrop(state.crop, by[0] ? 'e' : 's', x + w + by[0], y + h + by[1], width, height)
    : moveCrop(state.crop, by[0], by[1], width, height);
  paint();
});

new ResizeObserver(() => state.ready && paintCrop()).observe(el('stage'));

/* ------------------------------------------------------------- playing */

function paintPlay() {
  playButton.innerHTML = icon(state.playing ? 'pause' : 'play', 15);
  playButton.title = state.playing ? 'Pause (Space)' : 'Play the kept part (Space)';
}

function play() {
  if (state.busy || state.playing || !state.ready) return;
  let from = state.playhead;
  if (from < state.range.start || from >= state.range.end - 30) from = state.range.start;
  state.playing = true;
  paintPlay();
  const end = state.range.end;
  if (state.gif) {
    const startedAt = performance.now();
    const step = () => {
      if (!state.playing) return;
      const t = from + (performance.now() - startedAt);
      if (t >= end) {
        setPlayhead(end);
        pause();
        return;
      }
      setPlayhead(t);
      state.frameRequest = requestAnimationFrame(step);
    };
    step();
    return;
  }
  video.currentTime = from / 1000;
  video.play().catch(() => pause());
  const step = () => {
    if (!state.playing) return;
    const t = video.currentTime * 1000;
    if (t >= end || video.ended) {
      pause();
      setPlayhead(Math.min(t, end), { show: false });
      return;
    }
    setPlayhead(t, { show: false });
    state.frameRequest = requestAnimationFrame(step);
  };
  state.frameRequest = requestAnimationFrame(step);
}

function pause() {
  if (!state.playing) return;
  state.playing = false;
  cancelAnimationFrame(state.frameRequest);
  if (!state.gif) video.pause();
  paintPlay();
}

/* ------------------------------------------------------------ dragging */

function timeAt(clientX) {
  const box = timeline.getBoundingClientRect();
  const f = Math.max(0, Math.min(1, (clientX - box.left) / box.width));
  return f * state.duration;
}

timeline.addEventListener('pointerdown', (event) => {
  if (state.busy || !state.ready) return;
  event.preventDefault();
  const id = event.target.id;
  const target = id === 'handle-start' ? 'start' : id === 'handle-end' ? 'end' : 'playhead';
  pause();
  timeline.setPointerCapture(event.pointerId);
  const move = (ev) => {
    const t = timeAt(ev.clientX);
    if (target === 'playhead') {
      setPlayhead(t);
      return;
    }
    state.range = moveHandle(state.range, target, t, state.duration);
    paint();
    setPlayhead(state.range[target]);
  };
  const up = () => {
    timeline.removeEventListener('pointermove', move);
    timeline.removeEventListener('pointerup', up);
    timeline.removeEventListener('pointercancel', up);
  };
  timeline.addEventListener('pointermove', move);
  timeline.addEventListener('pointerup', up);
  timeline.addEventListener('pointercancel', up);
  move(event);
});

// A focused handle moves with the arrow keys: a tenth of a second, or a
// second with Shift.
for (const which of ['start', 'end']) {
  el(`handle-${which}`).addEventListener('keydown', (event) => {
    const step = event.shiftKey ? 1000 : 100;
    const delta = { ArrowLeft: -step, ArrowRight: step }[event.key];
    if (!delta || state.busy) return;
    event.preventDefault();
    event.stopPropagation();
    state.range = moveHandle(state.range, which, state.range[which] + delta, state.duration);
    paint();
    setPlayhead(state.range[which]);
  });
}

/* -------------------------------------------------------------- saving */

function thumbnailOf(canvas) {
  const width = Math.min(360, canvas.width);
  const small = document.createElement('canvas');
  small.width = width;
  small.height = Math.max(1, Math.round((canvas.height * width) / canvas.width));
  small.getContext('2d').drawImage(canvas, 0, 0, small.width, small.height);
  return small.toDataURL('image/jpeg', 0.8);
}

function setBusy(on) {
  state.busy = on;
  document.body.classList.toggle('busy', on);
  paint();
}

async function exportGif() {
  const g = state.gif;
  const { start, end } = state.range;
  const { frames, length } = framesInRange(g.frames, start, end);
  const canvas = document.createElement('canvas');
  const from = sourceRect();
  canvas.width = from.w;
  canvas.height = from.h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!(await api.gifBegin({ width: from.w, height: from.h }))) throw new Error('The GIF encoder could not start.');
  let thumbnail = null;
  for (const [n, frame] of frames.entries()) {
    const { image } = await g.decoder.decode({ frameIndex: frame.index });
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, from.w, from.h);
    ctx.drawImage(image, from.x, from.y, from.w, from.h, 0, 0, from.w, from.h);
    image.close();
    if (!n) thumbnail = thumbnailOf(canvas);
    const { data } = ctx.getImageData(0, 0, from.w, from.h);
    if (!(await api.gifFrame(new Uint8Array(data.buffer), frame.t))) throw new Error('The GIF encoder stopped.');
    say(`Saving… ${Math.round(((n + 1) / frames.length) * 100)}%`);
  }
  return api.gifEnd({ t: length, thumbnail });
}

async function exportVideo() {
  const { start, end } = state.range;
  const from = sourceRect();
  const { w: width, h: height } = from;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });
  const draw = () => ctx.drawImage(video, from.x, from.y, width, height, 0, 0, width, height);
  const mimeType = MP4_TYPES.find((type) => MediaRecorder.isTypeSupported(type)) ?? '';
  const fps = state.fps;
  const bits = Math.min(40_000_000, Math.max(2_500_000, Math.round(width * height * fps * 0.18)));
  const recorder = new MediaRecorder(canvas.captureStream(fps), { mimeType, videoBitsPerSecond: bits });
  const chunks = [];
  recorder.ondataavailable = (event) => {
    if (event.data?.size) chunks.push(event.data);
  };
  const stopped = new Promise((resolve) => (recorder.onstop = resolve));

  // A file the browser cannot seek in lands short of the start: then it plays
  // from wherever it landed and recording only begins at the start.
  await seek(start);
  let began = false;
  let thumbnail = null;
  let lastT = -1;
  let stalledSince = performance.now();
  await video.play();
  await new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      const t = video.currentTime * 1000;
      if (t !== lastT) {
        lastT = t;
        stalledSince = performance.now();
      } else if (performance.now() - stalledSince > 5000) {
        clearInterval(timer);
        reject(new Error('Playback stopped part way, so the recording could not be saved.'));
        return;
      }
      if (!began && t >= start - 40) {
        draw();
        thumbnail = thumbnailOf(canvas);
        recorder.start(1000);
        began = true;
      }
      if (began) {
        draw();
        say(`Saving… ${Math.min(100, Math.round(((t - start) / (end - start)) * 100))}%`);
      }
      if (t >= end || video.ended) {
        clearInterval(timer);
        resolve();
      }
    }, 1000 / fps);
  });
  video.pause();
  if (!began) throw new Error('The recording could not be played back.');
  recorder.stop();
  await stopped;
  const type = recorder.mimeType || mimeType;
  const bytes = new Uint8Array(await new Blob(chunks, { type }).arrayBuffer());
  return api.saveVideo({ bytes, ext: /mp4/.test(type) ? 'mp4' : 'webm', duration: Math.round(end - start), thumbnail, width, height });
}

// Plays the kept part through once, in real time, and hands a frame to the GIF
// encoder at the GIF frame rate. A frame that comes while the encoder is still
// busy with the last one is skipped; each frame carries its own time, so the
// GIF still plays at the right speed.
async function videoToGif() {
  const from = sourceRect();
  const { start, end } = state.range;
  const { width, height } = gifSizeOf(from.w, from.h, state.gifMaxWidth);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  if (!(await api.gifBegin({ width, height }))) throw new Error('The GIF encoder could not start.');

  await seek(start);
  let began = false;
  let thumbnail = null;
  let sending = null;
  let failed = false;
  let lastT = -1;
  let stalledSince = performance.now();
  await video.play();
  await new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      const t = video.currentTime * 1000;
      if (failed) {
        clearInterval(timer);
        reject(new Error('The GIF encoder stopped.'));
        return;
      }
      if (t !== lastT) {
        lastT = t;
        stalledSince = performance.now();
      } else if (performance.now() - stalledSince > 5000) {
        clearInterval(timer);
        reject(new Error('Playback stopped part way, so the GIF could not be finished.'));
        return;
      }
      if (t >= start - 40 && t <= end && !sending) {
        ctx.drawImage(video, from.x, from.y, from.w, from.h, 0, 0, width, height);
        if (!began) thumbnail = thumbnailOf(canvas);
        began = true;
        const { data } = ctx.getImageData(0, 0, width, height);
        sending = api.gifFrame(new Uint8Array(data.buffer), Math.max(0, t - start)).then((ok) => {
          if (!ok) failed = true;
          sending = null;
        });
        say(`Making the GIF… ${Math.min(100, Math.round(((t - start) / (end - start)) * 100))}%`);
      }
      if (t >= end || video.ended) {
        clearInterval(timer);
        resolve();
      }
    }, 1000 / state.fps);
  });
  video.pause();
  await sending;
  if (!began) throw new Error('The video could not be played back.');
  say('Finishing the GIF…');
  return api.gifEnd({ t: Math.round(end - start), thumbnail });
}

async function makeGif() {
  if (state.busy || !state.ready) return;
  pause();
  setBusy(true);
  say('Making the GIF… this plays the part kept through once.');
  try {
    const result = await videoToGif();
    if (!result?.ok) throw new Error(result?.error || 'The GIF could not be saved.');
    say('Saved');
  } catch (err) {
    console.error('[gif] failed', err?.message ?? err);
    say(err?.message ?? String(err), 'error');
    video.pause();
    setBusy(false);
  }
}

// The same window, worded for making a GIF: nothing to discard, and the main
// button makes the GIF whether or not anything was cut.
function enterGifMode() {
  document.title = 'Make a GIF';
  el('win-close').title = 'Close without making a GIF';
  el('discard').hidden = true;
  el('keep').textContent = 'Cancel';
  el('keep').title = 'Close without making a GIF (Esc)';
  el('save').textContent = 'Make GIF';
  el('save').title = 'Make a GIF of the part between the handles (Enter)';
  el('save').onclick = makeGif;
}

async function saveChanges() {
  if (state.mode === 'gif') return makeGif();
  if (state.busy || !state.ready || !isChanged()) return;
  pause();
  setBusy(true);
  say(state.format === 'gif' ? 'Saving…' : 'Saving… this plays the kept part through once.');
  try {
    const result = state.format === 'gif' ? await exportGif() : await exportVideo();
    if (!result?.ok) throw new Error(result?.error || 'The new version could not be saved.');
    say('Saved');
  } catch (err) {
    console.error('[trim] failed', err?.message ?? err);
    say(err?.message ?? String(err), 'error');
    if (!state.gif) video.pause();
    setBusy(false);
  }
}

const keep = () => api.decide('keep');

// Throwing a recording away takes a second click.
let armed = null;
function discard() {
  const button = el('discard');
  if (!armed) {
    button.textContent = 'Click again to discard';
    button.classList.add('armed');
    armed = setTimeout(() => {
      armed = null;
      button.textContent = 'Discard';
      button.classList.remove('armed');
    }, 3000);
    return;
  }
  clearTimeout(armed);
  api.decide('discard');
}

/* -------------------------------------------------------------- wiring */

el('win-close').innerHTML = icon('close', 14);
el('win-close').onclick = keep;
el('keep').onclick = keep;
el('discard').onclick = discard;
el('save').onclick = saveChanges;
playButton.onclick = () => (state.playing ? pause() : play());
cropButton.innerHTML = `${icon('crop', 15)}Crop`;
cropButton.onclick = toggleCrop;
paintPlay();
paint();

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    if (!state.busy) keep();
    return;
  }
  if (state.busy || !state.ready) return;
  const key = event.key.toLowerCase();
  if (key === ' ') {
    event.preventDefault();
    if (state.playing) pause();
    else play();
  } else if (key === 'c' && !event.ctrlKey) {
    toggleCrop();
  } else if (key === 'i' || key === 'o') {
    state.range = moveHandle(state.range, key === 'i' ? 'start' : 'end', state.playhead, state.duration);
    paint();
  } else if (key === 'enter' && !event.target.closest?.('button')) {
    event.preventDefault();
    if (state.mode === 'gif' || isChanged()) saveChanges();
    else keep();
  } else if ((key === 'arrowleft' || key === 'arrowright') && !event.target.classList?.contains('handle')) {
    event.preventDefault();
    pause();
    const step = (event.shiftKey ? 1000 : 100) * (key === 'arrowleft' ? -1 : 1);
    setPlayhead(state.playhead + step);
  }
});

followSystemAccent();
load();

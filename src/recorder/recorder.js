import { icon } from '../shared/icons.js';
import { applyAccent } from '../shared/accent.js';
import { createExtras } from './extras.js';

// Records one rectangle of one monitor. The monitor comes in as a live capture
// stream; each new frame has the rectangle cut out of it onto a canvas, and the
// canvas is what is recorded:
//
//   mp4  Chromium's own MediaRecorder, H.264 where it has it and VP9 WebM
//        where it does not. No ffmpeg, nothing to install.
//   gif  the canvas is sampled a set number of times a second and the frames
//        sent to the main process, where a worker thread encodes them.
//
// This window is the small control bar the user sees. It is kept out of every
// capture, its own recording included, so it can sit anywhere.

const rec = window.snapture.recorder;
const bar = document.getElementById('bar');
const timeLabel = document.getElementById('time');
const formatLabel = document.getElementById('format');
const pauseButton = document.getElementById('pause');

document.getElementById('stop').innerHTML = icon('stop', 14);
document.getElementById('discard').innerHTML = icon('close', 14);
document.getElementById('trim').innerHTML = icon('scissors', 14);
pauseButton.innerHTML = icon('pause', 14);

const MP4_TYPES = [
  'video/mp4;codecs=avc1.640028',
  'video/mp4;codecs=avc1.42E01F',
  'video/mp4;codecs=avc1',
  'video/mp4',
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
];

const session = {
  stream: null,
  video: null,
  canvas: null,
  ctx: null,
  recorder: null,
  chunks: [],
  format: 'mp4',
  started: 0,
  pausedAt: 0,
  pausedFor: 0,
  sampler: 0,
  ticker: 0,
  painter: 0,
  extras: null,
  // Whether stopping opens the trimmer: the setting, or the scissors button.
  trim: false,
  thumbnail: null,
  stopping: false,
};

const elapsed = () =>
  (session.pausedAt || performance.now()) - session.started - session.pausedFor;

function paintTime() {
  const s = Math.floor(elapsed() / 1000);
  timeLabel.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

rec.onStart(async (cfg) => {
  if (cfg.accent) applyAccent(cfg.accent);
  session.format = cfg.format;
  session.trim = cfg.trim === true;
  document.getElementById('trim').title = session.trim ? 'Stop, then trim or crop (this opens on Stop too)' : 'Stop, then trim or crop';
  formatLabel.textContent = cfg.format === 'gif' ? 'GIF' : 'MP4';
  bar.classList.add('starting');
  try {
    await begin(cfg);
  } catch (err) {
    console.error('[recorder] could not start', err?.message ?? err);
    teardown();
    rec.failed(String(err?.message ?? err));
  }
});

rec.onStop(() => stop());
rec.onInput((event) => session.extras?.onInput(event));

async function begin(cfg) {
  const fps = cfg.format === 'gif' ? cfg.gifFps : cfg.fps;
  session.stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      mandatory: {
        chromeMediaSource: 'desktop',
        chromeMediaSourceId: cfg.sourceId,
        maxWidth: 8192,
        maxHeight: 8192,
        maxFrameRate: Math.max(fps, 30),
      },
    },
  });
  // Kept out of the document: a detached video still reports its frames, and
  // there is nothing here that would want to show it.
  const video = document.createElement('video');
  video.muted = true;
  video.srcObject = session.stream;
  await video.play();
  if (!video.videoWidth) await new Promise((resolve) => (video.onloadedmetadata = resolve));
  session.video = video;

  // Where the rectangle is in the stream's own pixels. The stream is the
  // monitor at its native resolution, whatever Windows' scaling is.
  const { display, rect } = cfg;
  const sx = video.videoWidth / display.width;
  const sy = video.videoHeight / display.height;
  const crop = {
    x: Math.round((rect.x - display.x) * sx),
    y: Math.round((rect.y - display.y) * sy),
    w: Math.round(rect.width * sx),
    h: Math.round(rect.height * sy),
  };

  // H.264 wants even dimensions; a GIF is kept to a sensible width.
  let outW = crop.w;
  let outH = crop.h;
  if (cfg.format === 'gif' && outW > cfg.gifMaxWidth) {
    outH = Math.round((outH * cfg.gifMaxWidth) / outW);
    outW = cfg.gifMaxWidth;
  }
  outW = Math.max(2, outW - (outW % 2));
  outH = Math.max(2, outH - (outH % 2));

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: cfg.format === 'gif' });
  ctx.imageSmoothingQuality = 'high';
  session.canvas = canvas;
  session.ctx = ctx;

  // Clicks, keys and the webcam go on top of the screen in every frame.
  const extras = createExtras(cfg.extras ?? {}, { width: outW, height: outH, accent: cfg.accent });
  session.extras = extras;
  const camera = await extras.startWebcam();
  if (camera !== true) rec.warn(`The webcam could not be opened: ${camera}`);

  const draw = () => {
    ctx.drawImage(video, crop.x, crop.y, crop.w, crop.h, 0, 0, outW, outH);
    extras.draw(ctx);
  };
  draw();
  session.thumbnail = thumbnailOf(canvas);

  if (cfg.format === 'gif') {
    rec.ready({ width: outW, height: outH });
    session.started = performance.now();
    const sample = () => {
      if (session.pausedAt || session.stopping) return;
      draw();
      const { data } = ctx.getImageData(0, 0, outW, outH);
      rec.frame(new Uint8Array(data.buffer), Math.round(elapsed()));
    };
    sample();
    session.sampler = setInterval(sample, 1000 / fps);
  } else {
    const mimeType = MP4_TYPES.find((type) => MediaRecorder.isTypeSupported(type)) ?? '';
    const stream = canvas.captureStream(fps);
    // Enough for crisp text at a sane size; screen content compresses well.
    const bits = Math.min(40_000_000, Math.max(2_500_000, Math.round(outW * outH * fps * 0.18)));
    const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: bits });
    recorder.ondataavailable = (event) => {
      if (event.data?.size) session.chunks.push(event.data);
    };
    recorder.onstop = () => finishVideo(recorder.mimeType || mimeType);
    session.recorder = recorder;
    recorder.start(1000);
    rec.ready({ width: outW, height: outH, mimeType });
    session.started = performance.now();
    if (extras.live()) {
      // A webcam, a click ring or a key fading out changes the picture while
      // the screen under it stands still, so frames are drawn on a clock.
      session.painter = setInterval(() => {
        if (!session.pausedAt && !session.stopping) draw();
      }, 1000 / fps);
    } else {
      // A frame is drawn whenever the monitor gives us one; a still screen
      // costs nothing at all.
      const onFrame = () => {
        if (session.stopping) return;
        if (!session.pausedAt) draw();
        video.requestVideoFrameCallback(onFrame);
      };
      video.requestVideoFrameCallback(onFrame);
    }
  }

  bar.classList.remove('starting');
  session.ticker = setInterval(paintTime, 250);
  paintTime();
}

function thumbnailOf(canvas) {
  const width = Math.min(360, canvas.width);
  const small = document.createElement('canvas');
  small.width = width;
  small.height = Math.max(1, Math.round((canvas.height * width) / canvas.width));
  small.getContext('2d').drawImage(canvas, 0, 0, small.width, small.height);
  return small.toDataURL('image/jpeg', 0.8);
}

function togglePause() {
  if (!session.started || session.stopping) return;
  if (session.pausedAt) {
    session.pausedFor += performance.now() - session.pausedAt;
    session.pausedAt = 0;
    session.recorder?.resume();
    pauseButton.innerHTML = icon('pause', 14);
    pauseButton.title = 'Pause';
  } else {
    session.pausedAt = performance.now();
    session.recorder?.pause();
    pauseButton.innerHTML = icon('play', 14);
    pauseButton.title = 'Resume';
  }
  bar.classList.toggle('paused', !!session.pausedAt);
  paintTime();
}

function stop({ trim = session.trim } = {}) {
  if (session.stopping) return;
  session.trimOnFinish = trim;
  if (!session.started) {
    // Asked to stop before anything was recorded: there is nothing to keep.
    teardown();
    rec.cancel();
    return;
  }
  session.stopping = true;
  if (session.pausedAt) {
    session.pausedFor += performance.now() - session.pausedAt;
    session.pausedAt = 0;
  }
  const duration = Math.round(elapsed());
  session.duration = duration;
  clearInterval(session.sampler);
  clearInterval(session.ticker);
  clearInterval(session.painter);
  if (session.recorder) {
    session.recorder.stop();
  } else {
    teardown();
    rec.finish({ duration, thumbnail: session.thumbnail, trim: session.trimOnFinish });
  }
}

async function finishVideo(mimeType) {
  const blob = new Blob(session.chunks, { type: mimeType });
  session.chunks = [];
  const bytes = new Uint8Array(await blob.arrayBuffer());
  teardown();
  rec.finish({
    bytes,
    ext: /mp4/.test(mimeType) ? 'mp4' : 'webm',
    duration: session.duration,
    thumbnail: session.thumbnail,
    trim: session.trimOnFinish,
  });
}

function teardown() {
  clearInterval(session.sampler);
  clearInterval(session.ticker);
  clearInterval(session.painter);
  session.extras?.stop();
  for (const track of session.stream?.getTracks() ?? []) track.stop();
  if (session.video) session.video.srcObject = null;
}

pauseButton.onclick = togglePause;
document.getElementById('stop').onclick = () => stop();
document.getElementById('trim').onclick = () => stop({ trim: true });
document.getElementById('discard').onclick = () => {
  session.stopping = true;
  teardown();
  rec.cancel();
};

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') document.getElementById('discard').click();
  if (event.key === ' ') togglePause();
});

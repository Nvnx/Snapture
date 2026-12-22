// What a recording can show on top of the screen: a ring where the mouse was
// clicked, the keys pressed, and the webcam in a round bubble in a corner.
// They are drawn into each recorded frame, after the screen, so they are in
// the file but never on the user's own screen. The clicks and keys arrive from
// the main process (lib/inputwatch.cjs); the webcam is opened here.

const CLICK_MS = 550;
const KEY_MS = 1600;
const KEY_FADE_MS = 300;
const MAX_KEYS = 3;
const WEBCAM_SIZES = { small: 0.2, medium: 0.28, large: 0.36 };

// Everything is sized against a 720-line frame and scaled from there, within
// limits, so a tiny GIF still has a readable key and a 4K video no giant one.
export function unitFor(width, height) {
  return Math.min(2.2, Math.max(0.55, Math.min(width, height) / 720));
}

// Where the webcam bubble goes: a circle `size` across, `margin` in from the
// corner. The bubble is a share of the frame's shorter side.
export function webcamPlacement(width, height, corner = 'bottom-right', size = 'medium') {
  const short = Math.min(width, height);
  const diameter = Math.max(48, Math.round(short * (WEBCAM_SIZES[size] ?? WEBCAM_SIZES.medium)));
  const margin = Math.round(Math.max(8, short * 0.035));
  const d = Math.min(diameter, short - margin * 2);
  const right = corner.endsWith('right');
  const bottom = corner.startsWith('bottom');
  return {
    x: right ? width - margin - d : margin,
    y: bottom ? height - margin - d : margin,
    size: d,
  };
}

// The keys box keeps the last few presses. Pressing the same thing again
// counts it up instead of adding another; anything older than KEY_MS goes.
export function pushKey(list, label, now) {
  const live = list.filter((item) => now - item.at < KEY_MS);
  const last = live[live.length - 1];
  if (last && last.label === label) {
    return [...live.slice(0, -1), { label, count: last.count + 1, at: now }];
  }
  return [...live, { label, count: 1, at: now }].slice(-MAX_KEYS);
}

export function keyText(item) {
  return item.count > 1 ? `${item.label}  ×${item.count}` : item.label;
}

// The part of a camera picture that fills a circle: the middle square.
export function coverSquare(width, height) {
  const side = Math.min(width, height);
  return { sx: (width - side) / 2, sy: (height - side) / 2, side };
}

export function createExtras(cfg = {}, { width, height, accent = '#4cc2ff' }) {
  const unit = unitFor(width, height);
  const clicks = [];
  let keys = [];
  let camera = null; // { stream, video }

  function onInput(event) {
    const now = performance.now();
    if (event.type === 'click' && cfg.clicks) {
      clicks.push({ x: event.x * width, y: event.y * height, button: event.button, at: now });
      if (clicks.length > 12) clicks.shift();
    } else if (event.type === 'key' && cfg.keys !== 'off') {
      keys = pushKey(keys, event.label, now);
    }
  }

  // Opens the default camera. Resolves false, and the recording goes on
  // without it, when there is none or Windows' privacy settings refuse it.
  async function startWebcam() {
    if (!cfg.webcam) return true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } },
      });
      const video = document.createElement('video');
      video.muted = true;
      video.srcObject = stream;
      await video.play();
      camera = { stream, video };
      return true;
    } catch (err) {
      console.warn('[recorder] webcam unavailable', err?.message ?? err);
      return String(err?.message ?? err);
    }
  }

  function drawClicks(ctx, now) {
    for (let i = clicks.length - 1; i >= 0; i -= 1) {
      const click = clicks[i];
      const age = (now - click.at) / CLICK_MS;
      if (age >= 1) {
        clicks.splice(i, 1);
        continue;
      }
      const colour = click.button === 'R' ? '#ff9f0a' : accent;
      const radius = (10 + 26 * age) * unit;
      ctx.save();
      ctx.globalAlpha = 1 - age;
      ctx.lineWidth = 3.5 * unit;
      ctx.strokeStyle = colour;
      ctx.beginPath();
      ctx.arc(click.x, click.y, radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 0.35 * (1 - age);
      ctx.fillStyle = colour;
      ctx.beginPath();
      ctx.arc(click.x, click.y, 9 * unit, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawKeys(ctx, now) {
    keys = keys.filter((item) => now - item.at < KEY_MS);
    if (!keys.length) return;
    const size = Math.round(20 * unit);
    const padX = 14 * unit;
    const padY = 9 * unit;
    const gap = 8 * unit;
    ctx.save();
    ctx.font = `600 ${size}px "Segoe UI", system-ui, sans-serif`;
    ctx.textBaseline = 'middle';
    const boxes = keys.map((item) => ({ item, w: ctx.measureText(keyText(item)).width + padX * 2 }));
    const total = boxes.reduce((sum, box) => sum + box.w, 0) + gap * (boxes.length - 1);
    const h = size + padY * 2;
    let x = (width - total) / 2;
    const y = height - h - Math.max(10, height * 0.05);
    for (const { item, w } of boxes) {
      const left = KEY_MS - (now - item.at);
      ctx.globalAlpha = Math.min(1, left / KEY_FADE_MS);
      ctx.fillStyle = 'rgba(16, 18, 22, 0.86)';
      roundRect(ctx, x, y, w, h, 8 * unit);
      ctx.fill();
      ctx.lineWidth = Math.max(1, unit);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.fillText(keyText(item), x + padX, y + h / 2);
      x += w + gap;
    }
    ctx.restore();
  }

  function drawWebcam(ctx) {
    const video = camera?.video;
    if (!video || !video.videoWidth) return;
    const spot = webcamPlacement(width, height, cfg.webcamCorner, cfg.webcamSize);
    const { sx, sy, side } = coverSquare(video.videoWidth, video.videoHeight);
    const r = spot.size / 2;
    ctx.save();
    ctx.beginPath();
    ctx.arc(spot.x + r, spot.y + r, r, 0, Math.PI * 2);
    ctx.closePath();
    ctx.save();
    ctx.clip();
    // Mirrored, the way people expect to see themselves.
    ctx.translate(spot.x + spot.size, spot.y);
    ctx.scale(-1, 1);
    ctx.drawImage(video, sx, sy, side, side, 0, 0, spot.size, spot.size);
    ctx.restore();
    ctx.lineWidth = Math.max(2, 3 * unit);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.stroke();
    ctx.restore();
  }

  function draw(ctx, now = performance.now()) {
    if (cfg.webcam) drawWebcam(ctx);
    if (cfg.clicks) drawClicks(ctx, now);
    if (cfg.keys !== 'off') drawKeys(ctx, now);
  }

  // Whether frames have to be drawn on a timer: a ring or a key fading out, or
  // a webcam, changes the picture even when the screen under it is still.
  const live = () => !!(cfg.webcam || cfg.clicks || (cfg.keys && cfg.keys !== 'off'));

  function stop() {
    for (const track of camera?.stream?.getTracks() ?? []) track.stop();
    if (camera?.video) camera.video.srcObject = null;
    camera = null;
  }

  return { onInput, startWebcam, draw, live, stop };
}

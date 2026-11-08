import { bitmapFromTransfer } from '../shared/bitmap.js';
import { applyAccent } from '../shared/accent.js';

// A floating capture. Everything a window frame would normally do - moving,
// sizing - is done here by hand, so the picture can be the whole window.
//
//   drag            move it
//   scroll          zoom around the cursor
//   Ctrl+scroll     fade it
//   double-click    let it go (so does Esc)
//   right-click     everything else

const canvas = document.getElementById('picture');
const badge = document.getElementById('badge');
const pin = window.snapture.pin;

let badgeTimer = 0;
function say(text) {
  badge.textContent = text;
  badge.hidden = false;
  clearTimeout(badgeTimer);
  badgeTimer = setTimeout(() => (badge.hidden = true), 900);
}

init();

async function init() {
  const payload = await pin.payload();
  if (!payload) return window.close();
  if (payload.accent) applyAccent(payload.accent);
  const bitmap = await bitmapFromTransfer(payload);
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
}

// Moving by hand rather than with -webkit-app-region: a drag region swallows
// the wheel, the double-click and the right-click this window lives on.
let drag = null;

canvas.addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  canvas.setPointerCapture(event.pointerId);
  drag = { sx: event.screenX, sy: event.screenY, wx: window.screenX, wy: window.screenY };
  document.body.classList.add('dragging');
});

canvas.addEventListener('pointermove', (event) => {
  if (!drag) return;
  pin.moveTo({ x: drag.wx + (event.screenX - drag.sx), y: drag.wy + (event.screenY - drag.sy) });
});

const endDrag = () => {
  drag = null;
  document.body.classList.remove('dragging');
};
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);

canvas.addEventListener('dblclick', () => pin.close());

window.addEventListener(
  'wheel',
  async (event) => {
    event.preventDefault();
    const up = event.deltaY < 0;
    if (event.ctrlKey) {
      const opacity = await pin.fade(up ? 0.1 : -0.1);
      if (opacity != null) say(`${Math.round(opacity * 100)}%`);
      return;
    }
    const scale = await pin.zoom({
      factor: up ? 1.1 : 1 / 1.1,
      ax: event.clientX / window.innerWidth,
      ay: event.clientY / window.innerHeight,
    });
    if (scale != null) say(`${Math.round(scale * 100)}%`);
  },
  { passive: false },
);

window.addEventListener('contextmenu', (event) => {
  event.preventDefault();
  pin.menu();
});

window.addEventListener('keydown', async (event) => {
  const key = event.key.toLowerCase();
  if (key === 'escape') return pin.close();
  if (event.ctrlKey && key === 'c') {
    event.preventDefault();
    if (await pin.copy()) say('Copied');
    return;
  }
  if (event.ctrlKey && key === 's') {
    event.preventDefault();
    if (await pin.saveAs()) say('Saved');
    return;
  }
  if (event.ctrlKey && key === '0') {
    const scale = await pin.zoom({ reset: true });
    if (scale != null) say('100%');
    return;
  }
  if (key === 'e' && !event.ctrlKey) return pin.edit();
  const step = event.shiftKey ? 10 : 1;
  const moves = { arrowleft: [-step, 0], arrowright: [step, 0], arrowup: [0, -step], arrowdown: [0, step] };
  if (moves[key]) {
    event.preventDefault();
    pin.moveTo({ x: window.screenX + moves[key][0], y: window.screenY + moves[key][1] });
  }
});

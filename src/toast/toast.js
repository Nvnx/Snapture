import { applyAccent } from '../shared/accent.js';

const card = document.getElementById('card');
const thumb = document.getElementById('thumb');
const title = document.getElementById('title');
const body = document.getElementById('body');
const tick = document.getElementById('tick');

const CHECK =
  '<svg viewBox="0 0 24 24" fill="none" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>';
const WARN =
  '<svg viewBox="0 0 24 24" fill="none" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 8v5M12 17h.01"/></svg>';

const VISIBLE_MS = 2400;
let hideTimer = 0;
let audio = null;

// A short synthesised blip. Generating it avoids shipping an audio asset, and
// it plays instantly with no file to decode.
function playChime() {
  try {
    audio ??= new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();

    const now = audio.currentTime;
    const gain = audio.createGain();
    gain.connect(audio.destination);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.16, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);

    // Two quick rising partials read as a friendly "done" rather than a beep.
    for (const [freq, delay, level] of [
      [880, 0, 1],
      [1320, 0.055, 0.55],
    ]) {
      const osc = audio.createOscillator();
      const oscGain = audio.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + delay);
      oscGain.gain.setValueAtTime(level, now + delay);
      osc.connect(oscGain).connect(gain);
      osc.start(now + delay);
      osc.stop(now + delay + 0.24);
    }
  } catch {
    /* no audio device, or output blocked - the card is still shown */
  }
}

function render(data) {
  applyAccent(data.accent);
  title.textContent = data.title ?? '';
  body.textContent = data.body ?? '';
  card.classList.toggle('warn', data.tone === 'warn');
  tick.innerHTML = data.tone === 'warn' ? WARN : CHECK;

  if (data.thumbnail) {
    thumb.src = data.thumbnail;
    thumb.hidden = false;
  } else {
    thumb.removeAttribute('src');
    thumb.hidden = true;
  }

  card.hidden = !data.visible;
  if (data.visible) {
    // Restart the entry animation even if a card is already on screen. This
    // must not go through requestAnimationFrame: the window is still hidden at
    // this point and would never run the callback, leaving the card at zero
    // opacity. Forcing a reflow between the two class changes restarts the
    // transition just as reliably.
    card.classList.remove('in');
    void card.offsetWidth;
    card.classList.add('in');
  }

  if (!data.silent) playChime();

  clearTimeout(hideTimer);
  hideTimer = setTimeout(dismiss, data.visible ? VISIBLE_MS : 120);
}

function dismiss() {
  card.classList.remove('in');
  setTimeout(() => window.nano.toast.done(), 180);
}

card.addEventListener('click', () => {
  clearTimeout(hideTimer);
  card.classList.remove('in');
  window.nano.toast.activate();
});

window.nano.toast.onShow(render);

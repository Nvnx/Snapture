const { app, clipboard, screen } = require('electron');
const ocr = require('./ocr.cjs');
const capture = require('./capture.cjs');
const winapi = require('./winapi.cjs');
const settings = require('./settings.cjs');
const tasks = require('./tasks.cjs');
const windows = require('./windows.cjs');
const theme = require('./theme.cjs');
const sources = require('./sources.cjs');
const toast = require('./toast.cjs');
const grabber = require('./grabber.cjs');
const indexer = require('./indexer.cjs');
const pin = require('./pin.cjs');
const redact = require('./redact.cjs');
const recorder = require('./recorder.cjs');
const scroll = require('./scroll.cjs');
const uploader = require('./uploader.cjs');
const history = require('./history.cjs');
const qr = require('./qr.cjs');
const fs = require('node:fs');
const path = require('node:path');

// Editor payloads are handed over on request instead of through the URL,
// because a screenshot is far too large for one.
const payloads = new Map();
let lastRegion = null;
let busy = false;
// Windows we hid to take the shot, to be restored once it is done.
let hiddenForCapture = [];

function setPayload(win, data) {
  // The id is read now, not in the handler: by the time 'closed' fires the
  // window is destroyed, and reaching back through it for webContents throws
  // "Object has been destroyed" - which, being uncaught in the main process,
  // Electron puts on screen as an error dialog every time an editor is closed.
  const id = win.webContents.id;
  payloads.set(id, data);
  win.on('closed', () => payloads.delete(id));
}

function getPayload(webContentsId) {
  return payloads.get(webContentsId) ?? null;
}

// Hiding is synchronous and returns immediately. Nothing waits for the desktop
// to repaint here any more: the overlay watches its own capture streams and
// carries on the moment a frame without our windows in it arrives, which is
// both quicker and more reliable than the fixed 120ms sleep this replaced.
//
// Hiding alone is not enough: with Windows' animation effects on, a hidden
// window fades out over a couple of hundred milliseconds, far longer than the
// three frames every capture path allows, so the fading window ended up in the
// picture. Taking its opacity to zero first takes it off the screen on the
// next frame, and the hide that follows has nothing left to fade. Once the
// fade would have finished, the opacity goes back, so a hidden window is an
// ordinary hidden window again however it is next shown (the tray, say, in the
// middle of a recording).
const FADE_OUT_MS = 500;
const fadeTimers = new WeakMap();

function vanish(win) {
  // A capture straight after another must not have the last one's timer put
  // the opacity back in the middle of this one's hide.
  clearTimeout(fadeTimers.get(win));
  win.setOpacity(0);
  win.hide();
  const timer = setTimeout(() => {
    if (!win.isDestroyed()) win.setOpacity(1);
  }, FADE_OUT_MS);
  timer.unref?.();
  fadeTimers.set(win, timer);
}

function hideOwnWindows() {
  const hidden = [];
  const main = windows.refs.main;
  if (main && !main.isDestroyed() && main.isVisible()) {
    vanish(main);
    hidden.push(main);
  }
  for (const editor of windows.refs.editors) {
    if (!editor.isDestroyed() && editor.isVisible()) {
      vanish(editor);
      hidden.push(editor);
    }
  }
  return hidden;
}

// The monitors those windows were on: the only ones that have to repaint
// before the streams carry a clean frame.
function displaysOf(wins) {
  const ids = new Set();
  for (const win of wins) {
    try {
      ids.add(screen.getDisplayMatching(win.getBounds()).id);
    } catch {
      /* window went away between hiding it and asking where it was */
    }
  }
  return [...ids];
}

function restoreWindows(hidden) {
  for (const win of hidden) {
    if (win.isDestroyed()) continue;
    win.show();
    win.setOpacity(1);
  }
}

/* ------------------------------------------------------- region overlay */

// Warm the overlay window, the window list and the capture helper at startup so
// the first capture is as quick as the tenth. The capture streams are warmed
// too, by primeStreams below, but only where there is no helper to make them
// unnecessary, and only on the usual idle timer: holding them open from startup
// for good is what made an idle app cost most of a CPU core.
let userPresent = true;

function warmUp(options = {}) {
  userPresent = options.userPresent !== false;
  windows.whenRegionLost(onRegionLost);
  windows.ensureRegionWindow();
  winapi.refreshWindows().catch(() => {});
  sources.watch();
  // Enumerating capture sources is the expensive part of a cold capture on the
  // streams, and unlike an open stream the answer costs nothing to keep. Do it
  // once, up front, so the first capture only pays for opening the streams
  // themselves - and start the helper that means it need not open them at all.
  Promise.all([sources.refresh(), grabber.start()]).then(() => primeStreams());
}

// Tells the overlay where the capture helper is, whether its capture streams
// may linger between captures, and hands it the monitor list to open them from.
// Waits for the page, or the message lands before there is anything listening.
async function primeStreams() {
  const win = windows.ensureRegionWindow();
  if (!win || win.isDestroyed()) return;
  await win.whenLoaded;
  if (win.isDestroyed()) return;
  const cfg = settings.load();
  win.webContents.send('region:prime', {
    // Null when there is none, and the overlay then works from streams alone.
    helper: grabber.path(),
    displays: sources.cached(),
    // Never with the helper running. It freezes a monitor in a few tens of
    // milliseconds, cold, every time; warm streams only shave that to a few,
    // and measured on this desk they cost ~210MB that did not come back after
    // they were closed, plus Chromium capturer threads that piled up with every
    // open (282 in the main process after an hour of normal use). They are for
    // the machine where the helper cannot run.
    keepWarm: cfg.region.instantCapture !== false && !grabber.ready(),
    // Open them right away when the app was launched with its window up: the
    // user is here, and their next capture is probably seconds away. An app that
    // went straight to the tray was most likely started at login, and burning a
    // core for the first half-minute of every boot is not worth a first capture
    // nobody is going to take. Nor with the helper running: it needs no warming.
    warmNow: userPresent && !grabber.ready(),
  });
  // Only the launch itself says anything about whether the user is here.
  userPresent = false;
}

// Stage timings for the capture path, off unless SNAPTURE_TRACE is set.
const TRACE = !!process.env.SNAPTURE_TRACE;
function trace(stage, from) {
  if (TRACE) console.error(`[trace] ${stage} +${Date.now() - from}ms`);
}

// If the overlay renderer dies, abandon whatever capture was in flight and
// build it again, warm, rather than leaving the app unable to capture at all.
// Rebuilding is capped and deferred, so a renderer that crashes on every load
// cannot spin here: past the cap the overlay is left down, and captures fall
// back to opening a capturer per shot.
const REBUILD_LIMIT = 3;
const REBUILD_WINDOW = 60_000;
let rebuilds = 0;
let rebuildingSince = 0;

function onRegionLost() {
  // Whoever was waiting on a frame from it is not going to get one.
  for (const settle of [...grabs.values()]) settle(null);
  if (busy && regionOpen) endRegionCapture();

  const now = Date.now();
  if (now - rebuildingSince > REBUILD_WINDOW) {
    rebuilds = 0;
    rebuildingSince = now;
  }
  if (++rebuilds > REBUILD_LIMIT) {
    console.error('[flow] overlay renderer keeps crashing; leaving it down');
    return;
  }

  console.error(`[flow] overlay renderer gone; rebuilding (${rebuilds}/${REBUILD_LIMIT})`);
  setTimeout(() => {
    windows.ensureRegionWindow();
    primeStreams();
  }, 250);
}

// How stale a window list may be before a capture pays to enumerate again.
// Windows rarely move between two captures taken seconds apart, and each
// enumeration costs half a second of CPU.
const WINDOW_LIST_TTL = 2000;

// When the capture in flight started, so the stage after the overlay is shown
// can still be timed against it.
let regionStartedAt = 0;
// `busy` covers every kind of capture; this is true only while it is the
// overlay's own, so its dying mid-way does not unwind somebody else's capture.
let regionOpen = false;

// A picture of the screen taken here, in the main process, as close to the
// keypress as possible - for when the overlay's own comes too late.
//
// The overlay freezes the monitors itself, and normally does so within a few
// milliseconds of the key: it hears about the capture at once and its helper
// copies the screen in a few tens. But not always. A helper that has to time
// out and fall back to a cold stream, a renderer slow to wake, a monitor layout
// that changed: any of these made it freeze the screen a second or more after
// the key, and whatever the user pressed it for could be gone by then.
//
// Taking this picture on every capture costs the overlay ~45ms, measured: two
// copies of the screen at once get in each other's way. So it is a watchdog. It
// is taken only if the overlay has not started freezing within FREEZE_ACK_MS of
// the key, or is not up within OVERLAY_UP_MS - in either case something is
// slow this time, and this is the nearest picture to the keypress there is
// going to be. The overlay uses it whenever its own came later: see grabOne.
//
// Each is ~15MB on a 1440p monitor, so they are held only until the overlay has
// every monitor in hand, and never past the end of the capture.
const FREEZE_ACK_MS = 40;
const OVERLAY_UP_MS = 250;
let keypress = null; // { at, hidden, leadId, timers, frames: Map displayId -> Promise<shot | null> | null }

function watchKeypress(hidden, cursor) {
  if (!grabber.ready()) return null;
  const watch = {
    at: Date.now(),
    hidden: hidden.length > 0,
    leadId: capture.displayAt(cursor).id,
    frames: null,
    heard: false,
    timers: [],
  };
  watch.timers.push(
    setTimeout(() => !watch.heard && takeKeypressFrames(watch), FREEZE_ACK_MS),
    setTimeout(() => takeKeypressFrames(watch), OVERLAY_UP_MS),
  );
  return watch;
}

function takeKeypressFrames(watch) {
  if (watch.frames || keypress !== watch) return;
  // The monitor under the cursor first: the helper answers one request at a
  // time, and that is the one the overlay waits on.
  const displays = screen
    .getAllDisplays()
    .sort((a, b) => (b.id === watch.leadId) - (a.id === watch.leadId));
  // Our own windows were just hidden: give the compositor its three frames to
  // take them off the screen, or they would be in the picture.
  const left = watch.hidden ? HIDE_SETTLE - (Date.now() - watch.at) : 0;
  const settled = left > 0 ? delay(left) : Promise.resolve();
  watch.frames = new Map();
  for (const display of displays) {
    watch.frames.set(
      String(display.id),
      settled
        .then(async () => {
          const takenAt = Date.now();
          const shot = await grabber.grab(display.bounds, 'rgba');
          return shot ? { ...shot, takenAt } : null;
        })
        .catch(() => null),
    );
  }
  trace('keypress frames taken', watch.at);
}

function stopWatching(watch) {
  if (!watch) return;
  for (const timer of watch.timers) clearTimeout(timer);
}

// The overlay has started freezing the monitors: it is on time.
function overlayFreezing() {
  if (keypress) keypress.heard = true;
}

// One monitor's keypress picture, if there is one and it was taken before the
// overlay's own (`takenAt`). The overlay asks only when its own is late.
async function keypressFrame(displayId, takenAt = Infinity) {
  const shot = await keypress?.frames?.get(String(displayId));
  if (!shot?.bitmap || shot.takenAt >= takenAt) return null;
  return { bitmap: shot.bitmap, width: shot.width, height: shot.height };
}

function releaseKeypressFrames() {
  stopWatching(keypress);
  keypress = null;
}

// A capture whose overlay was slow to freeze or slow to show is written down,
// so a delay that only happens now and then on the user's machine leaves
// something behind to look at. Kept small: it is only the last few hundred.
const SLOW_LOG_LIMIT = 64 * 1024;
const SLOW_READY_MS = 400;

function noteSlowCapture(info, readyAfter) {
  if (readyAfter < SLOW_READY_MS && !info.fromKeypress) return;
  try {
    const file = path.join(app.getPath('userData'), 'capture-timing.log');
    try {
      if (fs.statSync(file).size > SLOW_LOG_LIMIT) fs.renameSync(file, `${file}.old`);
    } catch {
      /* no log yet */
    }
    const line =
      `${new Date().toISOString()} overlay up +${readyAfter}ms, ` +
      `own freeze +${info.lag ?? '?'}ms${info.fromKeypress ? ', used keypress frame' : ''}` +
      `${keypress?.frames ? ', keypress frame taken' : ''}\n`;
    fs.appendFile(file, line, () => {});
  } catch {
    /* logging must never get in the way of a capture */
  }
}

// `intent` says what the selection is for when it is not an ordinary capture:
// 'record' or 'scroll'. The overlay then makes that its default action, the
// one Enter takes.
async function startRegionCapture({ intent = null } = {}) {
  // Record picked from a menu while already recording stops the recording.
  if (intent === 'record' && recorder.active()) return recorder.stop();
  if (busy) return null;
  busy = true;
  regionOpen = true;
  const started = (regionStartedAt = Date.now());
  hiddenForCapture = hideOwnWindows();
  // Before anything that can wait: the moment the user pressed for.
  stopWatching(keypress);
  keypress = watchKeypress(hiddenForCapture, screen.getCursorScreenPoint());

  try {
    const cfg = settings.load();
    const win = windows.ensureRegionWindow();
    await win.whenLoaded;

    // No screenshot is taken here: the overlay freezes the monitors itself,
    // from a capture stream where one is still warm from a recent capture -
    // about a millisecond - and otherwise by asking its capture helper, which
    // takes a few tens. Opening a stream cold, a few hundred, is what is left
    // for a machine where the helper will not run.
    //
    // The helper needs no capture source ids, only where the monitors are, so
    // with it running a capture never waits on an enumeration.
    let displays = sources.cached();
    if (!displays.length) displays = grabber.ready() ? sources.layout() : await sources.refresh();
    // Enumeration can come back empty - the cache is cleared whenever the
    // monitor layout changes, and getSources can fail outright. Opening the
    // overlay on nothing paints a full-screen black rectangle the user then has
    // to dismiss, so try once more and say what happened rather than show that.
    if (!displays.length) {
      displays = await sources.refresh();
      if (!displays.length) {
        console.error('[flow] no capture sources; not opening the overlay');
        tasks.notify('Could not read the screen', 'No capture source was available. Try again.', { tone: 'warn' });
        endRegionCapture();
        return null;
      }
    }

    // Serve the cached window list right away; a fresh one is pushed in once
    // the overlay is up: see regionReady.
    const known = cfg.region.detectWindows ? winapi.cachedWindows() : [];
    const cursor = screen.getCursorScreenPoint();
    win.webContents.send('region:begin', {
      displays,
      windows: known,
      // The overlay draws with the same accent as the rest of the app.
      settings: { ...cfg.region, accentColor: theme.accent() },
      cursor,
      virtualBounds: capture.virtualBounds(),
      // The one monitor the overlay must have frozen before it can go up. On a
      // cold capture the others are still opening their capturers when it does.
      priorityDisplayId: capture.displayAt(cursor).id,
      // Empty when we hid nothing, and then the overlay grabs with no wait at
      // all - the usual case for a hotkey with the app sitting in the tray.
      awaitDisplays: displaysOf(hiddenForCapture),
      intent,
      // When the key went down, which the overlay holds its own freeze against.
      // Zero when there is no keypress picture to fall back on.
      keyAt: keypress ? keypress.at : 0,
      trace: TRACE,
      sentAt: TRACE ? started : 0,
    });
    trace('region:begin sent', started);
    return { opened: 'region' };
  } catch (err) {
    console.error('[flow] region capture failed', err);
    tasks.notify('Capture failed', err.message, { tone: 'warn' });
    endRegionCapture();
    return null;
  }
}

// The renderer tells us when it has painted, so the overlay never flashes up
// empty or half-drawn.
function regionReady(info = {}) {
  if (!busy) return;
  const win = windows.showRegionWindow();
  trace('overlay on screen', regionStartedAt);
  noteSlowCapture(info, Date.now() - regionStartedAt);
  // Up in time: the second watchdog is not needed. If the first already took
  // the pictures, they stay until the overlay has every monitor in hand.
  if (keypress && !keypress.frames) stopWatching(keypress);
  // The overlay went up on the window list we already had. A fresh one is
  // asked for only now: starting the helper that reads it holds the main
  // process for some tens of milliseconds, and before this point that was time
  // the overlay spent waiting to be shown.
  if (win && settings.load().region.detectWindows) {
    winapi
      .refreshWindows(WINDOW_LIST_TTL)
      .then((rows) => {
        if (!win.isDestroyed() && regionOpen) win.webContents.send('region:windows', rows);
      })
      .catch(() => {});
  }
  // Built now, behind an overlay that is already up, so it costs the capture
  // nothing and has the whole selection to get ready in.
  toast.warmUp();
}

// `restore: false` keeps our own windows out of the way for a little longer -
// a recording or a scrolling capture of the area they were covering - and
// hands them back to be restored when that is done.
function endRegionCapture({ restore = true } = {}) {
  windows.hideRegionWindow();
  busy = false;
  regionOpen = false;
  releaseKeypressFrames();
  const hidden = hiddenForCapture;
  hiddenForCapture = [];
  if (restore) restoreWindows(hidden);
  return hidden;
}

// The overlay asks to be dismissed as soon as the selection is committed, so
// it goes away on the click instead of waiting on the encode. endRegionCapture
// is safe to run twice; finishFromRegion still calls it for the paths that
// never sent this.
function dismissRegion() {
  if (busy) endRegionCapture();
}

// The overlay hands over raw BGRA pixels rather than a PNG: see toBitmap in the
// overlay for why, and tasks.decode for how they are taken in.
//
// `mode` is which of the overlay's buttons finished the selection:
//   done  the stored after-capture pipeline (clipboard and file, by default)
//   copy  clipboard only - no file, whatever the settings say
//   edit  the pipeline, then straight into the editor
//   text  the words in the selection go to the clipboard, not the picture
//   qr    the QR code in the selection is read, and its link or text copied
//   pin  floats the selection on screen where it was; nothing is saved
//   record  records the area as a video or GIF
//   scroll  scrolls the window under it and stitches one long capture
async function finishFromRegion({ bitmap, width, height, rect, mode = 'done' }) {
  const committed = Date.now();
  if (rect) lastRegion = rect;
  const later = mode === 'record' || mode === 'scroll';
  const hidden = endRegionCapture({ restore: !later });
  if (mode === 'record') {
    const off = recorder.onChange((on) => {
      if (on) return;
      off();
      restoreWindows(hidden);
    });
    const started = await recorder.start(rect);
    if (!started) {
      off();
      restoreWindows(hidden);
    }
    return started;
  }
  if (!bitmap) {
    restoreWindows(hidden);
    return null;
  }
  const shot = { bitmap, width, height };
  if (mode === 'scroll') {
    busy = true;
    try {
      const long = await scroll.run(rect, shot);
      return long ? await deliver(long, { source: 'scroll', rect }) : null;
    } finally {
      busy = false;
      restoreWindows(hidden);
    }
  }
  if (mode === 'text') return copyText(shot);
  if (mode === 'qr') return copyQr(shot);
  if (mode === 'pin') {
    pin.open(shot, rect);
    return { opened: 'pin' };
  }

  const options = {};
  if (mode === 'copy') Object.assign(options, { copy: true, save: false });
  if (mode === 'edit') options.openEditor = true;
  const result = await deliver(shot, { source: 'region', rect }, options);
  trace('capture committed', committed);
  return result;
}

// Nothing is saved and nothing joins the history: the capture was only ever a
// way of pointing at some text.
async function copyText(shot) {
  const { image } = tasks.decode(shot);
  const { text, error } = await ocr.recognize(image);
  if (error) {
    tasks.notify('Could not read text', error, { tone: 'warn' });
    return null;
  }
  if (!text) {
    tasks.notify('No text found', 'Nothing readable in that selection.', { tone: 'warn' });
    return null;
  }
  clipboard.writeText(text);
  const lines = text.split('\n');
  tasks.notify('Text copied', lines.length > 1 ? `${lines[0]}  (+${lines.length - 1} more lines)` : lines[0]);
  return { text };
}

// Like copyText: nothing is saved and nothing joins the history. A link is
// only copied, never opened: a QR code can point anywhere.
function copyQr(shot) {
  const found = qr.decode(shot);
  if (!found) {
    tasks.notify('No QR code found', 'Nothing in that selection could be read as a QR code.', { tone: 'warn' });
    return null;
  }
  clipboard.writeText(found.text);
  tasks.notify(found.kind === 'link' ? 'Link copied' : 'QR code text copied', qr.preview(found.text));
  return found;
}

function cancelRegion() {
  endRegionCapture();
}

/* ------------------------------------------------------ direct captures */

// These ask the helper for exactly the rectangle that is wanted, which takes
// some tens of milliseconds and involves no window of ours at all. Without the
// helper they read a frame out of the overlay's capture streams, the same way a
// region capture then does, and only fall back to taking their own screenshot
// through desktopCapturer when the overlay cannot answer. desktopCapturer opens
// a capturer for every monitor and copies each one whole - 300-700ms on a
// three-monitor desk - where the overlay opens the one monitor that is wanted,
// and has it open already if anything was captured in the last half-minute.
//
// This was built once before and backed out when the overlay renderer started
// dying afterwards (exit code 5). That was the test container's 64MB /dev/shm,
// not this.
const REPAINT_WAIT = 120;
// How long the helper gives the compositor to take our own windows off the
// screen: three frames at 60Hz. It reads the screen as it is, so unlike
// desktopCapturer it has no capturer start-up to wait out on top.
const HIDE_SETTLE = 50;
const GRAB_TIMEOUT = 2500;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let grabSeq = 0;
const grabs = new Map(); // request id -> settle

// The overlay's answer to a 'region:grab'.
function overlayGrabbed(payload) {
  grabs.get(payload?.id)?.(payload);
}

const overlaps = (a, b) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

// One monitor's current frame, or - given a `rect` - that rectangle of the
// desktop, stitched from every monitor it touches, as raw BGRA. Null whenever
// the overlay cannot provide it - not built, crashed, no source for a monitor,
// or simply too slow - and the caller takes the slow road.
async function grabFromOverlay(display, rect, hidden) {
  const win = windows.refs.region;
  if (!win || win.isDestroyed()) return null;
  await win.whenLoaded;
  if (win.isDestroyed()) return null;

  const known = sources.cached().length ? sources.cached() : await sources.refresh();
  const wanted = rect ? known.filter((d) => overlaps(d.bounds, rect)) : known.filter((d) => d.displayId === display.id);
  if (!wanted.length || wanted.some((d) => !d.sourceId) || win.isDestroyed()) return null;

  const id = ++grabSeq;
  const shot = await new Promise((resolve) => {
    const timer = setTimeout(() => settle(null), GRAB_TIMEOUT);
    const settle = (value) => {
      clearTimeout(timer);
      grabs.delete(id);
      resolve(value);
    };
    grabs.set(id, settle);
    // awaitDisplays: the monitors our own windows were just hidden from, which
    // the overlay waits to see repainted before it reads the frame.
    win.webContents.send('region:grab', { id, displays: wanted, rect, awaitDisplays: displaysOf(hidden) });
  });
  return shot?.bitmap ? { bitmap: shot.bitmap, width: shot.width, height: shot.height } : null;
}

// The part of `rect` that is actually on a monitor: a window hanging off the
// edge of the desk is cut where the screens end rather than padded out with
// black.
function onDesk(rect) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const { bounds } of screen.getAllDisplays()) {
    const left = Math.max(rect.x, bounds.x);
    const top = Math.max(rect.y, bounds.y);
    const right = Math.min(rect.x + rect.width, bounds.x + bounds.width);
    const bottom = Math.min(rect.y + rect.height, bounds.y + bounds.height);
    if (right <= left || bottom <= top) continue;
    x0 = Math.min(x0, left);
    y0 = Math.min(y0, top);
    x1 = Math.max(x1, right);
    y1 = Math.max(y1, bottom);
  }
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null;
}

// Straight from the helper, or null when it is not running or cannot say.
async function grabFromHelper(rect, hidden) {
  if (!grabber.ready()) return null;
  const area = onDesk(rect);
  if (!area) return null;
  if (hidden.length) await delay(HIDE_SETTLE);
  const shot = await grabber.grab(area);
  return shot ? { bitmap: shot.bitmap, width: shot.width, height: shot.height } : null;
}

// The desktopCapturer road has no stream to watch for the repainted desktop,
// so it still has to wait it out.
async function settleForFallback(hidden, grabStarted) {
  const left = REPAINT_WAIT - (Date.now() - grabStarted);
  if (hidden.length && left > 0) await delay(left);
}

async function captureFullscreen() {
  return runDirectCapture(async (hidden) => {
    const started = Date.now();
    const display = capture.displayAt(screen.getCursorScreenPoint());
    const meta = { source: 'fullscreen' };
    const quick = (await grabFromHelper(display.bounds, hidden)) ?? (await grabFromOverlay(display, null, hidden));
    if (quick) return { image: quick, meta };
    await settleForFallback(hidden, started);
    return { image: (await capture.captureFullscreen()).image, meta };
  });
}

// Every monitor in one picture. With a single monitor that is just the screen.
async function captureAllMonitors() {
  if (screen.getAllDisplays().length < 2) return captureFullscreen();
  return runDirectCapture(async (hidden) => {
    const started = Date.now();
    const meta = { source: 'fullscreen' };
    if (grabber.ready()) {
      if (hidden.length) await delay(HIDE_SETTLE);
      const shot = await grabber.grabPixels(capture.deskPixels());
      if (shot) return { image: { bitmap: shot.bitmap, width: shot.width, height: shot.height }, meta };
    }
    await settleForFallback(hidden, started);
    return { image: await capture.captureAllDisplays(), meta };
  });
}

async function captureRectDirect(rect, meta, hidden) {
  const started = Date.now();
  const display = capture.displayAt({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
  const quick = (await grabFromHelper(rect, hidden)) ?? (await grabFromOverlay(display, rect, hidden));
  if (quick) return { image: quick, meta };
  await settleForFallback(hidden, started);
  return { image: (await capture.captureRect(rect)).image, meta };
}

async function captureActiveWindow() {
  // The window list is read before we hide ourselves, so the foreground window
  // is still the one the user was looking at. A recent list will do: enumerating
  // again costs half a second of PowerShell start-up, and the foreground window
  // has not moved in the last couple of seconds.
  const target = await winapi.activeWindow(WINDOW_LIST_TTL);
  if (!target) return captureFullscreen();
  return runDirectCapture((hidden) => {
    const rect = { x: target.x, y: target.y, width: target.width, height: target.height };
    lastRegion = rect;
    return captureRectDirect(rect, { source: 'window', rect, title: target.title }, hidden);
  });
}

async function captureLastRegion() {
  if (!lastRegion) return startRegionCapture();
  const rect = lastRegion;
  return runDirectCapture((hidden) => captureRectDirect(rect, { source: 'region', rect }, hidden));
}

// Shared shape for the captures that need no overlay: hide our own windows,
// grab, put them back, then run the after-capture pipeline.
async function runDirectCapture(grab) {
  if (busy) return null;
  busy = true;
  let hidden = [];
  try {
    hidden = hideOwnWindows();
    toast.warmUp();
    const started = Date.now();
    const { image, meta } = await grab(hidden);
    trace('direct capture grabbed', started);
    restoreWindows(hidden);
    hidden = [];
    return await deliver(image, meta);
  } catch (err) {
    console.error('[flow] capture failed', err);
    tasks.notify('Snapture', `Capture failed: ${err.message}`);
    return null;
  } finally {
    restoreWindows(hidden);
    busy = false;
  }
}

/* --------------------------------------------------------- the pipeline */

// A capture is committed the moment it is taken: clipboard, disk and history
// all happen up front, so nothing is lost by closing the editor. Opening the
// editor afterwards edits that same entry in place.
//
// `source` is either the raw pixels the overlay produced or a nativeImage from
// the desktopCapturer fallback; the pipeline decodes it once and reuses that
// decode for every step.
async function deliver(source, meta, options = {}) {
  const cfg = settings.load();
  let { image, png, pixels } = tasks.decode(source);
  // Covering secrets has to happen before the picture goes anywhere, so this is
  // the one thing allowed to hold up the clipboard.
  if (cfg.afterCapture.autoRedact) {
    const covered = await redact.apply(image);
    if (covered.error) {
      tasks.notify('Could not check for secrets', `${covered.error} Nothing was copied or saved.`, { tone: 'warn' });
      return null;
    }
    if (covered.count) {
      ({ image, png, pixels } = tasks.decode(covered.image));
      meta = { ...meta, redacted: covered.count };
    }
  }
  const editing = options.openEditor ?? cfg.afterCapture.openEditor;
  const edit = () => openInEditor(image, { ...meta, entryId: result.entry?.id, filePath: result.filePath });
  const result = tasks.completeCapture(image, meta, png, pixels, {
    copy: options.copy,
    save: options.save,
    // The card offers the editor for a few seconds, for the capture that
    // turned out to need an arrow on it after all.
    onEdit: editing ? null : edit,
  });
  broadcastHistory();
  // Last, and in its own time: reading the text so the library can find it.
  indexer.queue(result.entry?.id, image);

  if (editing) edit();
  else if (cfg.afterCapture.upload && uploader.configured() && options.copy !== true) {
    uploadEntry(result.entry?.id, image);
  }
  return result;
}

/* ---------------------------------------------------------------- upload */

// Uploads a library entry - its file if it has one, the picture otherwise - and
// puts the link on the clipboard. Resolves with the link, or null.
async function uploadEntry(id, image = null) {
  const entry = history.find(id);
  if (!entry) return null;
  if (!uploader.configured()) {
    tasks.notify('No upload destination', 'Choose one in Settings > Capture > After capture.', { tone: 'warn' });
    return null;
  }
  try {
    let bytes;
    let name;
    if (entry.filePath) {
      // A capture taken a moment ago may still be on its way to disk.
      await tasks.flush();
      await new Promise((resolve) => setImmediate(resolve));
      bytes = await fs.promises.readFile(entry.filePath);
      name = path.basename(entry.filePath);
    } else {
      bytes = (image ?? tasks.imageFromDataURL(entry.thumbnail)).toPNG();
      name = `${tasks.expandPattern(settings.load().fileNamePattern, entry)}.png`;
    }
    const { url, deletionURL } = await uploader.upload(bytes, name);
    history.update(id, { url, deletionURL: deletionURL || undefined });
    broadcastHistory();
    const copyLink = settings.load().upload.copyLink !== false;
    if (copyLink) clipboard.writeText(url);
    tasks.notify(copyLink ? 'Link copied' : 'Uploaded', url, { thumbnail: entry.thumbnail, filePath: entry.filePath });
    return url;
  } catch (err) {
    console.error('[flow] upload failed', err);
    tasks.notify('Upload failed', err.message, { tone: 'warn', thumbnail: entry.thumbnail });
    return null;
  }
}

/* ------------------------------------------------------- timed captures */

let countdown = null;

// Counts down on the confirmation card, then takes the capture. Clicking the
// card, or asking again, calls it off.
function delayed(kind = 'region', seconds = settings.load().delaySeconds) {
  if (countdown) {
    clearInterval(countdown);
    countdown = null;
    toast.hide();
    return null;
  }
  const run = {
    region: () => startRegionCapture(),
    fullscreen: () => captureFullscreen(),
    monitors: () => captureAllMonitors(),
    window: () => captureActiveWindow(),
  }[kind];
  if (!run) return null;
  let left = Math.max(1, Math.round(seconds));
  const cancel = () => {
    clearInterval(countdown);
    countdown = null;
  };
  const tick = () =>
    tasks.notify(`Capturing in ${left}`, 'Click here to cancel.', {
      silent: true,
      force: true,
      duration: 1600,
      onClick: cancel,
    });
  toast.warmUp();
  tick();
  countdown = setInterval(() => {
    left -= 1;
    if (left > 0) return tick();
    cancel();
    toast.hide();
    run();
  }, 1000);
  return { delayed: seconds };
}

function openInEditor(image, meta = {}) {
  const win = windows.createEditorWindow();
  setPayload(win, {
    ...capture.toTransfer(image),
    meta,
    settings: settings.load().editor,
  });
  return { opened: 'editor' };
}

function broadcastHistory() {
  const main = windows.refs.main;
  if (main && !main.isDestroyed()) main.webContents.send('history:changed');
}

module.exports = {
  warmUp,
  primeStreams,
  startRegionCapture,
  regionReady,
  overlayGrabbed,
  dismissRegion,
  finishFromRegion,
  cancelRegion,
  captureFullscreen,
  captureAllMonitors,
  captureActiveWindow,
  captureLastRegion,
  delayed,
  keypressFrame,
  releaseKeypressFrames,
  overlayFreezing,
  uploadEntry,
  deliver,
  openInEditor,
  getPayload,
  broadcastHistory,
  getLastRegion: () => lastRegion,
};

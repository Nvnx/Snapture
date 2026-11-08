// Where the overlay's frozen screenshots come from: live screen-capture
// streams, held open around a capture so a second one costs a frame grab instead
// of a capturer start-up - and, for the capture that finds no stream open, the
// capture helper, which copies the monitor off the screen in a few tens of
// milliseconds. See grabOne.
//
// Measured on a three-monitor setup: desktopCapturer.getSources takes
// 380-730ms (and still ~300ms with no thumbnail at all, so the cost is opening
// the capturers, not copying pixels). Opening a getUserMedia stream cold costs
// ~380ms. Reading a frame from a stream that is already open costs ~1ms.
//
// Holding them open *permanently* is what this used to do, and it is far too
// expensive: a desktop capturer only produces frames when the screen changes,
// so an idle app on three monitors showing anything at all - a video, a
// scrolling page, a blinking cursor - kept the browser process at ~70% of a
// core and this renderer at ~23%, around the clock, for nothing. Streams are
// now opened for a capture and dropped again shortly after it ends, so the app
// costs nothing while it sits in the tray.
//
// A cold open cannot be made cheap, so it is no longer on the capture path at
// all: with no stream open the capture helper takes the picture, and the
// streams are opened afterwards, behind the capture, for the next one. Only a
// machine where the helper will not run still opens them in front of the user,
// and there it is made as invisible as it can be: the monitor under the cursor
// is opened and grabbed on its own, and the overlay goes up the moment that one
// frame is in hand. The other monitors follow while the user is still reaching
// for the mouse. See grabFrames.

const streams = new Map(); // displayId -> { video, stream, sourceId }
const canvases = new Map(); // displayId -> canvas, reused between captures
let keepWarm = true;

// How long the streams live on after the overlay closes. Long enough that a
// run of captures stays instant, short enough that walking away from the app
// costs nothing.
const IDLE_RELEASE_MS = 30_000;

// 30 rather than 60. The frame rate only sets how stale the grabbed frame can
// be (33ms here) and how quickly the repainted desktop reaches us after our
// own windows are hidden; 60 doubled the cost of every warm second to buy a
// 16ms difference in both.
const FRAME_RATE = 30;

// How long the capture helper gives the compositor to take our own windows off
// the screen: three frames at 60Hz. A stream says when the desktop has
// repainted; the helper reads the screen as it is, and has to allow for it.
const HIDE_SETTLE = 50;

// How long after a capture its streams are opened, when the helper took the
// picture and so nothing opened them on the way. Opening them is heavy work in
// the browser process, which at that moment is busy putting the capture on the
// clipboard and on disk.
const REWARM_DELAY = 600;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// How long after the hotkey a monitor may be frozen before what the overlay got
// is no longer what the user pressed the key on. Past this, the picture the
// main process took the moment the key went down is used instead: see
// takeKeypressFrame. Normally every monitor is frozen well inside it.
const LATE_FREEZE_MS = 120;

function constraintsFor(sourceId) {
  return {
    audio: false,
    video: {
      mandatory: {
        chromeMediaSource: 'desktop',
        chromeMediaSourceId: sourceId,
        maxWidth: 8192,
        maxHeight: 8192,
        maxFrameRate: FRAME_RATE,
      },
    },
  };
}

// HAVE_CURRENT_DATA: there is a frame to draw. Anything less and drawImage
// silently paints nothing, which on a full-screen overlay reads as black.
const HAVE_CURRENT_DATA = 2;

// Worth keeping: the capturer behind it is still running.
const alive = (entry) => !!entry && entry.stream.active;

// Worth drawing: it actually has a frame in hand right now.
const live = (entry) =>
  alive(entry) && entry.video.readyState >= HAVE_CURRENT_DATA && entry.video.videoWidth > 0 ? entry : null;

// Metadata only tells us how big the video is, not that a frame has arrived.
// Opening a capturer and drawing from it in the same breath is a race, and the
// losing side is a blank canvas.
function firstFrame(video, timeout = 1000) {
  if (video.readyState >= HAVE_CURRENT_DATA) return Promise.resolve();
  const painted =
    typeof video.requestVideoFrameCallback === 'function'
      ? new Promise((resolve) => video.requestVideoFrameCallback(() => resolve()))
      : new Promise((resolve) => {
          video.onloadeddata = resolve;
        });
  return Promise.race([painted, wait(timeout)]);
}

async function openOne(display) {
  const existing = streams.get(display.displayId);
  if (alive(existing) && existing.sourceId === display.sourceId) return existing;
  if (existing) closeOne(display.displayId);
  if (!display.sourceId) return null;

  const opening = released;
  const stream = await navigator.mediaDevices.getUserMedia(constraintsFor(display.sourceId));
  const video = document.createElement('video');
  video.srcObject = stream;
  video.muted = true;
  video.playsInline = true;
  await video.play();
  if (!video.videoWidth) {
    await new Promise((resolve) => {
      video.onloadedmetadata = resolve;
    });
  }
  await firstFrame(video);
  // Released while this one was still opening: it must not be left running
  // with nothing ever coming back to close it.
  if (opening !== released) {
    for (const track of stream.getTracks()) track.stop();
    video.srcObject = null;
    return null;
  }

  const entry = { video, stream, sourceId: display.sourceId };
  streams.set(display.displayId, entry);
  return entry;
}

function closeOne(displayId) {
  const entry = streams.get(displayId);
  if (!entry) return;
  for (const track of entry.stream.getTracks()) track.stop();
  entry.video.srcObject = null;
  streams.delete(displayId);
}

export function setKeepWarm(value) {
  keepWarm = value !== false;
  // Turning it off is a request to stop paying for it now, not after the next
  // capture.
  if (!keepWarm) releaseStreams();
}

// Drops whatever no longer matches the monitor layout we were just handed. A
// monitor that has been unplugged takes its frozen screenshot with it.
function reconcile(displays) {
  const wanted = new Set(displays.map((d) => d.displayId));
  for (const id of [...streams.keys()]) {
    if (!wanted.has(id)) closeOne(id);
  }
  for (const id of [...canvases.keys()]) {
    if (!wanted.has(id)) dropCanvas(id);
  }
}

export async function openStreams(displays = []) {
  reconcile(displays);
  const opened = await Promise.allSettled(displays.map((display) => openOne(display)));
  const failed = opened.filter((r) => r.status === 'rejected');
  if (failed.length) console.error('[streams] could not open', failed.length, 'of', displays.length);
  return streams.size;
}

// Opens the streams ahead of any capture and then starts the usual countdown,
// so a capture taken shortly after launch is as quick as the tenth one while an
// app left alone still costs nothing a minute later.
export async function warm(displays = []) {
  if (!keepWarm) return 0;
  const count = await openStreams(displays);
  idleDown();
  return count;
}

// Counts the releases, so a stream that was still opening during one can tell.
let released = 0;

export function releaseStreams() {
  released += 1;
  cancelIdleRelease();
  clearTimeout(rewarmTimer);
  for (const id of [...streams.keys()]) closeOne(id);
  // The frozen screenshots go with them: one canvas per monitor at native
  // resolution is tens of megabytes, and nothing is looking at them once the
  // overlay is down.
  for (const id of [...canvases.keys()]) dropCanvas(id);
}

// Zeroing it first hands the pixels back now rather than whenever the canvas
// itself is collected.
function dropCanvas(displayId) {
  const canvas = canvases.get(displayId);
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
  canvases.delete(displayId);
}

/* ------------------------------------------------------- stream lifetime */

let idleTimer = 0;
let rewarmTimer = 0;
// True while the overlay is up and living off the frozen canvases.
let overlayUp = false;
// The monitors of the last capture, for opening their streams after it.
let lastDisplays = [];

function cancelIdleRelease() {
  if (!idleTimer) return;
  clearTimeout(idleTimer);
  idleTimer = 0;
}

// Called when the overlay closes, so the streams outlive one capture but not
// the afternoon. While the overlay is up the timer is never armed, so a long
// selection cannot have the screenshot pulled out from under it.
export function idleDown() {
  overlayUp = false;
  cancelIdleRelease();
  if (!keepWarm) return releaseStreams();
  idleTimer = setTimeout(() => {
    idleTimer = 0;
    releaseStreams();
  }, IDLE_RELEASE_MS);
  warmBehind();
}

// A capture the helper took opened no streams, so there is nothing warm for
// the one after it. Open them now, once the capture is out of the way: the next
// capture in the half-minute that follows then costs a frame grab, exactly as
// it did when the streams were opened by the capture itself.
function warmBehind() {
  clearTimeout(rewarmTimer);
  const displays = lastDisplays;
  if (displays.every((d) => !d.sourceId || alive(streams.get(d.displayId)))) return;
  rewarmTimer = setTimeout(() => {
    if (keepWarm && !overlayUp) openStreams(displays);
  }, REWARM_DELAY);
}

// Resolves on the next frame this stream presents. The video elements are
// deliberately left out of the document: measured under a hidden window, a
// detached video still reports frames within ~25ms each, while a composited
// one can stall until the timeout because nothing is drawing it.
function nextFrame(entry) {
  return new Promise((resolve) => {
    if (typeof entry.video.requestVideoFrameCallback !== 'function') return resolve();
    entry.video.requestVideoFrameCallback(() => resolve());
  });
}

// Once our own windows are hidden the desktop has to repaint before the stream
// carries a frame without them in it. This waits for that to actually happen -
// two frames, about 66ms at 30fps - in place of the fixed 120ms sleep the main
// process used to take on every single capture.
//
// Only the monitors our windows were on are waited for: a monitor whose
// contents did not change produces no new frame at all, so waiting on it would
// always run out the timeout. The timeout is the backstop for the case where
// even the changed monitor stays silent.
//
// A monitor with no stream open is one the capture helper is about to read,
// and it gets a short fixed wait instead: there is nothing to watch.
export async function waitForFreshFrames(displayIds = [], timeout = 110) {
  const entries = displayIds.map((id) => streams.get(id)).filter((entry) => entry?.stream.active);
  const settled =
    entries.length < displayIds.length && window.snapture.region.canFreeze() ? wait(HIDE_SETTLE) : null;
  if (entries.length) {
    const fresh = Promise.all(
      entries.map(async (entry) => {
        await nextFrame(entry);
        await nextFrame(entry);
      }),
    );
    await Promise.race([fresh, wait(timeout)]);
  }
  await settled;
}

// One canvas per monitor, kept and redrawn rather than rebuilt: at native
// resolution these run to tens of megabytes each, and allocating a fresh set
// on every capture left the renderer collecting garbage in the middle of the
// one moment that has to feel instant.
function canvasFor(displayId, width, height) {
  let canvas = canvases.get(displayId);
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.style.position = 'absolute';
    canvas.style.display = 'block';
    canvases.set(displayId, canvas);
  }
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  return canvas;
}

// Freezes one monitor's current frame into its own canvas, at that monitor's
// native resolution, by whichever road is quickest right now. A stream that is
// already open and showing a frame is: about a millisecond. Without one the
// capture helper copies the monitor off the screen, in a few tens. Opening the
// stream there and then - a few hundred - is only for when the helper cannot.
//
// `keyAt` is when the hotkey went down. Whichever road was taken, if the
// picture it got was taken too long after that - a helper that timed out, a
// stream that had to be opened cold, an overlay that was slow to hear about the
// capture at all - the screen may well have changed since, and the one the
// main process took at the keypress replaces it.
async function grabOne(display, keyAt = 0) {
  const open = live(streams.get(display.displayId));
  if (display.pixelRect && open?.sourceId !== display.sourceId) {
    const canvas = canvasFor(display.displayId, display.pixelRect.width, display.pixelRect.height);
    const asked = Date.now();
    if (await window.snapture.region.freeze(canvas, display.pixelRect)) {
      // The helper copies the screen as soon as it reads the request, so the
      // picture is from when it was asked - unless it took so long to answer
      // that it may have been stuck, and then all that is known is that it is
      // from no later than now.
      const answered = Date.now();
      const takenAt = answered - asked > LATE_FREEZE_MS ? answered : asked;
      return keypressFrameIfLate(display, canvas, true, takenAt, keyAt);
    }
  }

  let entry = null;
  try {
    entry = await openOne(display);
  } catch (err) {
    console.error('[streams] could not open display', display.displayId, err?.message ?? err);
  }

  // A stream can be open and healthy but still warming up, most often right
  // after the monitor layout changed. Give it a moment rather than drawing the
  // blank frame it would hand over right now.
  if (alive(entry) && !live(entry)) await firstFrame(entry.video, 400);
  entry = live(entry);
  if (!entry) console.error('[streams] no live frame for display', display.displayId);

  const width = Math.max(1, entry?.video.videoWidth || display.pixelWidth);
  const height = Math.max(1, entry?.video.videoHeight || display.pixelHeight);
  const canvas = canvasFor(display.displayId, width, height);
  const ctx = canvas.getContext('2d');
  // Reused canvases still hold the last capture; a monitor we cannot read now
  // must come up empty rather than showing what was there last time.
  if (entry) ctx.drawImage(entry.video, 0, 0, canvas.width, canvas.height);
  else ctx.clearRect(0, 0, canvas.width, canvas.height);

  return keypressFrameIfLate(display, canvas, !!entry, Date.now(), keyAt);
}

async function keypressFrameIfLate(display, canvas, live, takenAt, keyAt) {
  const lag = keyAt ? takenAt - keyAt : 0;
  if (lag > LATE_FREEZE_MS || !live) {
    if (keyAt && (await window.snapture.region.takeKeypressFrame(canvas, display.displayId, takenAt))) {
      return { ...frozen(display, canvas, true), lag, fromKeypress: true };
    }
  }
  return { ...frozen(display, canvas, live), lag, fromKeypress: false };
}

function frozen(display, canvas, live) {
  return {
    displayId: display.displayId,
    canvas,
    // False when the monitor could not be read and the canvas is blank.
    live,
    rect: display.bounds,
    pixelWidth: canvas.width,
    pixelHeight: canvas.height,
    scale: canvas.width / display.bounds.width,
  };
}

// Freezes every monitor, but not all at once and not all before the caller
// hears anything. `first` names the monitor the overlay needs before it can go
// up - the one under the cursor - and that one is opened alone, so a cold
// capture waits for a single capturer start instead of all of them. The rest
// are opened straight afterwards and handed over through `onFrame` as they
// land, which on a cold multi-monitor capture is the difference between the
// overlay appearing in 400ms and in well over a second.
//
// Returns `first`, a promise for the monitor the overlay is waiting on, and
// `rest()`, which starts the others and resolves once every monitor is frozen -
// what the crop waits on before reading pixels from a monitor the selection
// reaches onto. The caller decides when to call `rest()`, because opening a
// capturer is browser-process work that stalls this renderer while it happens:
// measured on three monitors it cost the overlay another 110ms on top of the
// 210ms the first one takes, so it is worth doing behind an overlay that is
// already on screen.
export function grabFrames(displays = [], { first = null, onFrame = null, keyAt = 0 } = {}) {
  // The overlay is going up: whatever release was pending, it is not wanted.
  cancelIdleRelease();
  clearTimeout(rewarmTimer);
  overlayUp = true;
  lastDisplays = displays;

  // Always reconcile against the ids we were just handed. Comparing counts was
  // not enough: a resolution, DPI or monitor change leaves the count identical
  // while every source id underneath it changes, so the overlay went on drawing
  // from streams that were already dead and painted the screen black. openOne
  // returns an existing stream untouched, so this costs nothing when nothing
  // has moved.
  reconcile(displays);

  const lead = displays.find((d) => d.displayId === first) ?? displays[0] ?? null;
  const rest = displays.filter((d) => d !== lead);

  const report = (frame) => {
    if (frame && onFrame) onFrame(frame);
    return frame;
  };

  const leadJob = lead ? grabOne(lead, keyAt).then(report) : Promise.resolve(null);
  let restJob = null;

  return {
    first: leadJob,
    rest() {
      restJob ??= Promise.all(rest.map((display) => grabOne(display, keyAt).then(report)));
      return Promise.all([leadJob, restJob]).then(([leadFrame, restFrames]) =>
        [leadFrame, ...restFrames].filter(Boolean),
      );
    },
  };
}

// One monitor on its own, for the captures that need no overlay. Unlike
// grabFrames this leaves every other monitor's stream exactly as it was.
export function grabDisplay(display) {
  cancelIdleRelease();
  return grabOne(display);
}

export const streamCount = () => streams.size;

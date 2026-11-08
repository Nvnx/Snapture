// Scrolling capture: a selection taller than the screen. The window under the
// selection is scrolled with the mouse wheel, a frame is grabbed after every
// step, and the frames are stitched into one long picture by finding where
// each new frame overlaps the one before.
//
// Pages with a sticky header or footer are handled: rows that stay put from
// one frame to the next are recognised as fixed, taken once, and kept out of
// the matching. Esc stops it early; it also stops on its own at the bottom of
// the page, when a scroll changes nothing.
const { globalShortcut, screen } = require('electron');
const { spawn } = require('node:child_process');
const { define } = require('./helper.cjs');
const grabber = require('./grabber.cjs');
const capture = require('./capture.cjs');
const tasks = require('./tasks.cjs');

// One command per line on stdin, "ok" per line back:
//   wheel <x> <y> <delta>   move the cursor there (physical pixels) and turn
//                           the wheel; negative scrolls down
//   move <x> <y>
//   pos                     answers "<x> <y>" instead of "ok"
const SOURCE = String.raw`
using System;
using System.Runtime.InteropServices;
public static class NcInput {
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, int dx, int dy, int data, UIntPtr extra);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [StructLayout(LayoutKind.Sequential)] struct POINT { public int X; public int Y; }
  public static int Main(string[] args) {
    try { if (!SetProcessDpiAwarenessContext((IntPtr)(-4))) SetProcessDPIAware(); }
    catch { try { SetProcessDPIAware(); } catch { } }
    string line;
    while ((line = Console.In.ReadLine()) != null) {
      var p = line.Split(' ');
      string answer = "ok";
      try {
        if (p[0] == "wheel") {
          SetCursorPos(int.Parse(p[1]), int.Parse(p[2]));
          mouse_event(0x0800, 0, 0, int.Parse(p[3]), UIntPtr.Zero);
        } else if (p[0] == "move") {
          SetCursorPos(int.Parse(p[1]), int.Parse(p[2]));
        } else if (p[0] == "pos") {
          POINT pt; GetCursorPos(out pt); answer = pt.X + " " + pt.Y;
        }
      } catch { answer = "error"; }
      Console.Out.WriteLine(answer);
      Console.Out.Flush();
    }
    return 0;
  }
}
`;

const helper = define('input', SOURCE);

// After a turn of the wheel, how long to let smooth scrolling finish and the
// page repaint before the next frame is read.
const SETTLE_MS = 280;
const MAX_FRAMES = 80;
// Past this the picture is too tall for most things that would open it.
const MAX_HEIGHT = 30000;
const NOTCH = 120;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function connect(exe) {
  const proc = spawn(exe, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  proc.stdin.on('error', () => {});
  const queue = [];
  let buffer = '';
  proc.stdout.on('data', (chunk) => {
    buffer += chunk.toString();
    let at;
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      queue.shift()?.(line);
    }
  });
  proc.on('exit', () => {
    for (const settle of queue.splice(0)) settle(null);
  });
  const send = (command) =>
    new Promise((resolve) => {
      queue.push(resolve);
      proc.stdin.write(`${command}\n`);
      setTimeout(() => resolve(null), 2000);
    });
  return { send, close: () => proc.stdin.end() };
}

async function inputHelper() {
  if (process.platform !== 'win32') return null;
  if (!helper.exists() && !(await helper.build())) return null;
  return connect(helper.path());
}

async function grab(rect) {
  const quick = await grabber.grab(rect);
  if (quick) return quick;
  const image = (await capture.captureRect(rect)).image;
  const { width, height } = image.getSize();
  return { bitmap: image.toBitmap(), width, height };
}

/* -------------------------------------------------------------- stitching */

// One number per row, for comparing rows across frames without comparing
// their pixels. A row that is one colour all the way across is flagged: blank
// rows match everywhere and say nothing about where a frame belongs.
//
// The right-hand edge is left out: that is where the scrollbar is, and its
// thumb moves with every step, so every row it crosses would look changed.
function rowsOf(shot) {
  const { width, height } = shot;
  const px = new Uint32Array(shot.bitmap.buffer, shot.bitmap.byteOffset, width * height);
  const hashes = new Uint32Array(height);
  const plain = new Uint8Array(height);
  const span = width > 200 ? width - Math.min(48, Math.round(width * 0.06)) : width;
  for (let y = 0; y < height; y += 1) {
    let h = 0x811c9dc5;
    const first = px[y * width] & 0xffffff;
    let uniform = 1;
    for (let x = 0, at = y * width; x < span; x += 1, at += 1) {
      const p = px[at] & 0xffffff;
      if (p !== first) uniform = 0;
      h = Math.imul(h ^ p, 16777619);
    }
    hashes[y] = h >>> 0;
    plain[y] = uniform;
  }
  return { hashes, plain };
}

// How far the content moved between two frames, in rows, and how much at the
// top and bottom did not move at all. Null when nothing moved.
function offsetBetween(a, b) {
  const height = a.hashes.length;
  let top = 0;
  while (top < height && a.hashes[top] === b.hashes[top]) top += 1;
  if (top === height) return null;
  let bottom = 0;
  while (bottom < height - top && a.hashes[height - 1 - bottom] === b.hashes[height - 1 - bottom]) bottom += 1;
  const span = height - top - bottom;

  // The largest overlap that agrees: B's first rows are A's rows from `shift`
  // on. Only rows with something in them count towards agreeing.
  for (let shift = 1; shift < span; shift += 1) {
    const overlap = span - shift;
    const allowed = Math.floor(overlap * 0.02);
    let wrong = 0;
    let right = 0;
    for (let j = 0; j < overlap; j += 1) {
      if (a.hashes[top + shift + j] === b.hashes[top + j]) {
        if (!b.plain[top + j]) right += 1;
      } else if (++wrong > allowed) {
        break;
      }
    }
    if (wrong <= allowed && right >= Math.min(6, overlap)) return { shift, top, bottom };
  }
  // No overlap at all: the page moved more than the selection is tall.
  return { shift: span, top, bottom };
}

// One tall BGRA picture out of the frames and the shifts between them.
function stitch(frames, steps) {
  const { width, height } = frames[0];
  const bottom = Math.min(...steps.map((step) => step.bottom));
  const total = Math.min(MAX_HEIGHT, height + steps.reduce((sum, step) => sum + step.shift, 0));
  const out = Buffer.alloc(width * total * 4);
  const stride = width * 4;
  let y = 0;
  const put = (shot, from, to) => {
    const rows = Math.min(to - from, total - y);
    if (rows <= 0) return;
    Buffer.from(shot.bitmap.buffer, shot.bitmap.byteOffset, shot.bitmap.byteLength).copy(out, y * stride, from * stride, (from + rows) * stride);
    y += rows;
  };
  // The first frame down to where a fixed footer would start...
  put(frames[0], 0, height - bottom);
  // ...then only what each scroll brought into view...
  steps.forEach((step, index) => put(frames[index + 1], height - bottom - step.shift, height - bottom));
  // ...and the footer once, from the last frame.
  put(frames.at(-1), height - bottom, height);
  return { bitmap: out, width, height: y };
}

/* ----------------------------------------------------------------- the run */

let running = false;

// `rect` is the selection in DIPs; `first` is the frame the overlay already
// took of it. Resolves with the stitched capture as raw BGRA, or null.
async function run(rect, first) {
  if (running) return null;
  running = true;
  let input = null;
  let stopped = false;
  const stop = () => (stopped = true);
  let saved = null;
  try {
    if (!helper.exists()) tasks.notify('Getting scrolling capture ready', 'This happens once, and takes a few seconds.');
    input = await inputHelper();
    if (!input) {
      tasks.notify('Scrolling capture is unavailable', 'Windows would not build or run the input helper.', { tone: 'warn' });
      return null;
    }
    saved = await input.send('pos');
    const centre = grabber.toPixels({
      x: Math.round(rect.x + rect.width / 2),
      y: Math.round(rect.y + rect.height / 2),
      width: 1,
      height: 1,
    }) ?? screen.dipToScreenPoint({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
    try {
      globalShortcut.register('Escape', stop);
    } catch {
      /* someone else owns Escape; the run still ends at the bottom of the page */
    }
    tasks.notify('Scrolling capture', 'Scrolling the page. Esc stops early.', { silent: true });

    // The first frame as the helper sees it, so every frame compares like with
    // like: the overlay's copy can differ in the last bit of a colour.
    let last = (await grab(rect)) ?? first;
    const frames = [last];
    const steps = [];
    let rows = rowsOf(last);
    let notches = 2;
    let perNotch = 0;
    let stuck = 0;

    while (!stopped && frames.length < MAX_FRAMES) {
      await input.send(`wheel ${centre.x} ${centre.y} ${-NOTCH * notches}`);
      await wait(SETTLE_MS);
      if (stopped) break;
      const shot = await grab(rect);
      if (!shot || shot.width !== last.width || shot.height !== last.height) break;
      const next = rowsOf(shot);
      const step = offsetBetween(rows, next);
      if (!step) {
        // Nothing moved: the bottom of the page, or a page still catching up.
        if (++stuck >= 2) break;
        continue;
      }
      stuck = 0;
      frames.push(shot);
      steps.push(step);
      last = shot;
      rows = next;
      if (frames[0].height + steps.reduce((sum, s) => sum + s.shift, 0) >= MAX_HEIGHT) break;

      // Learn how far one notch goes, then take as big a step as still leaves
      // a good overlap to match on.
      if (!perNotch && step.shift < next.hashes.length - step.top - step.bottom) {
        perNotch = step.shift / notches;
        const span = next.hashes.length - step.top - step.bottom;
        notches = Math.max(1, Math.min(15, Math.floor((span * 0.6) / Math.max(1, perNotch))));
      }
    }

    if (frames.length < 2) {
      tasks.notify('Nothing scrolled', 'The area did not move. Try selecting inside the part of the window that scrolls.', { tone: 'warn' });
      return null;
    }
    return stitch(frames, steps);
  } catch (err) {
    console.error('[scroll] failed', err);
    tasks.notify('Scrolling capture failed', err.message, { tone: 'warn' });
    return null;
  } finally {
    try {
      globalShortcut.unregister('Escape');
    } catch {
      /* never registered */
    }
    if (input && saved && /^\d+ \d+$/.test(saved)) await input.send(`move ${saved}`);
    input?.close();
    running = false;
  }
}

module.exports = { run, stitch, offsetBetween, rowsOf };

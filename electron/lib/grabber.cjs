// Takes the screenshot itself, the way ShareX does: one GDI BitBlt off the
// screen, in a small helper process that is started with the app and then just
// sits there waiting to be asked.
//
// Measured on a three-monitor desk: 20-40ms to copy a 2560x1440 monitor, and
// another ~12ms to get those 15MB down the pipe to whoever asked. The capture
// streams the overlay used on its own before this cost ~1ms when they were
// already open and 200-350ms when they were not - and holding them open costs
// most of a CPU core, so after half a minute's idling they never were. This
// costs the same every time, and nothing at all in between: an idle helper is a
// parked process with no window, no timer and no pixels in it.
//
// The streams are still there: for the capture that follows another within
// half a minute, where an open stream is quicker still, and as what a machine
// that cannot build or run the helper falls back to.
const { screen } = require('electron');
const { define } = require('./helper.cjs');
const { connect } = require('./grab-client.cjs');

// C# 5 only, like the window-list helper. One request per line on stdin:
//   <id> <rgba|bgra> <x> <y> <width> <height>     (physical pixels)
// and one answer on stdout: four little-endian int32s - id, width, height,
// milliseconds taken - followed by width*height*4 bytes. Width and height are
// zero, and nothing follows, when the grab failed.
const SOURCE = String.raw`
using System;
using System.IO;
using System.Diagnostics;
using System.Runtime.InteropServices;
public static class NcGrab {
  [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
  [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr h, IntPtr dc);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
  [DllImport("gdi32.dll")] static extern IntPtr CreateDIBSection(IntPtr dc, ref BITMAPINFOHEADER bmi, uint usage, out IntPtr bits, IntPtr section, uint offset);
  [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
  [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
  [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
  [DllImport("gdi32.dll")] static extern bool BitBlt(IntPtr dst, int x, int y, int w, int h, IntPtr src, int sx, int sy, uint rop);
  [DllImport("gdi32.dll")] static extern bool GdiFlush();

  [StructLayout(LayoutKind.Sequential)] struct BITMAPINFOHEADER {
    public uint biSize; public int biWidth; public int biHeight; public ushort biPlanes; public ushort biBitCount;
    public uint biCompression; public uint biSizeImage; public int biXPelsPerMeter; public int biYPelsPerMeter;
    public uint biClrUsed; public uint biClrImportant;
  }

  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int which);
  [DllImport("kernel32.dll")] static extern unsafe bool WriteFile(IntPtr file, byte* data, int count, out int written, IntPtr overlapped);

  static unsafe bool Send(IntPtr pipe, byte* data, long count) {
    while (count > 0) {
      int written;
      if (!WriteFile(pipe, data, (int)Math.Min(count, 1 << 24), out written, IntPtr.Zero) || written == 0) return false;
      data += written; count -= written;
    }
    return true;
  }

  // Answers with the pixels where GDI left them: they never enter the managed
  // heap, so there is nothing to copy, and nothing for this process to hold on
  // to once the bitmap is deleted.
  //
  // Always copied as BGRA, GDI's own order. Asking GDI for RGBA instead makes it
  // convert every pixel on the way and triples the cost of the copy; swapping
  // two bytes afterwards is a few milliseconds.
  static unsafe void Answer(IntPtr pipe, int id, int x, int y, int w, int h, bool rgba, Stopwatch clock) {
    long len = (long)w * h * 4;
    bool ok = false;
    IntPtr screen = GetDC(IntPtr.Zero);
    IntPtr mem = CreateCompatibleDC(screen);
    var bmi = new BITMAPINFOHEADER();
    bmi.biSize = 40; bmi.biWidth = w; bmi.biHeight = -h; bmi.biPlanes = 1; bmi.biBitCount = 32;
    IntPtr bits;
    IntPtr dib = CreateDIBSection(screen, ref bmi, 0, out bits, IntPtr.Zero, 0);
    if (dib != IntPtr.Zero) {
      IntPtr old = SelectObject(mem, dib);
      // SRCCOPY | CAPTUREBLT
      if (BitBlt(mem, 0, 0, w, h, screen, x, y, 0x40CC0020)) {
        GdiFlush();
        ok = true;
        // GDI does not promise anything about the fourth byte.
        uint* p = (uint*)bits;
        uint* end = p + (long)w * h;
        if (rgba) {
          for (; p < end; p++) { uint v = *p; *p = (v & 0xff00u) | (v << 16 & 0xff0000u) | (v >> 16 & 0xffu) | 0xff000000u; }
        } else {
          for (; p < end; p++) *p |= 0xff000000u;
        }
      }
      SelectObject(mem, old);
    }
    ReleaseDC(IntPtr.Zero, screen);
    int* head = stackalloc int[4];
    head[0] = id; head[1] = ok ? w : 0; head[2] = ok ? h : 0; head[3] = (int)clock.ElapsedMilliseconds;
    Send(pipe, (byte*)head, 16);
    if (ok) Send(pipe, (byte*)bits, len);
    if (dib != IntPtr.Zero) DeleteObject(dib);
    DeleteDC(mem);
  }

  public static int Main(string[] args) {
    // Per-monitor aware, so the coordinates are real pixels on every screen.
    try { if (!SetProcessDpiAwarenessContext((IntPtr)(-4))) SetProcessDPIAware(); }
    catch { try { SetProcessDPIAware(); } catch { } }
    IntPtr pipe = GetStdHandle(-11);
    string line;
    // Ends when the app does: its end of the pipe closes and ReadLine gives up.
    while ((line = Console.In.ReadLine()) != null) {
      var p = line.Split(' ');
      var clock = Stopwatch.StartNew();
      int id = 0, x = 0, y = 0, w = 0, h = 0;
      try {
        id = int.Parse(p[0]);
        x = int.Parse(p[2]); y = int.Parse(p[3]);
        w = int.Parse(p[4]); h = int.Parse(p[5]);
      } catch { w = 0; }
      if (w <= 0 || h <= 0 || w > 32768 || h > 32768) { w = 0; h = 1; }
      Answer(pipe, id, x, y, w, h, p.Length > 1 && p[1] == "rgba", clock);
    }
    return 0;
  }
}
`;

const helper = define('grab', SOURCE);

let client = null;
let starting = null;

// Builds the helper if this is the first run, and starts it.
function start() {
  if (process.platform !== 'win32') return Promise.resolve(false);
  if (client) return client.started;
  starting ??= (async () => {
    try {
      if (!helper.exists() && !(await helper.build())) {
        console.warn('[grabber] could not build the capture helper; staying on capture streams');
        return false;
      }
      client = connect(helper.path());
      const ok = await client.started;
      if (!ok) console.warn('[grabber] capture helper did not answer; staying on capture streams');
      return ok;
    } catch (err) {
      console.warn('[grabber] could not start the capture helper', err.message);
      return false;
    } finally {
      starting = null;
    }
  })();
  return starting;
}

const ready = () => !!client?.ready();

// Where a rectangle given in the DIP coordinates the rest of the app works in
// really is, in the pixels the helper counts in.
function toPixels(dipRect) {
  try {
    return screen.dipToScreenRect(null, dipRect);
  } catch {
    return null;
  }
}

// A rectangle of the desktop as raw BGRA, which is what nativeImage takes, or
// RGBA for a canvas. Null when the helper is not there to ask, and the caller
// goes the slower way.
function grab(dipRect, format = 'bgra') {
  const rect = ready() ? toPixels(dipRect) : null;
  return rect ? client.grab(rect, format) : Promise.resolve(null);
}

// The same, for a rectangle already in physical pixels: the whole desk, which
// has no single DIP rectangle when monitors run at different scales.
function grabPixels(rect, format = 'bgra') {
  return ready() ? client.grab(rect, format) : Promise.resolve(null);
}

module.exports = {
  start,
  stop: () => client?.stop(),
  grab,
  grabPixels,
  ready,
  toPixels,
  // For the overlay, which runs a helper of its own: see grab-client.cjs.
  path: () => (ready() ? helper.path() : null),
};

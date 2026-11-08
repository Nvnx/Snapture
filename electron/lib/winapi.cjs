// Enumerates visible top-level windows so the region selector can snap to a
// window under the cursor, the way ShareX does. The app ships no native
// modules, so the user32 calls live in a scrap of C# that Windows' own compiler
// turns into a tiny helper exe the first time it is needed.
//
// Measured: asking PowerShell to compile and run this on every refresh cost
// 430-530ms of CPU per capture - ~190ms for PowerShell to start, ~150ms to
// compile the shim, and the rest interpreting a script block once per window.
// The compiled helper does the same job with no PowerShell in the way at all.
const { execFile } = require('node:child_process');
const { screen } = require('electron');
const { define, runPowerShell, psQuote, typeDefinition } = require('./helper.cjs');

// C# 5 only: this is compiled by the .NET Framework compiler PowerShell 5.1
// carries. Titles are written as ASCII-only JSON so neither the console code
// page nor PowerShell's output encoding can mangle them.
const SOURCE = String.raw`
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class NcWin {
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h, out int pid);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out RECT r, int s);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int s);
  delegate bool EnumProc(IntPtr h, IntPtr p);
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }

  static void Quote(StringBuilder o, string s) {
    o.Append('"');
    foreach (char c in s) {
      if (c == '"' || c == '\\') { o.Append('\\'); o.Append(c); }
      else if (c < 0x20 || c > 0x7e) { o.Append("\\u"); o.Append(((int)c).ToString("x4")); }
      else o.Append(c);
    }
    o.Append('"');
  }

  // ownPids: comma-separated process ids whose windows are left out.
  public static string List(string ownPids) {
    SetProcessDPIAware();
    var own = new HashSet<int>();
    foreach (var part in (ownPids ?? "").Split(',')) { int id; if (int.TryParse(part, out id)) own.Add(id); }
    IntPtr fg = GetForegroundWindow();
    var o = new StringBuilder("[");
    EnumWindows(delegate(IntPtr h, IntPtr p) {
      if (!IsWindowVisible(h) || IsIconic(h)) return true;
      int owner; GetWindowThreadProcessId(h, out owner);
      if (own.Contains(owner)) return true;
      int len = GetWindowTextLength(h);
      if (len <= 0) return true;
      // Skip tool windows (WS_EX_TOOLWINDOW) and DWM-cloaked UWP shells.
      if ((GetWindowLong(h, -20) & 0x80) != 0) return true;
      int cloaked = 0;
      DwmGetWindowAttribute(h, 14, out cloaked, 4);
      if (cloaked != 0) return true;
      var sb = new StringBuilder(len + 1);
      GetWindowText(h, sb, sb.Capacity);
      RECT r;
      // Prefer the DWM frame bounds: GetWindowRect includes invisible resize borders.
      if (DwmGetWindowAttribute(h, 9, out r, 16) != 0) GetWindowRect(h, out r);
      int w = r.Right - r.Left, hh = r.Bottom - r.Top;
      if (w < 8 || hh < 8) return true;
      if (o.Length > 1) o.Append(',');
      o.Append("{\"title\":"); Quote(o, sb.ToString());
      o.Append(",\"x\":").Append(r.Left).Append(",\"y\":").Append(r.Top);
      o.Append(",\"width\":").Append(w).Append(",\"height\":").Append(hh);
      o.Append(",\"active\":").Append(h == fg ? "true" : "false").Append('}');
      return true;
    }, IntPtr.Zero);
    return o.Append(']').ToString();
  }

  public static int Main(string[] args) {
    Console.Out.Write(List(args.Length > 0 ? args[0] : ""));
    return 0;
  }
}
`;

const helper = define('winlist', SOURCE);

/* ------------------------------------------------------------ the helper */

// unknown -> ready | building -> ready | failed. Anything but 'ready' means
// PowerShell does the enumeration itself, the slow way, so a machine that will
// not build or run the helper loses speed and nothing else.
let helperState = 'unknown';

function prepareHelper() {
  if (helperState !== 'unknown') return;
  if (helper.exists()) {
    helperState = 'ready';
    return;
  }
  helperState = 'building';
  helper.build().then((built) => {
    helperState = built ? 'ready' : 'failed';
    if (!built) console.warn('[winapi] could not build the window-list helper; staying on PowerShell');
  });
}

function runHelper(pids) {
  return new Promise((resolve) => {
    execFile(helper.path(), [pids], { timeout: 2000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      resolve(err ? null : stdout);
    });
  });
}

// Every window Electron owns is created by the browser process, so its pid is
// enough to filter all of ours out.
const ownPids = () => String(process.pid);

function toDip(rect) {
  try {
    return screen.screenToDipRect(null, rect);
  } catch {
    return rect;
  }
}

function parseRows(stdout) {
  if (!stdout || !stdout.trim()) return null;
  try {
    const parsed = JSON.parse(stdout);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// Even the helper is a process start, so the last known list is served
// immediately and a refresh runs in the background.
let cached = [];
let fetchedAt = 0;
let inFlight = null;

function cachedWindows() {
  return cached;
}

// Resolves with a fresh list; callers that cannot wait use cachedWindows().
// `maxAge` lets a caller settle for a recent answer instead, so a burst of
// captures does not start a process per capture right when the machine is busy
// encoding the picture.
function refreshWindows(maxAge = 0) {
  if (inFlight) return inFlight;
  if (maxAge && cached.length && Date.now() - fetchedAt < maxAge) return Promise.resolve(cached);
  inFlight = listWindows()
    .then((rows) => {
      if (rows.length) {
        cached = rows;
        fetchedAt = Date.now();
      }
      return cached;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

// Returns window rectangles in DIP coordinates, topmost first.
async function listWindows() {
  if (process.platform !== 'win32') return [];
  prepareHelper();

  let rows = null;
  if (helperState === 'ready') {
    rows = parseRows(await runHelper(ownPids()));
    // Blocked by policy, deleted, or quarantined: stop trying for this session.
    if (!rows) {
      helperState = 'failed';
      console.warn('[winapi] window-list helper did not run; falling back to PowerShell');
    }
  }
  if (!rows) {
    rows = parseRows(await runPowerShell(`Add-Type -TypeDefinition ${typeDefinition(SOURCE)}\n[NcWin]::List(${psQuote(ownPids())})`));
  }

  return (rows ?? [])
    .filter(Boolean)
    .map((w) => ({ title: w.title, active: !!w.active, ...toDip({ x: w.x, y: w.y, width: w.width, height: w.height }) }));
}

// `maxAge` is passed straight through: a caller on the capture path settles for
// a list a second or two old rather than waiting on a fresh one.
async function activeWindow(maxAge = 0) {
  const windows = await refreshWindows(maxAge);
  return windows.find((w) => w.active) ?? null;
}

module.exports = { listWindows, activeWindow, refreshWindows, cachedWindows };

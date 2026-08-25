// Enumerates visible top-level windows so the region selector can snap to a
// window under the cursor, the way ShareX does. Uses PowerShell + user32 so the
// app stays free of native modules that need a compiler toolchain.
const { execFile } = require('node:child_process');
const { screen } = require('electron');

const SCRIPT = String.raw`
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class NcWin {
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int a, out RECT r, int s);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int s);
  public delegate bool EnumProc(IntPtr h, IntPtr p);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
}
"@
[void][NcWin]::SetProcessDPIAware()
$fg = [NcWin]::GetForegroundWindow()
$out = New-Object System.Collections.ArrayList
$cb = [NcWin+EnumProc]{
  param($h, $p)
  if (-not [NcWin]::IsWindowVisible($h)) { return $true }
  if ([NcWin]::IsIconic($h)) { return $true }
  $len = [NcWin]::GetWindowTextLength($h)
  if ($len -le 0) { return $true }
  # Skip tool windows (WS_EX_TOOLWINDOW) and DWM-cloaked UWP shells.
  $ex = [NcWin]::GetWindowLong($h, -20)
  if (($ex -band 0x00000080) -ne 0) { return $true }
  $cloaked = 0
  [void][NcWin]::DwmGetWindowAttribute($h, 14, [ref]$cloaked, 4)
  if ($cloaked -ne 0) { return $true }
  $sb = New-Object System.Text.StringBuilder ($len + 1)
  [void][NcWin]::GetWindowText($h, $sb, $sb.Capacity)
  $r = New-Object NcWin+RECT
  # Prefer the DWM frame bounds: GetWindowRect includes invisible resize borders.
  if ([NcWin]::DwmGetWindowAttribute($h, 9, [ref]$r, 16) -ne 0) {
    [void][NcWin]::GetWindowRect($h, [ref]$r)
  }
  $w = $r.Right - $r.Left
  $hh = $r.Bottom - $r.Top
  if ($w -lt 8 -or $hh -lt 8) { return $true }
  [void]$out.Add([pscustomobject]@{
    title = $sb.ToString(); x = $r.Left; y = $r.Top; width = $w; height = $hh
    active = ($h -eq $fg)
  })
  return $true
}
[void][NcWin]::EnumWindows($cb, [IntPtr]::Zero)
$out | ConvertTo-Json -Compress -Depth 3
`;

function runPowerShell(script, timeout = 4000) {
  return new Promise((resolve) => {
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        if (err) return resolve(null);
        resolve(stdout);
      },
    );
  });
}

function toDip(rect) {
  try {
    return screen.screenToDipRect(null, rect);
  } catch {
    return rect;
  }
}

// Spawning PowerShell and JIT-compiling the P/Invoke shim costs roughly half a
// second, which is far too long to make the overlay wait. Instead the last
// known list is served immediately and a refresh runs in the background.
let cached = [];
let inFlight = null;

function cachedWindows() {
  return cached;
}

// Resolves with a fresh list; callers that cannot wait use cachedWindows().
function refreshWindows() {
  if (inFlight) return inFlight;
  inFlight = listWindows()
    .then((rows) => {
      if (rows.length) cached = rows;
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
  const stdout = await runPowerShell(SCRIPT);
  if (!stdout || !stdout.trim()) return [];
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return [];
  }
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  return rows
    .filter(Boolean)
    .map((w) => ({ title: w.title, active: !!w.active, ...toDip({ x: w.x, y: w.y, width: w.width, height: w.height }) }));
}

async function activeWindow() {
  const windows = await refreshWindows();
  return windows.find((w) => w.active) ?? null;
}

module.exports = { listWindows, activeWindow, refreshWindows, cachedWindows };

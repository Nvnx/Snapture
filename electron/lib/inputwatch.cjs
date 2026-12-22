// Watches mouse clicks and key presses while a recording runs, so the recording
// can show them: a ring where the mouse was clicked, and the keys pressed in a
// box at the bottom. Electron has no global mouse or keyboard events, so a
// scrap of C# holds low-level hooks (WH_MOUSE_LL, WH_KEYBOARD_LL) and reports
// one line per event. It is built on first use like the other helpers, started
// when a recording that wants it starts, and ended with it. Nothing it reports
// is written anywhere: each event is drawn into the recording and dropped.
const { spawn } = require('node:child_process');
const { define } = require('./helper.cjs');

// C# 5 only. Arguments say what to watch: "clicks", "keys", or both. Lines out:
//   ready
//   d <L|R|M> <x> <y>     a mouse button went down, physical pixels
//   k <vk> <mods>         a key went down; mods: 1 Ctrl, 2 Alt, 4 Shift, 8 Win
//   K <vk>                a key came up
// It exits when its stdin closes, so it never outlives the app.
//
// The hooks have to answer quickly or Windows drops them, so they only queue a
// line; a thread of its own writes the queue out.
const SOURCE = String.raw`
using System;
using System.Threading;
using System.Collections.Concurrent;
using System.Runtime.InteropServices;
public static class NcWatch {
  delegate IntPtr HookProc(int code, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int id, HookProc proc, IntPtr mod, uint thread);
  [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr h, int code, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern int GetMessage(out MSG m, IntPtr h, uint min, uint max);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
  [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string name);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [StructLayout(LayoutKind.Sequential)] struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public POINT pt; }
  [StructLayout(LayoutKind.Sequential)] struct MSLL { public POINT pt; public uint mouseData; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KBDLL { public uint vk; public uint scan; public uint flags; public uint time; public IntPtr extra; }

  static readonly BlockingCollection<string> lines = new BlockingCollection<string>();
  static HookProc mouseProc = MouseHook;
  static HookProc keyProc = KeyHook;

  static bool Down(int vk) { return (GetAsyncKeyState(vk) & 0x8000) != 0; }

  static IntPtr MouseHook(int code, IntPtr w, IntPtr l) {
    if (code >= 0) {
      string button = null;
      switch (w.ToInt32()) {
        case 0x201: button = "L"; break;
        case 0x204: button = "R"; break;
        case 0x207: button = "M"; break;
      }
      if (button != null) {
        MSLL info = (MSLL)Marshal.PtrToStructure(l, typeof(MSLL));
        lines.Add("d " + button + " " + info.pt.X + " " + info.pt.Y);
      }
    }
    return CallNextHookEx(IntPtr.Zero, code, w, l);
  }

  static IntPtr KeyHook(int code, IntPtr w, IntPtr l) {
    if (code >= 0) {
      int msg = w.ToInt32();
      KBDLL info = (KBDLL)Marshal.PtrToStructure(l, typeof(KBDLL));
      if (msg == 0x100 || msg == 0x104) {
        int mods = (Down(0x11) ? 1 : 0) | (Down(0x12) ? 2 : 0) | (Down(0x10) ? 4 : 0) | ((Down(0x5B) || Down(0x5C)) ? 8 : 0);
        lines.Add("k " + info.vk + " " + mods);
      } else if (msg == 0x101 || msg == 0x105) {
        lines.Add("K " + info.vk);
      }
    }
    return CallNextHookEx(IntPtr.Zero, code, w, l);
  }

  public static int Main(string[] args) {
    try { if (!SetProcessDpiAwarenessContext((IntPtr)(-4))) SetProcessDPIAware(); }
    catch { try { SetProcessDPIAware(); } catch { } }
    bool clicks = Array.IndexOf(args, "clicks") >= 0;
    bool keys = Array.IndexOf(args, "keys") >= 0;

    Thread writer = new Thread(() => {
      foreach (string line in lines.GetConsumingEnumerable()) {
        try { Console.Out.WriteLine(line); Console.Out.Flush(); } catch { Environment.Exit(0); }
      }
    });
    writer.IsBackground = true;
    writer.Start();

    Thread reader = new Thread(() => {
      try { while (Console.In.ReadLine() != null) { } } catch { }
      Environment.Exit(0);
    });
    reader.IsBackground = true;
    reader.Start();

    IntPtr module = GetModuleHandle(null);
    if (clicks) SetWindowsHookEx(14, mouseProc, module, 0);
    if (keys) SetWindowsHookEx(13, keyProc, module, 0);
    lines.Add("ready");
    MSG m;
    while (GetMessage(out m, IntPtr.Zero, 0, 0) > 0) { }
    return 0;
  }
}
`;

const helper = define('watch', SOURCE);

/* ---------------------------------------------------------------- keys */

const NAMES = {
  0x08: 'Backspace', 0x09: 'Tab', 0x0d: 'Enter', 0x13: 'Pause', 0x14: 'Caps Lock', 0x1b: 'Esc', 0x20: 'Space',
  0x21: 'Page Up', 0x22: 'Page Down', 0x23: 'End', 0x24: 'Home',
  0x25: '←', 0x26: '↑', 0x27: '→', 0x28: '↓',
  0x2c: 'Print Screen', 0x2d: 'Insert', 0x2e: 'Delete', 0x5d: 'Menu',
  0x6a: 'Num *', 0x6b: 'Num +', 0x6d: 'Num -', 0x6e: 'Num .', 0x6f: 'Num /',
  0x90: 'Num Lock', 0x91: 'Scroll Lock',
  0xad: 'Mute', 0xae: 'Volume Down', 0xaf: 'Volume Up', 0xb0: 'Next Track', 0xb1: 'Previous Track', 0xb3: 'Play/Pause',
  0xba: ';', 0xbb: '=', 0xbc: ',', 0xbd: '-', 0xbe: '.', 0xbf: '/', 0xc0: '`',
  0xdb: '[', 0xdc: '\\', 0xdd: ']', 0xde: "'",
};

const MODIFIERS = {
  ctrl: new Set([0x11, 0xa2, 0xa3]),
  alt: new Set([0x12, 0xa4, 0xa5]),
  shift: new Set([0x10, 0xa0, 0xa1]),
  win: new Set([0x5b, 0x5c]),
};
const MOD_LABELS = { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', win: 'Win' };
const MOD_BITS = { ctrl: 1, alt: 2, shift: 4, win: 8 };

function modifierOf(vk) {
  for (const [name, set] of Object.entries(MODIFIERS)) if (set.has(vk)) return name;
  return null;
}

function keyName(vk) {
  if (NAMES[vk]) return NAMES[vk];
  if (vk >= 0x30 && vk <= 0x39) return String.fromCharCode(vk);
  if (vk >= 0x41 && vk <= 0x5a) return String.fromCharCode(vk);
  if (vk >= 0x60 && vk <= 0x69) return `Num ${vk - 0x60}`;
  if (vk >= 0x70 && vk <= 0x87) return `F${vk - 0x6f}`;
  const mod = modifierOf(vk);
  if (mod) return MOD_LABELS[mod];
  return null;
}

// Keys that never spell out what is being typed, so they are shown even when
// only shortcuts are: Esc, Enter, Tab, the arrows, F1-F24 and the like.
function isCommandKey(vk) {
  if (vk >= 0x70 && vk <= 0x87) return true;
  if (vk >= 0x21 && vk <= 0x28) return true;
  return [0x08, 0x09, 0x0d, 0x13, 0x1b, 0x2c, 0x2d, 0x2e, 0x5d, 0xad, 0xae, 0xaf, 0xb0, 0xb1, 0xb3].includes(vk);
}

// Turns key events into the labels a recording shows. `mode`:
//   shortcuts  only combinations with Ctrl, Alt or Win, and command keys. Text
//              being typed - a password, say - is never shown.
//   all        every key.
// Held keys repeat while held; only the first press is shown.
function createKeyTracker(mode = 'shortcuts') {
  const held = new Set();
  let lone = null; // a modifier pressed with nothing else, yet

  function down(vk, mods = 0) {
    if (held.has(vk)) return null;
    held.add(vk);
    const mod = modifierOf(vk);
    if (mod) {
      lone = vk;
      return null;
    }
    lone = null;
    const name = keyName(vk);
    if (!name) return null;
    const active = Object.keys(MOD_BITS).filter((key) => mods & MOD_BITS[key]);
    const shortcut = active.some((key) => key !== 'shift');
    if (mode !== 'all' && !shortcut && !isCommandKey(vk)) return null;
    return [...active.map((key) => MOD_LABELS[key]), name].join(' + ');
  }

  // A modifier let go without any other key is shown on its own: Win opening
  // the Start menu. Ctrl, Alt and Shift alone only when every key is.
  function up(vk) {
    held.delete(vk);
    if (lone !== vk) return null;
    lone = null;
    const mod = modifierOf(vk);
    if (mod === 'win' || mode === 'all') return MOD_LABELS[mod];
    return null;
  }

  return { down, up };
}

/* -------------------------------------------------------------- clicks */

// Where a physical-pixel point falls in the recorded area, as fractions of its
// width and height; null outside it. `display` is the monitor in DIPs and
// `pixels` the same monitor in physical pixels; `rect` is the area, in DIPs.
function toArea(point, { rect, display, pixels }) {
  const sx = pixels.width / display.width;
  const sy = pixels.height / display.height;
  const left = pixels.x + (rect.x - display.x) * sx;
  const top = pixels.y + (rect.y - display.y) * sy;
  const x = (point.x - left) / (rect.width * sx);
  const y = (point.y - top) / (rect.height * sy);
  if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return null;
  return { x, y };
}

function parse(line) {
  const parts = String(line).trim().split(' ');
  if (parts[0] === 'ready') return { type: 'ready' };
  if (parts[0] === 'd' && parts.length === 4) {
    const x = Number(parts[2]);
    const y = Number(parts[3]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { type: 'click', button: parts[1], x, y };
  }
  if (parts[0] === 'k' && parts.length >= 2) return { type: 'keydown', vk: Number(parts[1]), mods: Number(parts[2] ?? 0) };
  if (parts[0] === 'K' && parts.length >= 2) return { type: 'keyup', vk: Number(parts[1]) };
  return null;
}

/* ------------------------------------------------------------- running */

// Starts the hooks and calls `onEvent` with each parsed event. Resolves to a
// handle with stop(), or null when the helper cannot be built or run.
async function start({ clicks = false, keys = false } = {}, onEvent = () => {}) {
  if (process.platform !== 'win32' || (!clicks && !keys)) return null;
  if (!helper.exists() && !(await helper.build())) return null;
  let proc;
  try {
    proc = spawn(helper.path(), [clicks && 'clicks', keys && 'keys'].filter(Boolean), {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
  } catch (err) {
    console.warn('[inputwatch] could not start', err.message);
    return null;
  }
  proc.on('error', (err) => console.warn('[inputwatch] helper failed', err.message));
  proc.stdin.on('error', () => {});
  let buffer = '';
  proc.stdout.on('data', (chunk) => {
    buffer += chunk.toString();
    let at;
    while ((at = buffer.indexOf('\n')) >= 0) {
      const event = parse(buffer.slice(0, at));
      buffer = buffer.slice(at + 1);
      if (event) onEvent(event);
    }
  });
  let stopped = false;
  return {
    stop() {
      if (stopped) return;
      stopped = true;
      proc.stdin.end();
      // Closing stdin ends it; this is only for one that is stuck.
      setTimeout(() => {
        if (proc.exitCode === null) proc.kill();
      }, 1500).unref?.();
    },
  };
}

module.exports = { start, parse, toArea, keyName, createKeyTracker, isCommandKey, SOURCE };

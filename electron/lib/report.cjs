// Bug reports, sent from inside the app to the developer's site, so nobody
// needs a GitHub account to say something went wrong.
//
// A report always carries a log: the Snapture version, Windows version, the
// displays and the end of main.log (see logger.cjs). A note and an email
// address are optional. The user's profile path, account name and computer
// name are replaced with placeholders before anything leaves the machine.
//
// Everything here runs in the main process; the report window only collects
// the text and shows the outcome (its CSP allows no remote requests).
const { app, BrowserWindow, screen } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const API = () => process.env.SNAPTURE_BUG_API || 'https://nvnx.dev/api/bug-report';
const LIMITS = { version: 40, message: 4000, log: 60000, contact: 200 };
const MAX_BODY = 100_000; // bytes, the server's limit
const TIMEOUT_MS = 20_000;
const LOG_MARK = '--- log ---\n';

// Counted the way the server counts: characters, not UTF-16 units.
const length = (text) => [...String(text ?? '')].length;

function tail(text, max) {
  const chars = [...text];
  return chars.length <= max ? text : chars.slice(chars.length - max).join('');
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Replaces what would identify this person or PC. Longest paths go first, so
// C:\Users\name\AppData is caught whole before C:\Users\name.
function scrub(text, env = process.env, home = os.homedir()) {
  let out = String(text ?? '');
  const homes = [...new Set([home, env.USERPROFILE].filter((h) => h && h.length > 3))].sort((a, b) => b.length - a.length);
  for (const h of homes) {
    // As written, with forward slashes, and doubled the way JSON escapes it.
    for (const form of new Set([h, h.replace(/\\/g, '/'), h.replace(/\\/g, '\\\\')])) {
      out = out.replace(new RegExp(escape(form), 'gi'), '<profile>');
    }
  }
  // Any other user folder, including the short NAME~1 spelling.
  out = out.replace(/(\busers(?:\\{1,2}|\/))[^\\/\r\n"'<>:]+/gi, '$1<user>');
  const names = [
    [env.USERNAME, '<user>'],
    ...homes.map((h) => [path.win32.basename(h), '<user>']),
    [env.COMPUTERNAME, '<computer>'],
    [env.USERDOMAIN, '<computer>'],
  ];
  for (const [name, placeholder] of names) {
    if (!name || name.length < 2) continue;
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escape(name)}(?![\\p{L}\\p{N}])`, 'giu'), placeholder);
  }
  return out;
}

function buildKind() {
  if (!app.isPackaged) return 'source';
  return process.env.PORTABLE_EXECUTABLE_FILE ? 'portable' : 'installed';
}

function windowsLine() {
  const release = os.release(); // e.g. 10.0.26200
  const build = Number(release.split('.')[2]) || 0;
  const name = build >= 22000 ? 'Windows 11' : release.startsWith('10.') ? 'Windows 10' : 'Windows';
  return `${name} (version ${release})`;
}

function displayLines() {
  try {
    const primary = screen.getPrimaryDisplay().id;
    const all = screen.getAllDisplays();
    return [
      `Displays: ${all.length}`,
      ...all.map((d, i) => {
        const px = (v) => Math.round(v * d.scaleFactor);
        return `  ${i + 1}: ${px(d.size.width)}x${px(d.size.height)} at ${Math.round(d.scaleFactor * 100)}%` +
          `${d.id === primary ? ' (primary)' : ''}`;
      }),
    ];
  } catch {
    return ['Displays: unknown'];
  }
}

// The newest log text, from main.log and, if that is short, the run before it.
function readLog(dir) {
  const read = (name) => {
    try {
      return fs.readFileSync(path.join(dir, name), 'utf8');
    } catch {
      return '';
    }
  };
  let text = read('main.log');
  if (length(text) < LIMITS.log) {
    const older = read('main.old.log');
    if (older) text = `${older}${text ? `\n--- current run ---\n${text}` : ''}`;
  }
  return text;
}

function buildLog({ logDir = app.getPath('logs'), env = process.env, home = os.homedir() } = {}) {
  const head = [
    `Snapture ${app.getVersion()} (${buildKind()})`,
    windowsLine(),
    `Electron ${process.versions.electron ?? '?'}`,
    ...displayLines(),
    '',
    LOG_MARK,
  ].join('\n');
  // Scrubbed before trimming, so a cut can never leave half a name behind.
  const entries = scrub(readLog(logDir), env, home).trim() || 'no errors logged';
  return head + tail(entries, LIMITS.log - length(head));
}

// The JSON to send. If it is over the server's size limit, the oldest log
// text goes first; the header and the user's own words are always kept.
function buildBody({ message = '', contact = '', log = '' } = {}) {
  let current = log;
  for (;;) {
    const body = JSON.stringify({
      app: 'Snapture',
      version: [...app.getVersion()].slice(0, LIMITS.version).join(''),
      message,
      log: current,
      contact,
    });
    const size = Buffer.byteLength(body, 'utf8');
    if (size <= MAX_BODY || !current) return body;
    // JSON escaping makes a character at most 6 bytes, so this never cuts too much.
    const cut = Math.max(1, Math.ceil((size - MAX_BODY) / 6));
    const at = current.indexOf(LOG_MARK);
    if (at >= 0 && current.length > at + LOG_MARK.length + cut) {
      const start = at + LOG_MARK.length;
      current = current.slice(0, start) + current.slice(start + cut);
    } else {
      current = current.slice(cut);
    }
  }
}

// Which of the user's fields is too long, if any, as text to show them.
function tooLong({ message = '', contact = '' } = {}) {
  if (length(message) > LIMITS.message) return `The note is too long (limit ${LIMITS.message} characters).`;
  if (length(contact) > LIMITS.contact) return `The email is too long (limit ${LIMITS.contact} characters).`;
  return null;
}

// Sends one report. Resolves { ok: true } or { ok: false, error, kind }, where
// kind is 'limit' for a field that is too long (shown as a note, not a failure).
async function send(input = {}, { fetchImpl, logOptions } = {}) {
  const message = String(input.message ?? '').trim();
  const contact = String(input.contact ?? '').trim();
  const limit = tooLong({ message, contact });
  if (limit) return { ok: false, kind: 'limit', error: limit };

  let body;
  try {
    body = buildBody({ message, contact, log: buildLog(logOptions) });
  } catch (err) {
    console.error('[report] could not build the report', err?.message ?? err);
    return { ok: false, kind: 'error', error: 'Something went wrong while preparing the report.' };
  }

  const doFetch = fetchImpl ?? require('electron').net?.fetch ?? fetch;
  let response;
  try {
    response = await doFetch(API(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': `Snapture/${app.getVersion()}` },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    console.warn('[report] could not reach the server', err?.message ?? err);
    return { ok: false, kind: 'network', error: "Couldn't reach the server. Check your internet connection." };
  }

  let reply = null;
  try {
    reply = await response.json();
  } catch {
    /* not JSON, handled below */
  }
  if (response.status === 201 && reply?.ok === true) {
    console.log('[report] bug report sent');
    return { ok: true };
  }
  const text = typeof reply?.error === 'string' && reply.error.trim() ? reply.error.trim().slice(0, 300) : null;
  console.warn(`[report] the server refused the report (${response.status})`);
  return {
    ok: false,
    kind: 'server',
    error: text ?? (response.ok ? "The server didn't confirm that it received the report." : `The server couldn't take the report (error ${response.status}).`),
  };
}

// What the window says about where the report goes.
function info() {
  let host = 'the developer';
  try {
    host = new URL(API()).host;
  } catch {
    /* keep the generic name */
  }
  return { host, limits: { message: LIMITS.message, contact: LIMITS.contact } };
}

/* ------------------------------------------------------------- the window */

let win = null;

function open() {
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    return win;
  }
  const windows = require('./windows.cjs');
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const width = 380;
  const height = 400;
  const area = display.workArea;
  win = new BrowserWindow({
    width,
    height,
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - height) / 2),
    show: false,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    backgroundColor: '#16181c',
    title: 'Report a bug',
    icon: path.join(__dirname, '..', 'icon.png'),
    webPreferences: windows.baseWebPreferences(),
  });
  windows.attachLogging(win, 'report');
  win.loadURL(windows.pageURL('report'));
  win.once('ready-to-show', () => {
    if (!win || win.isDestroyed()) return;
    win.show();
    win.focus();
  });
  win.on('closed', () => {
    win = null;
  });
  return win;
}

module.exports = { open, send, info, scrub, buildLog, buildBody, tooLong, LIMITS, MAX_BODY };

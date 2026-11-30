// A log file, so a packaged build is not a black box. Everything the app
// already says through console.* (its own messages, and the renderer errors
// windows.cjs forwards) is also appended to %APPDATA%\Snapture\logs\main.log.
// Crashes are caught three ways:
//   - an exception or rejection nobody handled in the main process is written
//     out with its stack, synchronously, before anything else can go wrong
//   - a renderer or helper process that dies is logged with its reason
//   - a native crash leaves a minidump in the crash dumps folder, kept on this
//     machine only (nothing is uploaded anywhere)
// Started before anything else in main.cjs, so it sees the whole run.
const { app, crashReporter, dialog } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const util = require('node:util');

// One previous run's worth is kept as main.old.log.
const MAX_BYTES = 2 * 1024 * 1024;

let file = null;
let stream = null;

const logDir = () => app.getPath('logs');
const logFile = () => file;

function stamp() {
  return new Date().toISOString();
}

function line(level, args) {
  const text = util.formatWithOptions({ depth: 4, breakLength: Infinity }, ...args);
  return `${stamp()} ${level.padEnd(5)} ${text}\n`;
}

function open() {
  try {
    const dir = logDir();
    fs.mkdirSync(dir, { recursive: true });
    file = path.join(dir, 'main.log');
    try {
      if (fs.statSync(file).size > MAX_BYTES) fs.renameSync(file, path.join(dir, 'main.old.log'));
    } catch {
      /* no log yet */
    }
    stream = fs.createWriteStream(file, { flags: 'a' });
    stream.on('error', () => {
      stream = null;
    });
  } catch {
    stream = null;
  }
}

// For the moment the process may be about to go: no buffering in between.
function writeNow(level, args) {
  if (!file) return;
  try {
    fs.appendFileSync(file, line(level, args));
  } catch {
    /* nowhere left to say it */
  }
}

function patchConsole() {
  for (const [method, level] of [
    ['log', 'info'],
    ['info', 'info'],
    ['warn', 'warn'],
    ['error', 'error'],
  ]) {
    const original = console[method].bind(console);
    console[method] = (...args) => {
      original(...args);
      stream?.write(line(level, args));
    };
  }
}

let shownFatal = false;

function fatal(kind, err) {
  writeNow('fatal', [`${kind}:`, err?.stack ?? err]);
  // Said once per run: a loop of the same failure must not bury the desktop
  // in dialogs. The app keeps running, as Electron's own handler would.
  if (shownFatal || !app.isReady()) return;
  shownFatal = true;
  dialog.showErrorBox(
    'Snapture ran into a problem',
    `${err?.message ?? err}\n\nThe details were saved to:\n${file ?? logDir()}\n\n` +
      "To tell the developer, use Report a bug in Settings > General or the tray's Help menu.",
  );
}

function start() {
  open();
  patchConsole();

  // Minidumps only, kept locally, beside the log so one folder is the whole
  // report. Needs to start before the app is ready.
  try {
    app.setPath('crashDumps', path.join(logDir(), 'crashes'));
    crashReporter.start({ uploadToServer: false, compress: true });
  } catch (err) {
    writeNow('warn', ['[crash] crash reporter did not start', err?.message ?? err]);
  }

  process.on('uncaughtException', (err) => fatal('uncaught exception', err));
  process.on('unhandledRejection', (reason) => writeNow('error', ['unhandled rejection:', reason?.stack ?? reason]));

  app.on('render-process-gone', (_event, contents, details) => {
    let page = '?';
    try {
      page = contents.getURL().split('/').slice(-2, -1)[0] || page;
    } catch {
      /* already gone */
    }
    console.error(`[crash] renderer (${page}) gone: ${details.reason}, exit code ${details.exitCode}`);
  });
  app.on('child-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit') return;
    console.error(`[crash] ${details.type} process gone: ${details.reason}, exit code ${details.exitCode}`);
  });

  console.log(
    `[app] Snapture ${app.getVersion()} starting (Electron ${process.versions.electron}, ` +
      `Windows ${process.getSystemVersion?.() ?? '?'}, ${app.isPackaged ? 'packaged' : 'dev'})`,
  );
}

// The folder a bug report needs: the log and any crash dumps.
function openFolder() {
  const { shell } = require('electron');
  return shell.openPath(logDir());
}

module.exports = { start, logDir, logFile, openFolder };

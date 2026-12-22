// Updates, from the project's GitHub Releases (the `publish` block in
// package.json says which repository).
//
// The installed build (NSIS) downloads a new version in the background and
// installs it the next time the app quits, or straight away if the user picks
// "Restart now". The portable exe cannot replace itself, so it only says that a
// new version is out and offers the download page.
//
// Only a packaged build checks: a dev run has no release to compare against.
const { app, dialog, shell } = require('electron');
const settings = require('./settings.cjs');

const FIRST_CHECK_MS = 15_000;
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

// Set by electron-builder's portable launcher to the exe the user ran.
const portable = () => !!process.env.PORTABLE_EXECUTABLE_FILE;

let updater = null;
let timer = null;
let state = 'idle'; // idle | checking | downloading | ready | error
let available = null; // the version on offer
let onChange = () => {};

// Matches the `publish` block in package.json, which is what electron-updater
// itself reads (packaged as app-update.yml).
const REPO = 'Nvnx/Snapture';
const releasesPage = () => `https://github.com/${REPO}/releases/latest`;

function set(next, version = available) {
  state = next;
  available = version;
  onChange();
}

function load() {
  if (updater) return updater;
  if (!app.isPackaged) return null;
  try {
    ({ autoUpdater: updater } = require('electron-updater'));
  } catch (err) {
    console.warn('[update] electron-updater is not available', err.message);
    return null;
  }
  updater.logger = {
    info: (...args) => console.log('[update]', ...args),
    warn: (...args) => console.warn('[update]', ...args),
    error: (...args) => console.error('[update]', ...args),
    debug: () => {},
  };
  // The portable exe is not built with an app-update.yml, so it is told where
  // to look. It only ever reads which version is newest.
  if (portable()) {
    const [owner, repo] = REPO.split('/');
    updater.setFeedURL({ provider: 'github', owner, repo });
  }
  updater.autoDownload = !portable();
  updater.autoInstallOnAppQuit = true;
  // Every build, beta included, follows stable releases from main only:
  // GitHub's "latest release" skips pre-releases. A beta install moves on once
  // a stable version newer than it is out, and is never downgraded.
  // (electron-updater turns this on by itself for a -beta version.)
  updater.allowPrerelease = false;
  updater.allowDowngrade = false;

  updater.on('checking-for-update', () => set('checking'));
  updater.on('update-not-available', () => set('idle', null));
  updater.on('update-available', (info) => {
    set(portable() ? 'idle' : 'downloading', info.version);
    if (portable()) offerDownload(info.version);
  });
  updater.on('update-downloaded', (info) => {
    set('ready', info.version);
    offerRestart(info.version);
  });
  updater.on('error', (err) => {
    console.error('[update] failed', err?.message ?? err);
    set('error');
  });
  return updater;
}

let offered = null;

async function offerRestart(version) {
  if (offered === version) return;
  offered = version;
  const { response } = await dialog.showMessageBox({
    type: 'info',
    title: 'Snapture',
    message: `Snapture ${version} is ready to install`,
    detail: 'Restart now to use it, or it installs by itself the next time Snapture quits.',
    buttons: ['Restart now', 'Later'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (response === 0) installNow();
}

async function offerDownload(version) {
  if (offered === version) return;
  offered = version;
  const page = releasesPage();
  const { response } = await dialog.showMessageBox({
    type: 'info',
    title: 'Snapture',
    message: `Snapture ${version} is out`,
    detail: 'This is the portable version, which cannot update itself. Download the new one to replace it.',
    buttons: page ? ['Open download page', 'Later'] : ['OK'],
    defaultId: 0,
    cancelId: page ? 1 : 0,
    noLink: true,
  });
  if (page && response === 0) shell.openExternal(page);
}

// Quits and installs. The before-quit handler in main.cjs still lets pending
// capture writes finish first.
function installNow() {
  if (state !== 'ready' || !updater) return;
  setImmediate(() => updater.quitAndInstall(false, true));
}

// `manual` is a check the user asked for, which always says how it went.
async function check({ manual = false } = {}) {
  const u = load();
  if (!u) {
    if (manual) {
      dialog.showMessageBox({
        type: 'info',
        title: 'Snapture',
        message: 'Updates are only checked in a released build.',
        detail: 'This copy was built from source. Pull the latest code and build it again to update.',
        noLink: true,
      });
    }
    return null;
  }
  if (state === 'ready') {
    if (manual) offerRestart(available);
    return available;
  }
  if (manual) offered = null;
  try {
    const result = await u.checkForUpdates();
    const version = result?.isUpdateAvailable ? result.updateInfo?.version : null;
    if (manual && !version) {
      dialog.showMessageBox({
        type: 'info',
        title: 'Snapture',
        message: 'Snapture is up to date',
        detail: `You have version ${app.getVersion()}.`,
        noLink: true,
      });
    }
    return version;
  } catch (err) {
    if (manual) {
      dialog.showMessageBox({
        type: 'warning',
        title: 'Snapture',
        message: 'Could not check for updates',
        detail: String(err?.message ?? err).split('\n')[0],
        noLink: true,
      });
    }
    return null;
  }
}

function start({ changed } = {}) {
  if (changed) onChange = changed;
  if (!app.isPackaged) return;
  const auto = () => settings.load().general.checkForUpdates !== false;
  setTimeout(() => {
    if (auto()) check();
  }, FIRST_CHECK_MS);
  timer = setInterval(() => {
    if (auto()) check();
  }, CHECK_EVERY_MS);
  timer.unref?.();
}

module.exports = {
  start,
  check,
  installNow,
  status: () => ({ state, version: available, portable: portable(), enabled: app.isPackaged }),
  releasesPage,
};

const { BrowserWindow, nativeTheme, systemPreferences } = require('electron');
const settings = require('./settings.cjs');

const FALLBACK = '#4cc2ff';

// systemPreferences.getAccentColor() hands back RGBA hex with no leading hash,
// e.g. "A94DC1FF" for the purple in Windows personalisation settings.
function systemAccent() {
  if (process.platform !== 'win32') return null;
  try {
    const raw = systemPreferences.getAccentColor();
    if (!raw) return null;
    const hex = raw.replace('#', '').slice(0, 6);
    return /^[0-9a-f]{6}$/i.test(hex) ? `#${hex.toUpperCase()}` : null;
  } catch {
    return null;
  }
}

function accent() {
  const cfg = settings.load().appearance ?? {};
  if (cfg.useSystemAccent === false) return cfg.accentColor || FALLBACK;
  return systemAccent() ?? cfg.accentColor ?? FALLBACK;
}

function payload() {
  return {
    accent: accent(),
    systemAccent: systemAccent(),
    dark: nativeTheme.shouldUseDarkColors,
  };
}

function broadcast() {
  const data = payload();
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('theme:changed', data);
  }
}

function watch() {
  if (process.platform === 'win32') {
    try {
      systemPreferences.on('accent-color-changed', broadcast);
    } catch {
      /* older Electron builds may not emit it */
    }
  }
  nativeTheme.on('updated', broadcast);
}

module.exports = { accent, systemAccent, payload, broadcast, watch };

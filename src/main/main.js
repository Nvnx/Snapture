import { icon } from '../shared/icons.js';
import { followSystemAccent } from '../shared/accent.js';

const el = (id) => document.getElementById(id);
const grid = el('grid');
const empty = el('empty');
const settingsPanel = el('tab-settings');

let settings = null;

init();

async function init() {
  followSystemAccent();
  paintChrome();
  wireTabs();
  wireCaptureButtons();

  settings = await window.nano.settings.get();
  paintHotkeyHints();
  renderSettings();
  await reportHotkeyProblems();
  await refreshHistory();

  el('version').textContent = `v${await window.nano.app.version()}`;
  window.nano.history.onChanged(refreshHistory);
  window.nano.settings.onChanged((next) => {
    settings = next;
    paintHotkeyHints();
    reportHotkeyProblems();
  });
}

function paintChrome() {
  el('win-min').innerHTML = icon('minimize', 14);
  el('win-max').innerHTML = icon('maximize', 13);
  el('win-close').innerHTML = icon('close', 14);
  el('win-min').onclick = () => window.nano.window.minimize();
  el('win-max').onclick = () => window.nano.window.maximize();
  el('win-close').onclick = () => window.nano.window.close();

  el('open-folder').innerHTML = `${icon('folder', 14)}<span>Open folder</span>`;
  el('open-folder').onclick = () => window.nano.settings.openFolder();
  el('clear-history').innerHTML = `${icon('trash', 14)}<span>Clear list</span>`;
  el('clear-history').onclick = async () => {
    await window.nano.history.clear();
    refreshHistory();
  };

  const glyphs = { region: 'region', fullscreen: 'fullscreen', activeWindow: 'window', lastRegion: 'repeat' };
  for (const button of document.querySelectorAll('.capture-btn')) {
    button.querySelector('.glyph').innerHTML = icon(glyphs[button.dataset.capture], 22);
  }
  empty.querySelector('.empty-glyph').innerHTML = icon('image', 46);
}

function wireTabs() {
  for (const button of document.querySelectorAll('[data-tab]')) {
    button.addEventListener('click', () => {
      for (const other of document.querySelectorAll('[data-tab]')) {
        other.classList.toggle('active', other === button);
      }
      el('tab-history').hidden = button.dataset.tab !== 'history';
      el('tab-settings').hidden = button.dataset.tab !== 'settings';
    });
  }
}

function wireCaptureButtons() {
  for (const button of document.querySelectorAll('.capture-btn')) {
    button.addEventListener('click', () => {
      const kind = button.dataset.capture;
      window.nano.window.hide();
      setTimeout(() => window.nano.capture[kind](), 120);
    });
  }
}

function paintHotkeyHints() {
  for (const span of document.querySelectorAll('.hk')) {
    span.textContent = settings?.hotkeys?.[span.dataset.hk] ?? '';
  }
}

async function describeAccent() {
  const hint = el('a-accent-hint');
  if (!hint) return;
  const theme = await window.nano.theme.get();
  hint.textContent = settings.appearance.useSystemAccent
    ? theme.systemAccent
      ? `Following Windows: ${theme.systemAccent}`
      : 'Windows did not report an accent colour; using the fallback.'
    : 'Using the colour chosen here.';
}

// Windows hands out global hotkeys first-come-first-served; a bare PrintScreen
// is usually already claimed by the built-in Snipping Tool shortcut.
async function reportHotkeyProblems() {
  const failed = await window.nano.settings.failedHotkeys();
  const note = el('hotkey-status');
  const banner = el('status');
  if (!failed?.length) {
    if (note) note.textContent = '';
    return;
  }
  const owner = failed.includes('PrintScreen') ? await window.nano.system.printScreenOwner() : null;
  const message = owner?.claimed
    ? `Windows is holding the PrintScreen key for the built-in Snipping Tool.`
    : `Windows refused ${failed.join(', ')} - another app already owns it. Pick another key below.`;
  if (note) {
    note.textContent = message;
    const fix = el('fix-printscreen');
    if (fix) fix.hidden = !owner?.claimed;
  }
  if (banner) banner.textContent = `Hotkey unavailable: ${failed.join(', ')}`;
  for (const span of document.querySelectorAll('.hk')) {
    span.style.color = failed.includes(span.textContent) ? 'var(--danger)' : '';
  }
}

/* -------------------------------------------------------------- history */

async function refreshHistory() {
  const items = await window.nano.history.list();
  empty.hidden = items.length > 0;
  grid.hidden = items.length === 0;
  el('status').textContent = items.length ? `${items.length} capture${items.length === 1 ? '' : 's'}` : 'Ready';
  reportHotkeyProblems();

  grid.innerHTML = items
    .map(
      (item) => `
      <article class="card" data-id="${item.id}">
        <img class="thumb" src="${item.thumbnail}" alt="" />
        <div class="info">
          <span class="name" title="${escapeHtml(item.filePath ?? 'Clipboard only')}">${escapeHtml(baseName(item.filePath))}</span>
          <span class="sub">${item.width} x ${item.height} &middot; ${formatDate(item.date)}</span>
        </div>
        <div class="row">
          <button data-act="copy" title="Copy image">${icon('copy', 15)}</button>
          <button data-act="edit" title="Open in editor">${icon('edit', 15)}</button>
          <button data-act="reveal" title="Show in folder">${icon('folder', 15)}</button>
          <button data-act="delete" class="danger" title="Delete file">${icon('trash', 15)}</button>
        </div>
      </article>`,
    )
    .join('');
}

grid.addEventListener('click', async (event) => {
  const card = event.target.closest('.card');
  if (!card) return;
  const id = card.dataset.id;
  const act = event.target.closest('[data-act]')?.dataset.act;

  if (!act) {
    if (event.target.classList.contains('thumb')) window.nano.history.open(id);
    return;
  }
  if (act === 'copy') {
    await window.nano.history.copy(id);
    el('status').textContent = 'Copied to clipboard';
  }
  if (act === 'edit') await window.nano.history.edit(id);
  if (act === 'reveal') await window.nano.history.reveal(id);
  if (act === 'delete') {
    await window.nano.history.remove(id, true);
    refreshHistory();
  }
});

const baseName = (filePath) => (filePath ? filePath.split(/[\\/]/).pop() : 'Clipboard only');

function formatDate(ms) {
  const date = new Date(ms);
  const today = new Date();
  const sameDay = date.toDateString() === today.toDateString();
  return sameDay
    ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/* ------------------------------------------------------------- settings */

const HOTKEY_LABELS = {
  captureRegion: 'Capture region',
  captureFullscreen: 'Capture entire screen',
  captureActiveWindow: 'Capture active window',
  captureLastRegion: 'Capture last region',
};

function renderSettings() {
  const s = settings;
  settingsPanel.innerHTML = `
    <div class="settings">
      <section class="group">
        <h3>Capture</h3>
        ${field('Save folder', `
          <input type="text" id="save-folder" value="${escapeHtml(s.saveFolder)}" readonly />
          <button class="btn" id="pick-folder">Browse</button>`)}
        ${field('File name pattern', `
          <input type="text" id="pattern" value="${escapeHtml(s.fileNamePattern)}" />`)}
        ${field('', `<span class="pattern-help">%Y %M %D year/month/day &middot; %h %m %s time &middot; %ms &middot; %width %height &middot; %rn random &middot; %un user</span>`)}
        ${field('Image format', `
          <select id="format">
            <option value="png"${s.imageFormat === 'png' ? ' selected' : ''}>PNG (lossless)</option>
            <option value="jpg"${s.imageFormat === 'jpg' ? ' selected' : ''}>JPEG</option>
          </select>
          <span class="hint">JPEG quality</span>
          <input type="number" id="quality" min="10" max="100" value="${s.jpegQuality}" style="width:70px" />`)}
      </section>

      <section class="group">
        <h3>After capture</h3>
        ${checkbox('copy-clip', 'Copy image to clipboard straight away', s.afterCapture.copyToClipboard)}
        ${checkbox('save-file', 'Save image to file straight away', s.afterCapture.saveToFile)}
        ${checkbox('open-editor', 'Always open the annotation editor, not just when the edit button is used', s.afterCapture.openEditor)}
        ${checkbox('notify', 'Show a confirmation card', s.afterCapture.showNotification)}
        ${checkbox('sound', 'Play a sound', s.afterCapture.playSound)}
      </section>

      <section class="group">
        <h3>Region selector</h3>
        ${checkbox('r-magnifier', 'Show pixel magnifier', s.region.showMagnifier)}
        ${checkbox('r-crosshair', 'Show crosshair guides', s.region.showCrosshair)}
        ${checkbox('r-info', 'Show position, size and colour readout', s.region.showInfo)}
        ${checkbox('r-windows', 'Detect windows under the cursor', s.region.detectWindows)}
        ${checkbox('r-confirm', 'Capture as soon as the mouse is released', s.region.confirmOnRelease)}
        ${field('Dim strength', `
          <input type="range" id="r-dim" min="0" max="0.85" step="0.05" value="${s.region.dimOpacity}" />
          <span class="hint" id="r-dim-value">${Math.round(s.region.dimOpacity * 100)}%</span>`)}
      </section>

      <section class="group">
        <h3>Appearance</h3>
        ${checkbox('a-system', 'Use the Windows accent colour', s.appearance.useSystemAccent)}
        ${field('Accent colour', `
          <input type="color" id="a-accent" value="${s.appearance.accentColor}" ${s.appearance.useSystemAccent ? 'disabled' : ''} />
          <span class="hint" id="a-accent-hint"></span>`)}
      </section>

      <section class="group">
        <h3>Hotkeys</h3>
        ${Object.entries(HOTKEY_LABELS)
          .map(
            ([key, label]) =>
              field(
                label,
                `<input type="text" class="hotkey-input" data-hotkey="${key}" value="${escapeHtml(s.hotkeys[key])}" readonly />
                 <button class="btn ghost" data-clear-hotkey="${key}">Clear</button>`,
              ),
          )
          .join('')}
        <p class="hint" id="hotkey-status"></p>
        <div class="field" id="fix-printscreen-row">
          <label>PrintScreen key</label>
          <div class="control">
            <button class="btn" id="fix-printscreen" hidden>Open Windows keyboard settings</button>
            <span class="hint">Turn off "Use the Print screen key to open screen capture", then restart NanoCapture.</span>
          </div>
        </div>
      </section>

      <section class="group">
        <h3>General</h3>
        ${checkbox('g-startup', 'Start with Windows', s.general.launchOnStartup)}
        ${checkbox('g-minimized', 'Start minimised to tray', s.general.startMinimized)}
        ${checkbox('g-tray', 'Close button hides to tray', s.general.closeToTray)}
        ${field('History limit', `<input type="number" id="g-limit" min="10" max="2000" value="${s.general.historyLimit}" style="width:90px" />`)}
        <div class="field">
          <label>Reset</label>
          <div class="control">
            <button class="btn danger" id="reset-settings">Restore defaults</button>
            <button class="btn ghost" id="quit-app">Quit NanoCapture</button>
          </div>
        </div>
      </section>
    </div>`;

  wireSettings();
}

function field(label, control) {
  return `<div class="field"><label>${label}</label><div class="control">${control}</div></div>`;
}

function checkbox(id, label, checked) {
  return `<div class="field"><label>${label}</label><div class="control">
    <input type="checkbox" id="${id}" ${checked ? 'checked' : ''} /></div></div>`;
}

async function patch(partial) {
  const result = await window.nano.settings.set(partial);
  settings = result.settings;
  paintHotkeyHints();
  return result;
}

function wireSettings() {
  el('pick-folder').onclick = async () => {
    const folder = await window.nano.settings.chooseFolder();
    if (folder) {
      settings.saveFolder = folder;
      el('save-folder').value = folder;
    }
  };
  el('pattern').onchange = (event) => patch({ fileNamePattern: event.target.value });
  el('format').onchange = (event) => patch({ imageFormat: event.target.value });
  el('quality').onchange = (event) => patch({ jpegQuality: Number(event.target.value) });

  bindCheck('open-editor', (value) => patch({ afterCapture: { openEditor: value } }));
  bindCheck('copy-clip', (value) => patch({ afterCapture: { copyToClipboard: value } }));
  bindCheck('save-file', (value) => patch({ afterCapture: { saveToFile: value } }));
  bindCheck('notify', (value) => patch({ afterCapture: { showNotification: value } }));
  bindCheck('sound', (value) => patch({ afterCapture: { playSound: value } }));

  bindCheck('r-magnifier', (value) => patch({ region: { showMagnifier: value } }));
  bindCheck('r-crosshair', (value) => patch({ region: { showCrosshair: value } }));
  bindCheck('r-info', (value) => patch({ region: { showInfo: value } }));
  bindCheck('r-windows', (value) => patch({ region: { detectWindows: value } }));
  bindCheck('r-confirm', (value) => patch({ region: { confirmOnRelease: value } }));
  el('r-dim').oninput = (event) => {
    el('r-dim-value').textContent = `${Math.round(event.target.value * 100)}%`;
  };
  el('r-dim').onchange = (event) => patch({ region: { dimOpacity: Number(event.target.value) } });
  bindCheck('a-system', async (value) => {
    await patch({ appearance: { useSystemAccent: value } });
    el('a-accent').disabled = value;
    describeAccent();
  });
  el('a-accent').onchange = (event) => patch({ appearance: { accentColor: event.target.value } });
  describeAccent();

  bindCheck('g-startup', (value) => patch({ general: { launchOnStartup: value } }));
  bindCheck('g-minimized', (value) => patch({ general: { startMinimized: value } }));
  bindCheck('g-tray', (value) => patch({ general: { closeToTray: value } }));
  el('g-limit').onchange = (event) => patch({ general: { historyLimit: Number(event.target.value) } });

  el('reset-settings').onclick = async () => {
    const result = await window.nano.settings.reset();
    settings = result.settings;
    paintHotkeyHints();
    renderSettings();
  };
  el('quit-app').onclick = () => window.nano.app.quit();
  const fix = el('fix-printscreen');
  if (fix) fix.onclick = () => window.nano.system.openPrintScreenSettings();

  wireHotkeyInputs();
}

function bindCheck(id, handler) {
  const input = el(id);
  if (input) input.onchange = (event) => handler(event.target.checked);
}

/* --------------------------------------------------------- hotkey capture */

const MODIFIER_KEYS = new Set(['Control', 'Alt', 'Shift', 'Meta']);

function wireHotkeyInputs() {
  for (const input of settingsPanel.querySelectorAll('.hotkey-input')) {
    input.addEventListener('focus', () => {
      input.classList.add('listening');
      input.value = 'Press keys...';
    });
    input.addEventListener('blur', () => {
      input.classList.remove('listening');
      input.value = settings.hotkeys[input.dataset.hotkey] ?? '';
    });
    input.addEventListener('keydown', async (event) => {
      event.preventDefault();
      if (event.key === 'Escape') return input.blur();
      if (MODIFIER_KEYS.has(event.key)) return;
      const accelerator = acceleratorFrom(event);
      if (!accelerator) return;
      const result = await patch({ hotkeys: { [input.dataset.hotkey]: accelerator } });
      input.value = accelerator;
      input.blur();
      el('hotkey-status').textContent = result.failedHotkeys?.includes(accelerator)
        ? `Windows would not give us ${accelerator} - it is probably taken by another app.`
        : '';
    });
  }

  for (const button of settingsPanel.querySelectorAll('[data-clear-hotkey]')) {
    button.onclick = async () => {
      const key = button.dataset.clearHotkey;
      await patch({ hotkeys: { [key]: '' } });
      const input = settingsPanel.querySelector(`[data-hotkey="${key}"]`);
      if (input) input.value = '';
    };
  }
}

// Turns a keyboard event into an Electron accelerator string.
function acceleratorFrom(event) {
  const parts = [];
  if (event.ctrlKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  if (event.metaKey) parts.push('Super');

  const named = {
    ' ': 'Space',
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
    PrintScreen: 'PrintScreen',
    Insert: 'Insert',
    Delete: 'Delete',
    Home: 'Home',
    End: 'End',
    PageUp: 'PageUp',
    PageDown: 'PageDown',
    Escape: 'Esc',
    Enter: 'Return',
    Tab: 'Tab',
    Backspace: 'Backspace',
  };
  const key = named[event.key] ?? (event.key.length === 1 ? event.key.toUpperCase() : event.key);
  if (!key) return null;
  parts.push(key);
  return parts.join('+');
}

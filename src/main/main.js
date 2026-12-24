import { icon } from '../shared/icons.js';
import { followSystemAccent } from '../shared/accent.js';

const el = (id) => document.getElementById(id);
const grid = el('grid');
const empty = el('empty');
const settingsPanel = el('view-settings');

let settings = null;
let items = [];

// The settings share one entry in the sidebar. A row of tabs across the top
// picks a tab; Capture, which holds the most, is split again by a second row.
const TABS = {
  capture: { label: 'Capture', icon: 'region' },
  files: { label: 'Files', icon: 'save' },
  hotkeys: { label: 'Hotkeys', icon: 'keyboard' },
  general: { label: 'General', icon: 'sliders' },
};
// Each page of settings, and the tab it sits under.
const SECTIONS = {
  'capture-after': {
    tab: 'capture',
    label: 'After capture',
    icon: 'bolt',
    blurb: 'What happens the moment a capture is taken: where it goes, and what you see.',
  },
  'capture-select': {
    tab: 'capture',
    label: 'Selecting',
    icon: 'crop',
    blurb: 'The overlay you draw a selection on, and the timed capture countdown.',
  },
  'capture-record': {
    tab: 'capture',
    label: 'Recording',
    icon: 'record',
    blurb: 'Video and GIF recordings of an area of the screen. Nothing extra to install.',
  },
  files: { tab: 'files', label: 'Files', icon: 'save', blurb: 'Where captures are saved, what they are called, and in which format.' },
  hotkeys: { tab: 'hotkeys', label: 'Hotkeys', icon: 'keyboard', blurb: 'Click a shortcut, then press the keys you want. Esc cancels.' },
  general: {
    tab: 'general',
    label: 'General',
    icon: 'sliders',
    blurb: 'Startup, the look of the app, the library, updates and help.',
  },
};
// The page each tab opens on: the one that was open there last.
const lastInTab = { capture: 'capture-after', files: 'files', hotkeys: 'hotkeys', general: 'general' };
// The two pages that show captures: all of them, and the ones kept for good.
const LIBRARY_VIEWS = {
  library: {
    title: 'Captures',
    emptyTitle: 'No captures yet',
    emptyHint: 'Press a hotkey, or pick a capture from the left.',
  },
  pinned: {
    title: 'Pinned',
    emptyTitle: 'Nothing pinned yet',
    emptyHint: 'Pin a capture to keep it here. Pinned captures are never dropped by the history limit.',
  },
};
let view = 'library';
// The settings tab that was open last, which is where Settings goes back to.
let section = 'capture-after';

init();

async function init() {
  followSystemAccent();
  paintChrome();
  wireNav();
  wireCaptureButtons();
  wireCaptureMenu();
  wireLibrary();

  settings = await window.snapture.settings.get();
  paintHotkeyHints();
  renderSettings();
  await reportHotkeyProblems();
  await refreshHistory();

  el('version').textContent = `Version ${await window.snapture.app.version()}`;
  // Rebuilding the grid means fetching every thumbnail again, so a window that
  // is minimised or hidden only notes that it is out of date and catches up
  // when it is next looked at.
  let stale = false;
  window.snapture.history.onChanged(() => {
    if (document.hidden) stale = true;
    else refreshHistory();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !stale) return;
    stale = false;
    refreshHistory();
  });
  // Text read out of captures in the background changes what a search finds
  // and nothing else, so the grid is only redrawn if one is being made.
  window.snapture.history.onIndexed(async () => {
    if (document.hidden) return (stale = true);
    items = await window.snapture.history.list();
    if (terms.length && !(view in SECTIONS)) renderLibrary();
  });
  window.snapture.settings.onChanged((next) => {
    settings = next;
    paintHotkeyHints();
    reportHotkeyProblems();
  });
}

function paintChrome() {
  el('win-min').innerHTML = icon('minimize', 14);
  el('win-close').innerHTML = icon('close', 14);
  el('win-min').onclick = () => window.snapture.window.minimize();
  el('win-max').onclick = () => window.snapture.window.maximize();
  el('win-close').onclick = () => window.snapture.window.close();
  const paintMax = (maximized) => {
    el('win-max').innerHTML = icon(maximized ? 'restore' : 'maximize', 13);
    el('win-max').title = maximized ? 'Restore' : 'Maximize';
  };
  paintMax(false);
  window.snapture.window.isMaximized().then(paintMax);
  window.snapture.window.onMaximizeChange(paintMax);

  document.querySelector('.notice-glyph').innerHTML = icon('alert', 16);
  document.querySelector('#open-folder .btn-glyph').innerHTML = icon('folder', 15);
  document.querySelector('#bulk-pin .btn-glyph').innerHTML = icon('pin', 15);
  document.querySelector('#bulk-delete .btn-glyph').innerHTML = icon('trash', 15);

  el('capture-more').innerHTML = icon('chevron', 14);
  document.querySelector('.search-glyph').innerHTML = icon('search', 14);

  const glyphs = {
    region: 'region',
    fullscreen: 'fullscreen',
    allMonitors: 'monitors',
    activeWindow: 'window',
    lastRegion: 'repeat',
    delayed: 'timer',
    record: 'record',
    scrolling: 'scroll',
  };
  for (const button of document.querySelectorAll('.capture-btn')) {
    button.querySelector('.glyph').innerHTML = icon(glyphs[button.dataset.capture], 16);
  }
  for (const glyph of document.querySelectorAll('[data-icon]')) {
    glyph.innerHTML = icon(glyph.dataset.icon, 16);
  }
}

// The settings tabs are drawn, and drawn again, long after this runs, so the
// clicks are caught on the way up rather than on each button.
function wireNav() {
  document.addEventListener('click', (event) => {
    const button = event.target.closest('[data-view]');
    if (button) showView(button.dataset.view);
  });
  el('notice-fix').onclick = () => showView('hotkeys');
}

function showView(id) {
  // The sidebar's one Settings entry opens whichever page was open last, and
  // a tab the page that was open last under it.
  if (id === 'settings') id = section;
  if (id in TABS) id = lastInTab[id];
  const moved = view !== id;
  view = id;
  const inSettings = id in SECTIONS;
  const tab = inSettings ? SECTIONS[id].tab : null;
  if (inSettings) {
    section = id;
    lastInTab[tab] = id;
  }
  for (const button of document.querySelectorAll('[data-view]')) {
    const target = button.dataset.view;
    button.classList.toggle('active', target === id || target === tab || (target === 'settings' && inSettings));
  }
  // The second row of tabs belongs to Capture alone.
  const subtabs = el('subtabs');
  if (subtabs) subtabs.hidden = tab !== 'capture';
  const library = el('view-library');
  if (moved) setSelecting(false);
  if (!inSettings) {
    renderLibrary();
    // Captures and Pinned are the same element, so going between them has to
    // ask for the entrance again; coming from settings un-hides it, which
    // already does.
    if (moved && !library.hidden) {
      library.style.animation = 'none';
      void library.offsetWidth;
      library.style.animation = '';
    }
  }
  library.hidden = inSettings;
  settingsPanel.hidden = !inSettings;
  for (const group of settingsPanel.querySelectorAll('.group')) {
    group.hidden = group.dataset.section !== id;
  }
  const scroller = settingsPanel.querySelector('.view-scroll');
  if (scroller) scroller.scrollTop = 0;
  paintNotice();
}

function wireCaptureButtons() {
  for (const button of document.querySelectorAll('.capture-btn')) {
    button.addEventListener('click', () => {
      setCaptureMenu(false);
      // The main process hides our windows and the overlay waits for the
      // desktop to repaint into its streams; doing anything here too would
      // only add to the wait.
      const kind = button.dataset.capture;
      if (kind === 'delayed') window.snapture.capture.delayed('region');
      else window.snapture.capture[kind]();
    });
  }
}

// The other kinds of capture, behind the arrow on the New capture button.
function setCaptureMenu(open) {
  el('capture-menu').hidden = !open;
  el('capture-more').setAttribute('aria-expanded', String(open));
  el('capture-more').classList.toggle('open', open);
}

function wireCaptureMenu() {
  const menu = el('capture-menu');
  const more = el('capture-more');
  more.addEventListener('click', () => {
    setCaptureMenu(menu.hidden);
    if (!menu.hidden) menu.querySelector('button').focus();
  });
  // Anywhere else puts it away again.
  document.addEventListener('pointerdown', (event) => {
    if (!menu.hidden && !event.target.closest('.capture-split')) setCaptureMenu(false);
  });
  window.addEventListener('blur', () => setCaptureMenu(false));
  menu.addEventListener('keydown', (event) => {
    const entries = [...menu.querySelectorAll('button')];
    const at = entries.indexOf(document.activeElement);
    if (event.key === 'Escape') {
      setCaptureMenu(false);
      more.focus();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      entries[(at + step + entries.length) % entries.length].focus();
    }
  });
}

function paintHotkeyHints() {
  const delayed = el('delayed-label');
  if (delayed && settings) delayed.textContent = `Region in ${settings.delaySeconds}s`;
  for (const span of document.querySelectorAll('.hk')) {
    const key = settings?.hotkeys?.[span.dataset.hk] ?? '';
    // The sidebar is narrow; the tooltip spells the key out in full.
    span.textContent = key.replace('PrintScreen', 'PrtSc');
    const button = span.closest('.capture-btn');
    const label = button.dataset.title ?? button.querySelector('.label').textContent;
    button.title = key ? `${label} (${key})` : label;
  }
}

let snackTimer = null;

// A word of confirmation that goes away by itself.
function snack(text) {
  const node = el('snack');
  node.textContent = text;
  // Hidden and shown again so the entrance plays even when one is still up.
  node.hidden = true;
  void node.offsetWidth;
  node.hidden = false;
  clearTimeout(snackTimer);
  snackTimer = setTimeout(() => (node.hidden = true), 1800);
}

async function describeAccent() {
  const hint = el('a-accent-hint');
  if (!hint) return;
  const theme = await window.snapture.theme.get();
  hint.textContent = settings.appearance.useSystemAccent
    ? theme.systemAccent
      ? `Following Windows: ${theme.systemAccent}`
      : 'Windows did not report an accent colour; using the fallback.'
    : 'Using the colour chosen here.';
}

let failedHotkeys = [];

// The banner says there is a problem; the Hotkeys page explains it, so the
// banner steps aside there.
function paintNotice() {
  el('notice').hidden = failedHotkeys.length === 0 || view === 'hotkeys';
}

// Windows hands out global hotkeys first-come-first-served; a bare PrintScreen
// is usually already claimed by the built-in Snipping Tool shortcut.
async function reportHotkeyProblems() {
  const failed = (await window.snapture.settings.failedHotkeys()) ?? [];
  failedHotkeys = failed;
  const isFailed = (name) => failed.includes(settings?.hotkeys?.[name]);
  // Everything the warning touches is set on every pass, so it goes away again
  // as soon as Windows lets the key be registered.
  for (const button of document.querySelectorAll('[data-view="hotkeys"], [data-view="settings"]')) {
    button.classList.toggle('warn', failed.length > 0);
  }
  for (const span of document.querySelectorAll('.hk')) {
    span.classList.toggle('bad', isFailed(span.dataset.hk));
  }
  for (const row of settingsPanel.querySelectorAll('[data-hotkey-row]')) {
    row.classList.toggle('bad', isFailed(row.dataset.hotkeyRow));
  }
  const callout = el('hotkey-callout');
  if (callout) callout.hidden = failed.length === 0;
  paintNotice();
  if (!failed.length) return;

  const owner = failed.includes('PrintScreen') ? await window.snapture.system.printScreenOwner() : null;
  el('notice-text').textContent = `Hotkey unavailable: ${failed.join(', ')}`;
  if (!callout) return;
  el('hotkey-status').textContent = owner?.claimed
    ? 'Windows is holding the PrintScreen key for the built-in Snipping Tool.'
    : `Windows refused ${failed.join(', ')} - another app already owns it. Pick another key below.`;
  el('fix-printscreen-row').hidden = !owner?.claimed;
}

/* -------------------------------------------------------------- library */

// Ticking captures to act on several at once. The set is only ever ids that
// are on screen: it is pruned every time the grid is drawn.
let selecting = false;
const selected = new Set();

// The list can be narrowed two ways at once: to a day, and to the captures
// with some words in them.
let when = 'all';
let terms = [];

// Everything on this page before any narrowing.
const pageItems = () => (view === 'pinned' ? items.filter((item) => item.pinned) : items);

const fileName = (item) => (item.filePath ?? '').split(/[\\/]/).pop();

// Every word has to be somewhere in the capture: in the text read off it, or
// in the name of its file.
function matches(item) {
  const haystack = `${item.text ?? ''}\n${fileName(item)}`.toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

function shownItems() {
  let list = pageItems();
  if (when !== 'all') list = list.filter((item) => dayOf(item.date) === when);
  if (terms.length) list = list.filter(matches);
  return list;
}

// The words around the first place a search hit, to show why a capture is in
// the results. Empty when it was the file name that matched.
function excerpt(item) {
  const text = (item.text ?? '').replace(/\s+/g, ' ');
  const at = text.toLowerCase().indexOf(terms[0]);
  if (at < 0) return '';
  const from = Math.max(0, at - 14);
  return `${from > 0 ? '\u2026' : ''}${text.slice(from, at + 60)}`;
}

// Captures a search cannot find yet, because their text is still being read.
const unread = () =>
  settings?.general?.indexText === false ? 0 : pageItems().filter((item) => item.filePath && item.text === undefined).length;

const plural = (count, word = 'capture') => `${count} ${word}${count === 1 ? '' : 's'}`;
const allPinned = (ids) => ids.length > 0 && ids.every((id) => items.find((item) => item.id === id)?.pinned);

function wireLibrary() {
  el('open-folder').onclick = () => window.snapture.settings.openFolder();
  el('select-toggle').onclick = () => setSelecting(!selecting);
  el('bulk-all').onclick = () => {
    const shown = shownItems();
    const all = shown.every((item) => selected.has(item.id));
    selected.clear();
    if (!all) for (const item of shown) selected.add(item.id);
    paintSelection();
  };
  el('bulk-pin').onclick = async () => {
    const ids = [...selected];
    const pin = !allPinned(ids);
    await window.snapture.history.pin(ids, pin);
    setSelecting(false);
    await refreshHistory();
    snack(`${pin ? 'Pinned' : 'Unpinned'} ${plural(ids.length)}`);
  };
  el('bulk-delete').onclick = async () => {
    const ids = [...selected];
    // The main process asks once for the whole selection.
    if (!(await window.snapture.history.removeMany(ids))) return;
    setSelecting(false);
    await refreshHistory();
    snack(`Deleted ${plural(ids.length)}`);
  };
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && selecting) setSelecting(false);
    if (event.key.toLowerCase() === 'f' && event.ctrlKey && !(view in SECTIONS)) {
      event.preventDefault();
      el('search').select();
    }
  });

  for (const button of el('when').children) {
    button.onclick = () => {
      when = button.dataset.when;
      renderLibrary();
    };
  }

  // The grid is rebuilt for every change, thumbnails and all, so a word being
  // typed is waited out rather than searched for letter by letter.
  const search = el('search');
  let typing = null;
  const apply = () => {
    clearTimeout(typing);
    terms = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    renderLibrary();
  };
  search.addEventListener('input', () => {
    clearTimeout(typing);
    typing = setTimeout(apply, 140);
  });
  search.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') apply();
    if (event.key !== 'Escape' || !search.value) return;
    event.stopPropagation();
    search.value = '';
    apply();
  });
}

// What an empty page says, which depends on why it is empty.
function emptyState(page) {
  if (!pageItems().length) return [page.emptyTitle, page.emptyHint];
  if (terms.length) {
    const waiting = unread();
    return [
      'Nothing matches',
      waiting
        ? `Still reading the text in ${plural(waiting)}. They will turn up here if they match.`
        : 'Search looks at the text in each capture and at its file name.',
    ];
  }
  return [`Nothing ${view === 'pinned' ? 'pinned' : 'captured'} ${when}`, ''];
}

function setSelecting(on) {
  selecting = on;
  if (!on) selected.clear();
  paintSelection();
}

function toggleSelected(id) {
  if (!selected.delete(id)) selected.add(id);
  paintSelection();
}

function paintSelection() {
  const shown = shownItems();
  el('view-library').classList.toggle('selecting', selecting);
  document.body.classList.toggle('bulk-open', selecting);
  for (const card of grid.querySelectorAll('.card')) {
    card.classList.toggle('selected', selected.has(card.dataset.id));
  }
  const toggle = el('select-toggle');
  toggle.textContent = selecting ? 'Done' : 'Select';
  toggle.classList.toggle('primary', selecting);
  toggle.disabled = !selecting && shown.length === 0;

  el('bulk').hidden = !selecting;
  el('bulk-count').textContent = `${selected.size} selected`;
  el('bulk-all').textContent = shown.length > 0 && selected.size === shown.length ? 'Select none' : 'Select all';
  el('bulk-pin-label').textContent = allPinned([...selected]) ? 'Unpin' : 'Pin';
  el('bulk-pin').disabled = el('bulk-delete').disabled = selected.size === 0;
}

async function refreshHistory() {
  items = await window.snapture.history.list();
  if (view in SECTIONS) paintCounts();
  else renderLibrary();
}

function paintCounts() {
  el('nav-count').textContent = items.length || '';
  el('nav-pinned').textContent = items.filter((item) => item.pinned).length || '';
}

function renderLibrary() {
  const page = LIBRARY_VIEWS[view] ?? LIBRARY_VIEWS.library;
  const all = pageItems();
  const shown = shownItems();
  const narrowed = when !== 'all' || terms.length > 0;
  paintCounts();
  el('library-title').textContent = page.title;
  el('library-count').textContent = !all.length
    ? ''
    : narrowed
      ? `${shown.length} of ${all.length}`
      : view === 'pinned'
        ? `${shown.length} pinned`
        : plural(shown.length);
  // Nothing to narrow down on a page with nothing on it.
  el('filters').hidden = all.length === 0;
  for (const button of el('when').children) {
    button.classList.toggle('active', button.dataset.when === when);
  }
  const [emptyTitle, emptyHint] = emptyState(page);
  el('empty-title').textContent = emptyTitle;
  el('empty-hint').textContent = emptyHint;
  empty.hidden = shown.length > 0;
  grid.hidden = shown.length === 0;

  // Newest first already, so walking the list once is enough to group it.
  const days = [];
  for (const item of shown) {
    const label = dayLabel(item.date);
    if (days.at(-1)?.label !== label) days.push({ label, items: [] });
    days.at(-1).items.push(item);
  }

  grid.innerHTML = days
    .map(
      (day) => `
      <section class="day">
        <h4>${day.label}<small>${day.items.length}</small></h4>
        <div class="grid">${day.items.map(cardHtml).join('')}</div>
      </section>`,
    )
    .join('');

  for (const id of [...selected]) {
    if (!shown.some((item) => item.id === id)) selected.delete(id);
  }
  if (selecting && !shown.length) selecting = false;
  paintSelection();
}

const formatDuration = (ms) => {
  const s = Math.max(1, Math.round((ms ?? 0) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

function cardHtml(item) {
  // A capture that only ever went to the clipboard has no file to act on.
  const onDisk = !!item.filePath;
  const hit = terms.length ? excerpt(item) : '';
  const recording = item.kind === 'recording';
  const kind = recording ? (fileName(item).toLowerCase().endsWith('.gif') ? 'GIF' : 'Video') : '';
  // The time is what a capture is recognised by; nobody remembers a file name,
  // so that waits in the tooltip.
  return `
    <article class="card${item.pinned ? ' pinned' : ''}" data-id="${item.id}" tabindex="0" draggable="${onDisk}">
      <img class="thumb" src="${item.thumbnail}" alt="" draggable="false" loading="lazy" decoding="async" />
      ${recording ? `<span class="badge">${icon('play', 11)}${kind} &middot; ${formatDuration(item.duration)}</span>` : ''}
      ${item.url ? `<span class="badge link" title="${escapeHtml(item.url)}">${icon('link', 11)}</span>` : ''}
      <button class="pin-btn" data-act="pin" title="${item.pinned ? 'Unpin' : 'Pin'}">${icon('pin', 15)}</button>
      <div class="info" title="${escapeHtml(item.filePath ?? 'Clipboard only')}">
        <span class="name">${formatTime(item.date)}</span>
        ${
          hit
            ? `<span class="sub hit" title="${escapeHtml(hit)}">${escapeHtml(hit)}</span>`
            : `<span class="sub">${item.width} x ${item.height}${onDisk ? '' : ' &middot; Clipboard only'}</span>`
        }
      </div>
      <div class="row-actions">
        <button data-act="copy" title="${recording ? 'Copy the file' : 'Copy image'}">${icon('copy', 15)}</button>
        ${onDisk && !recording ? `<button data-act="edit" title="Open in editor">${icon('edit', 15)}</button>` : ''}
      </div>
    </article>`;
}

async function act(id, action) {
  if (action === 'open') window.snapture.history.open(id);
  if (action === 'copy') {
    const copied = await window.snapture.history.copy(id);
    snack(copied ? 'Copied to clipboard' : 'That capture could not be read');
  }
  if (action === 'edit') await window.snapture.history.edit(id);
  if (action === 'float') await window.snapture.history.pinToScreen(id);
  if (action === 'upload') {
    snack('Uploading...');
    const url = await window.snapture.history.upload(id);
    if (url) snack(settings.upload.copyLink ? 'Link copied' : 'Uploaded');
    refreshHistory();
  }
  if (action === 'copy-link' && (await window.snapture.history.copyLink(id))) snack('Link copied');
  // Opens the GIF maker; the confirmation card says when the GIF is done.
  if (action === 'make-gif') await window.snapture.history.makeGif(id);
  if (action === 'reveal') await window.snapture.history.reveal(id);
  if (action === 'pin') {
    const pin = !items.find((item) => item.id === id)?.pinned;
    await window.snapture.history.pin([id], pin);
    await refreshHistory();
    snack(pin ? 'Pinned' : 'Unpinned');
  }
  if (action === 'delete') {
    // The main process asks before it deletes a file, and answers false if the
    // user backed out.
    if (await window.snapture.history.remove(id, true)) refreshHistory();
  }
}

grid.addEventListener('click', (event) => {
  const card = event.target.closest('.card');
  if (!card) return;
  const action = event.target.closest('[data-act]')?.dataset.act;
  // While selecting, a click anywhere on a card ticks it.
  if (selecting) toggleSelected(card.dataset.id);
  else if (action) act(card.dataset.id, action);
  else if (event.target.classList.contains('thumb')) act(card.dataset.id, 'open');
});

// The things done to a capture once in a while - finding its file, getting rid
// of it - wait behind a right-click rather than sitting on every picture. The
// menu is a native one, put up by the main process, which answers with what was
// picked.
grid.addEventListener('contextmenu', async (event) => {
  const card = event.target.closest('.card');
  if (!card || selecting) return;
  event.preventDefault();
  const action = await window.snapture.history.menu(card.dataset.id);
  if (action) act(card.dataset.id, action);
});

// A card that has been tabbed to works without the mouse.
grid.addEventListener('keydown', (event) => {
  if (!event.target.classList.contains('card')) return;
  const id = event.target.dataset.id;
  if (selecting) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    toggleSelected(id);
  } else if (event.key === 'Enter') act(id, 'open');
  else if (event.key === 'Delete') act(id, 'delete');
  else if (event.key.toLowerCase() === 'c' && event.ctrlKey) act(id, 'copy');
});

// Dragging a card out of the window drags its file, as from Explorer. The
// main process starts the real drag; a ticked card takes the others with it.
grid.addEventListener('dragstart', (event) => {
  event.preventDefault();
  const id = event.target.closest('.card')?.dataset.id;
  if (!id) return;
  window.snapture.history.drag(selecting && selected.has(id) ? [...selected] : [id]);
});

const formatTime = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

// 'today', 'yesterday', or null for anything older.
function dayOf(ms) {
  const day = new Date(ms).toDateString();
  const today = new Date();
  if (day === today.toDateString()) return 'today';
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  return day === yesterday.toDateString() ? 'yesterday' : null;
}

function dayLabel(ms) {
  const date = new Date(ms);
  const today = new Date();
  const recent = dayOf(ms);
  if (recent) return recent === 'today' ? 'Today' : 'Yesterday';
  const options = { weekday: 'short', month: 'short', day: 'numeric' };
  if (date.getFullYear() !== today.getFullYear()) options.year = 'numeric';
  return date.toLocaleDateString([], options);
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/* ------------------------------------------------------------- settings */

const FORMAT_HINTS = {
  png: 'Keeps every pixel. The largest files of the three.',
  jpg: 'Small files, at the cost of some sharpness around text.',
  webp: 'Usually well under the size of a PNG, with little to show for it. Not every app opens it.',
};

const HOTKEY_LABELS = {
  captureRegion: 'Capture region',
  captureFullscreen: 'Capture entire screen',
  captureAllMonitors: 'Capture all monitors',
  captureActiveWindow: 'Capture active window',
  captureLastRegion: 'Capture last region',
  delayedCapture: 'Timed capture',
  scrollCapture: 'Scrolling capture',
};

const PATTERN_TOKENS = [
  ['%Y', 'Year'],
  ['%M', 'Month'],
  ['%D', 'Day'],
  ['%h', 'Hour'],
  ['%m', 'Minute'],
  ['%s', 'Second'],
  ['%ms', 'Millisecond'],
  ['%width', 'Width in pixels'],
  ['%height', 'Height in pixels'],
  ['%rn', 'Six random characters'],
  ['%un', 'Your Windows user name'],
];

// What a pattern would come out as right now. The real names are made in the
// main process (tasks.cjs); this only has to look like one.
function patternExample(pattern, format) {
  const now = new Date();
  const pad = (n, len = 2) => String(n).padStart(len, '0');
  const tokens = {
    '%Y': now.getFullYear(),
    '%M': pad(now.getMonth() + 1),
    '%D': pad(now.getDate()),
    '%h': pad(now.getHours()),
    '%m': pad(now.getMinutes()),
    '%s': pad(now.getSeconds()),
    '%ms': pad(now.getMilliseconds(), 3),
    '%width': 1920,
    '%height': 1080,
    '%pn': 'Snapture',
    '%un': 'you',
    '%rn': 'k3x9qa',
  };
  let out = pattern || '%Y-%M-%D_%h-%m-%s';
  for (const key of Object.keys(tokens).sort((a, b) => b.length - a.length)) {
    out = out.split(key).join(String(tokens[key]));
  }
  return `${out.replace(/[<>:"/\\|?*]/g, '_')}.${format}`;
}

function renderSettings() {
  const s = settings;
  const tabs = Object.entries(TABS)
    .map(([id, entry]) => `
      <button class="tab" data-view="${id}">${icon(entry.icon, 15)}<span>${entry.label}</span></button>`)
    .join('');
  const subtabs = Object.entries(SECTIONS)
    .filter(([, entry]) => entry.tab === 'capture')
    .map(([id, entry]) => `
      <button class="subtab" data-view="${id}">${icon(entry.icon, 14)}<span>${entry.label}</span></button>`)
    .join('');
  settingsPanel.innerHTML = `
    <header class="settings-head">
      <h1>Settings</h1>
      <nav class="tabs">${tabs}</nav>
      <nav class="subtabs" id="subtabs" hidden>${subtabs}</nav>
    </header>
    <div class="view-scroll settings-scroll">
      ${group('capture-after', [
        panel([
          toggle('copy-clip', 'Copy to clipboard', 'Ready to paste straight away.', s.afterCapture.copyToClipboard),
          toggle('save-file', 'Save to a file', 'Into the folder chosen under Files.', s.afterCapture.saveToFile),
          toggle('upload-auto', 'Upload it', 'Sends it to the destination below and copies the link.', s.afterCapture.upload),
        ], 'Where it goes'),
        panel([
          row('Destination', '<span id="up-hint"></span>', `<select id="up-dest"></select>`),
          toggle('up-copy', 'Copy the link', 'Puts the link on the clipboard instead of the picture.', s.upload.copyLink),
          `<div class="row stack">
            ${rowText('ShareX custom uploaders', 'Bring your own .sxcu files: your own server, an image host with a key, a company endpoint. Their keys are stored encrypted.')}
            <div class="uploaders" id="up-list"></div>
            <div><button class="btn" id="up-import">${icon('upload', 14)}Import .sxcu</button></div>
          </div>`,
        ], 'Uploading', 'Also used when you upload from the library.'),
        panel([
          toggle('auto-redact', 'Hide secrets', 'Covers email addresses, API keys, tokens, card numbers, IP addresses and anything labelled as a password before the capture is copied or saved. Adds about a second.', s.afterCapture.autoRedact),
        ], 'Privacy'),
        panel([
          toggle('notify', 'Show a confirmation card', 'Says what happened, with an Edit button, for five seconds.', s.afterCapture.showNotification),
          toggle('sound', 'Play a sound', '', s.afterCapture.playSound),
          toggle('open-editor', 'Always open the editor', 'Otherwise it opens only when you ask for it.', s.afterCapture.openEditor),
        ], 'What you see and hear'),
      ])}

      ${group('capture-select', [
        panel([
          toggle('r-windows', 'Detect windows', 'Highlights the window under the cursor, so one click selects it.', s.region.detectWindows),
          toggle('r-confirm', 'Capture on release', 'Takes the capture as soon as you let go of the mouse, with no adjusting first.', s.region.confirmOnRelease),
        ], 'Selecting'),
        panel([
          toggle('r-magnifier', 'Pixel magnifier', 'A zoomed view around the cursor, for exact edges.', s.region.showMagnifier),
          row('Magnifier shape', '', `
            <div class="seg" id="r-mag-shape">
              <button data-value="square">Square</button>
              <button data-value="circle">Circle</button>
            </div>`, 'sub', 'id="r-mag-shape-row"'),
          toggle('r-crosshair', 'Crosshair guides', 'Lines across the screen through the cursor.', s.region.showCrosshair),
          toggle('r-info', 'Readout', 'Position, size and the colour under the cursor.', s.region.showInfo),
          toggle('r-icons', 'Icon-only buttons', 'Shows Record, Extract, QR, Done and Edit as icons without words. Hover over one to see what it does.', s.region.iconButtons),
          row('Dim strength', 'How dark everything outside the selection gets.', `
            <input type="range" id="r-dim" min="0" max="0.85" step="0.05" value="${s.region.dimOpacity}" />
            <span class="value" id="r-dim-value">${Math.round(s.region.dimOpacity * 100)}%</span>`),
        ], 'On screen while you select'),
        panel([
          row('Countdown', 'How long a timed capture waits, so you can open a menu or hover something first.', `
            <input type="range" id="r-delay" min="1" max="15" step="1" value="${s.delaySeconds}" />
            <span class="value" id="r-delay-value">${s.delaySeconds}s</span>`),
        ], 'Timed capture'),
      ])}

      ${group('capture-record', [
        panel([
          row('Format', 'MP4 is small and sharp. GIF plays anywhere, even where video does not, but is larger.', `
            <div class="seg" id="rec-format">
              <button data-value="mp4">MP4</button>
              <button data-value="gif">GIF</button>
            </div>`),
          row('Frame rate', 'Higher is smoother and makes larger files.', `
            <div class="seg" id="rec-fps">
              <button data-value="24">24</button>
              <button data-value="30">30</button>
              <button data-value="60">60</button>
            </div>`, '', 'id="rec-fps-row"'),
          row('Frame rate', 'Lower makes smaller files.', `
            <div class="seg" id="rec-gif-fps">
              <button data-value="10">10</button>
              <button data-value="15">15</button>
              <button data-value="20">20</button>
            </div>`, '', 'id="rec-gif-fps-row"'),
        ], 'Video'),
        panel([
          toggle('rec-clicks', 'Clicks', 'A ring wherever the mouse is clicked.', s.recording.showClicks),
          row('Keys', 'Shortcuts never shows what you type. Every key would also show a password typed while recording.', `
            <div class="seg" id="rec-keys">
              <button data-value="off">Off</button>
              <button data-value="shortcuts">Shortcuts</button>
              <button data-value="all">Every key</button>
            </div>`),
          toggle('rec-webcam', 'Webcam', 'Your camera in a round bubble in a corner.', s.recording.webcam),
          row('Webcam corner', '', `
            <div class="seg corners" id="rec-cam-corner">
              <button data-value="top-left" title="Top left">↖</button>
              <button data-value="top-right" title="Top right">↗</button>
              <button data-value="bottom-left" title="Bottom left">↙</button>
              <button data-value="bottom-right" title="Bottom right">↘</button>
            </div>`, 'sub', 'id="rec-cam-corner-row"'),
          row('Webcam size', '', `
            <div class="seg" id="rec-cam-size">
              <button data-value="small">Small</button>
              <button data-value="medium">Medium</button>
              <button data-value="large">Large</button>
            </div>`, 'sub', 'id="rec-cam-size-row"'),
        ], 'Show in the recording', 'Drawn into the recording only, never on your screen.'),
        panel([
          toggle('rec-trim', 'Trim or crop before saving', 'Opens the trimmer every time, to cut the start and end or crop the picture. The scissors on the recording bar do this for one recording.', s.recording.trim),
          toggle('rec-copy', 'Copy the file', 'Paste it straight into a chat or an email as an attachment.', s.recording.copyFile),
        ], 'When it stops'),
      ])}

      ${group('files', [
        panel([
          row('Save folder', 'Every capture saved to a file lands here.', `
            <input type="text" id="save-folder" value="${escapeHtml(s.saveFolder)}" readonly />
            <button class="btn" id="pick-folder">Browse</button>
            <button class="btn" id="open-folder">Open</button>`, 'wide'),
        ], 'Where'),
        panel([
          `<div class="row stack">
            ${rowText('File name', 'Type a pattern, or click a token to add it where the cursor is.')}
            <div class="row-control">
              <input type="text" id="pattern" value="${escapeHtml(s.fileNamePattern)}" spellcheck="false" />
            </div>
            <div class="tokens">
              ${PATTERN_TOKENS.map(([token, meaning]) => `<button class="token" data-token="${token}" title="${meaning}">${token}</button>`).join('')}
            </div>
            <div class="example">Comes out as <b id="pattern-example"></b></div>
          </div>`,
        ], 'Name'),
        panel([
          row('Image format', '<span id="format-hint"></span>', `
            <div class="seg" id="format">
              <button data-value="png">PNG</button>
              <button data-value="jpg">JPEG</button>
              <button data-value="webp">WebP</button>
            </div>`),
          row('JPEG quality', 'Higher looks better and takes more space.', `
            <input type="range" id="quality" min="10" max="100" step="1" value="${s.jpegQuality}" />
            <span class="value" id="quality-value"></span>`, 'sub', 'id="quality-row"'),
          row('WebP quality', 'At 100% nothing is lost, but the file can come out larger than a PNG.', `
            <input type="range" id="webp-quality" min="10" max="100" step="1" value="${s.webpQuality}" />
            <span class="value" id="webp-quality-value"></span>`, 'sub', 'id="webp-quality-row"'),
        ], 'Format', 'Pictures only. Recordings are MP4 or GIF, set under Capture > Recording.'),
      ])}

      ${group('hotkeys', [
        `<div class="callout" id="hotkey-callout" hidden>
          <p id="hotkey-status"></p>
          <div id="fix-printscreen-row" hidden>
            <button class="btn" id="fix-printscreen">Open Windows keyboard settings</button>
            <p class="hint">Turn off "Use the Print screen key to open screen capture", then come back here.</p>
          </div>
        </div>`,
        panel(
          Object.entries(HOTKEY_LABELS).map(([key, label]) =>
            row(label, '', `
              <input type="text" class="hotkey-input" data-hotkey="${key}" value="${escapeHtml(s.hotkeys[key])}" placeholder="Not set" readonly />
              <button class="icon-btn" data-clear-hotkey="${key}" title="Clear">${icon('close', 14)}</button>`,
              '', `data-hotkey-row="${key}"`),
          ),
        ),
      ])}

      ${group('general', [
        panel([
          toggle('g-startup', 'Start with Windows', '', s.general.launchOnStartup),
          toggle('g-minimized', 'Start minimised to the tray', 'Opens without showing this window.', s.general.startMinimized),
          toggle('g-tray', 'Close button hides to the tray', 'Snapture keeps running, and its hotkeys keep working.', s.general.closeToTray),
        ], 'Startup and tray'),
        panel([
          toggle('a-system', 'Use the Windows accent colour', 'Follows the colour chosen in Windows settings.', s.appearance.useSystemAccent),
          row('Accent colour', '<span id="a-accent-hint"></span>', `
            <input type="color" id="a-accent" value="${s.appearance.accentColor}" ${s.appearance.useSystemAccent ? 'disabled' : ''} />`, 'sub', 'id="a-accent-row"'),
        ], 'Look'),
        panel([
          row('History limit', 'How many captures the library remembers. Pinned ones are always kept.', `
            <input type="number" id="g-limit" min="10" max="2000" value="${s.general.historyLimit}" />`),
          toggle('g-index', 'Make captures searchable', 'Reads the text in each capture in the background, so the library can find it by what was on screen.', s.general.indexText),
        ], 'Library'),
        panel([
          toggle('g-updates', 'Check for updates automatically', 'Looks for a new release on GitHub when Snapture starts and every few hours.', s.general.checkForUpdates !== false),
          row('Check now', '', `
            <button class="btn" id="check-updates">Check for updates</button>`),
          row('Something wrong?', 'Sends a short report with the log to the developer. No account needed.', `
            <button class="btn" id="open-logs">Open log folder</button>
            <button class="btn" id="report-problem">Report a bug</button>`),
        ], 'Updates and help'),
        panel([
          toggle('r-instant', 'Stay ready between captures', 'Only matters when the fast capture helper cannot run on this PC: keeps the fallback screen grabber open for 30 seconds, so the next capture is instant.', s.region.instantCapture),
          row('Restore defaults', 'Puts every setting back the way it shipped.', `
            <button class="btn danger" id="reset-settings">Restore</button>`),
          row('Quit Snapture', 'Stops the app and releases its hotkeys.', `
            <button class="btn" id="quit-app">Quit</button>`),
        ], 'Advanced'),
      ])}
    </div>`;

  wireSettings();
  showView(view);
  reportHotkeyProblems();
}

function group(id, parts) {
  return `<section class="group" data-section="${id}">
    <header class="group-head"><p>${SECTIONS[id].blurb}</p></header>
    ${parts.join('')}
  </section>`;
}

function panel(rows, title = '', note = '') {
  const head = title
    ? `<div class="panel-title">${title}${note ? `<span class="panel-note">${note}</span>` : ''}</div>`
    : '';
  return `${head}<div class="panel">${rows.join('')}</div>`;
}

function rowText(title, desc) {
  return `<div class="row-text"><span class="row-title">${title}</span><span class="row-desc">${desc}</span></div>`;
}

function row(title, desc, control, cls = '', attrs = '') {
  return `<div class="row ${cls}" ${attrs}>${rowText(title, desc)}<div class="row-control">${control}</div></div>`;
}

function toggle(id, title, desc, checked) {
  return `<label class="row">${rowText(title, desc)}
    <input type="checkbox" class="switch" id="${id}" ${checked ? 'checked' : ''} /></label>`;
}

async function patch(partial) {
  const result = await window.snapture.settings.set(partial);
  settings = result.settings;
  paintHotkeyHints();
  return result;
}

function wireSettings() {
  el('open-folder').onclick = () => window.snapture.settings.openFolder();
  el('pick-folder').onclick = async () => {
    const folder = await window.snapture.settings.chooseFolder();
    if (folder) {
      settings.saveFolder = folder;
      el('save-folder').value = folder;
    }
  };

  const pattern = el('pattern');
  const paintExample = () => {
    el('pattern-example').textContent = patternExample(pattern.value, settings.imageFormat);
  };
  // A field that has never been clicked in reports its caret at the start; a
  // token added from there belongs at the end.
  pattern.setSelectionRange(pattern.value.length, pattern.value.length);
  pattern.oninput = paintExample;
  pattern.onchange = () => patch({ fileNamePattern: pattern.value });
  for (const token of settingsPanel.querySelectorAll('[data-token]')) {
    token.onclick = () => {
      pattern.setRangeText(token.dataset.token, pattern.selectionStart, pattern.selectionEnd, 'end');
      pattern.focus();
      paintExample();
      patch({ fileNamePattern: pattern.value });
    };
  }

  const paintFormat = () => {
    for (const button of el('format').children) {
      button.classList.toggle('active', button.dataset.value === settings.imageFormat);
    }
    el('quality-row').hidden = settings.imageFormat !== 'jpg';
    el('webp-quality-row').hidden = settings.imageFormat !== 'webp';
    el('format-hint').textContent = FORMAT_HINTS[settings.imageFormat] ?? FORMAT_HINTS.png;
    paintExample();
  };
  for (const button of el('format').children) {
    button.onclick = async () => {
      await patch({ imageFormat: button.dataset.value });
      paintFormat();
    };
  }
  paintFormat();
  const paintQuality = () => (el('quality-value').textContent = `${el('quality').value}%`);
  el('quality').oninput = paintQuality;
  el('quality').onchange = (event) => patch({ jpegQuality: Number(event.target.value) });
  paintQuality();
  const paintWebpQuality = () => {
    const value = Number(el('webp-quality').value);
    el('webp-quality-value').textContent = value === 100 ? 'Lossless' : `${value}%`;
  };
  el('webp-quality').oninput = paintWebpQuality;
  el('webp-quality').onchange = (event) => patch({ webpQuality: Number(event.target.value) });
  paintWebpQuality();

  bindCheck('open-editor', (value) => patch({ afterCapture: { openEditor: value } }));
  bindCheck('copy-clip', (value) => patch({ afterCapture: { copyToClipboard: value } }));
  bindCheck('save-file', (value) => patch({ afterCapture: { saveToFile: value } }));
  bindCheck('notify', (value) => patch({ afterCapture: { showNotification: value } }));
  bindCheck('sound', (value) => patch({ afterCapture: { playSound: value } }));
  bindCheck('auto-redact', (value) => patch({ afterCapture: { autoRedact: value } }));
  bindCheck('upload-auto', async (value) => {
    await patch({ afterCapture: { upload: value } });
    if (value && settings.upload.destination === 'none') snack('Choose a destination just below');
  });
  el('r-delay').oninput = (event) => (el('r-delay-value').textContent = `${event.target.value}s`);
  el('r-delay').onchange = (event) => patch({ delaySeconds: Number(event.target.value) });

  // Only the frame rate of the format that is chosen.
  const paintRecFormat = () => {
    const gif = settings.recording.format === 'gif';
    el('rec-fps-row').hidden = gif;
    el('rec-gif-fps-row').hidden = !gif;
  };
  segmented('rec-format', () => settings.recording.format, async (value) => {
    await patch({ recording: { format: value } });
    paintRecFormat();
  });
  paintRecFormat();
  segmented('rec-fps', () => String(settings.recording.fps), (value) => patch({ recording: { fps: Number(value) } }));
  segmented('rec-gif-fps', () => String(settings.recording.gifFps), (value) => patch({ recording: { gifFps: Number(value) } }));
  bindCheck('rec-copy', (value) => patch({ recording: { copyFile: value } }));
  bindCheck('rec-trim', (value) => patch({ recording: { trim: value } }));
  bindCheck('rec-clicks', (value) => patch({ recording: { showClicks: value } }));
  segmented('rec-keys', () => settings.recording.showKeys ?? 'off', (value) => patch({ recording: { showKeys: value } }));
  const paintWebcam = () => {
    el('rec-cam-corner-row').hidden = !settings.recording.webcam;
    el('rec-cam-size-row').hidden = !settings.recording.webcam;
  };
  bindCheck('rec-webcam', async (value) => {
    await patch({ recording: { webcam: value } });
    paintWebcam();
  });
  segmented('rec-cam-corner', () => settings.recording.webcamCorner, (value) => patch({ recording: { webcamCorner: value } }));
  segmented('rec-cam-size', () => settings.recording.webcamSize, (value) => patch({ recording: { webcamSize: value } }));
  paintWebcam();

  bindCheck('up-copy', (value) => patch({ upload: { copyLink: value } }));
  el('up-dest').onchange = async (event) => {
    await patch({ upload: { destination: event.target.value } });
    paintUploads();
  };
  el('up-import').onclick = async () => {
    const result = await window.snapture.upload.importFiles();
    if (!result) return;
    settings = result.settings;
    await paintUploads();
    if (result.errors.length) snack(`Could not import ${result.errors.join('; ')}`);
    else snack(`Imported ${plural(result.added.length, 'uploader')}`);
  };
  paintUploads();

  const paintMagnifier = () => {
    el('r-mag-shape-row').hidden = !settings.region.showMagnifier;
  };
  bindCheck('r-magnifier', async (value) => {
    await patch({ region: { showMagnifier: value } });
    paintMagnifier();
  });
  segmented('r-mag-shape', () => settings.region.magnifierShape ?? 'square', (value) => patch({ region: { magnifierShape: value } }));
  paintMagnifier();
  bindCheck('r-crosshair', (value) => patch({ region: { showCrosshair: value } }));
  bindCheck('r-info', (value) => patch({ region: { showInfo: value } }));
  bindCheck('r-icons', (value) => patch({ region: { iconButtons: value } }));
  bindCheck('r-windows', (value) => patch({ region: { detectWindows: value } }));
  bindCheck('r-confirm', (value) => patch({ region: { confirmOnRelease: value } }));
  bindCheck('r-instant', (value) => patch({ region: { instantCapture: value } }));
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
  bindCheck('g-index', (value) => patch({ general: { indexText: value } }));
  bindCheck('g-updates', (value) => patch({ general: { checkForUpdates: value } }));
  el('check-updates').onclick = () => window.snapture.app.checkForUpdates();
  el('open-logs').onclick = () => window.snapture.app.openLogs();
  el('report-problem').onclick = () => window.snapture.app.reportProblem();

  // Restoring throws away everything set here, so it takes a second click.
  const reset = el('reset-settings');
  let armed = null;
  reset.onclick = async () => {
    if (!armed) {
      reset.textContent = 'Click again to restore';
      armed = setTimeout(() => {
        armed = null;
        reset.textContent = 'Restore';
      }, 3000);
      return;
    }
    clearTimeout(armed);
    const result = await window.snapture.settings.reset();
    settings = result.settings;
    paintHotkeyHints();
    renderSettings();
    snack('Settings restored');
  };
  el('quit-app').onclick = () => window.snapture.app.quit();
  el('fix-printscreen').onclick = () => window.snapture.system.openPrintScreenSettings();

  wireHotkeyInputs();
}

// A row of buttons where one is chosen.
function segmented(id, current, choose) {
  const seg = el(id);
  const paint = () => {
    for (const button of seg.children) button.classList.toggle('active', button.dataset.value === current());
  };
  for (const button of seg.children) {
    button.onclick = async () => {
      await choose(button.dataset.value);
      paint();
    };
  }
  paint();
}

const UPLOAD_HINTS = {
  none: 'Captures stay on this computer.',
  catbox: 'catbox.moe keeps files for good. Anyone with the link can see it.',
  litterbox: 'Deleted after three days. Anyone with the link can see it until then.',
};

async function paintUploads() {
  const destinations = await window.snapture.upload.destinations();
  const current = settings.upload.destination;
  el('up-dest').innerHTML = [{ id: 'none', name: 'Nowhere (off)' }, ...destinations]
    .map((d) => `<option value="${escapeHtml(d.id)}" ${d.id === current ? 'selected' : ''}>${escapeHtml(d.name)}</option>`)
    .join('');
  el('up-hint').textContent = UPLOAD_HINTS[current] ?? 'An uploader imported from ShareX.';
  const custom = destinations.filter((d) => !d.builtIn);
  el('up-list').innerHTML = custom.length
    ? custom
        .map(
          (d) => `<div class="uploader"><span>${escapeHtml(d.name)}</span>
            <button class="icon-btn" data-remove-uploader="${escapeHtml(d.id)}" title="Remove">${icon('close', 14)}</button></div>`,
        )
        .join('')
    : '<span class="row-desc">None yet.</span>';
  for (const button of el('up-list').querySelectorAll('[data-remove-uploader]')) {
    button.onclick = async () => {
      settings = await window.snapture.upload.remove(button.dataset.removeUploader);
      paintUploads();
    };
  }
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
      await patch({ hotkeys: { [input.dataset.hotkey]: accelerator } });
      input.value = accelerator;
      input.blur();
      reportHotkeyProblems();
    });
  }

  for (const button of settingsPanel.querySelectorAll('[data-clear-hotkey]')) {
    button.onclick = async () => {
      const key = button.dataset.clearHotkey;
      await patch({ hotkeys: { [key]: '' } });
      const input = settingsPanel.querySelector(`[data-hotkey="${key}"]`);
      if (input) input.value = '';
      reportHotkeyProblems();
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

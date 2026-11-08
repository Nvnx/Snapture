const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const settings = require('./settings.cjs');
const { createWriter } = require('./store.cjs');

const FILE = () => path.join(app.getPath('userData'), 'history.json');

let cache = null;

function load() {
  if (cache) return cache;
  try {
    cache = JSON.parse(fs.readFileSync(FILE(), 'utf8'));
    if (!Array.isArray(cache)) cache = [];
  } catch {
    cache = [];
  }
  return cache;
}

// Compact, not pretty-printed: the file is mostly base64 thumbnails and is
// rewritten on every capture, so the indentation is pure overhead on the one
// path that has to feel immediate.
const writer = createWriter(FILE, () => JSON.stringify(cache ?? []), 'history');
const persist = writer.save;

function add(entry) {
  const list = load();
  list.unshift({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, date: Date.now(), ...entry });
  // Pinned captures are kept for good; only the rest count against the limit,
  // and it is the oldest of those that go.
  let spare = list.filter((item) => !item.pinned).length - settings.load().general.historyLimit;
  for (let i = list.length - 1; spare > 0 && i >= 0; i--) {
    if (list[i].pinned) continue;
    list.splice(i, 1);
    spare--;
  }
  persist();
  return list[0];
}

function setPinned(ids, pinned) {
  for (const entry of load()) {
    if (ids.includes(entry.id)) entry.pinned = !!pinned;
  }
  persist();
}

function update(id, patch) {
  const list = load();
  const entry = list.find((item) => item.id === id);
  if (!entry) return null;
  Object.assign(entry, patch);
  persist();
  return entry;
}

// Several entries changed and the file written once: [[id, patch], ...].
function patchMany(patches) {
  const list = load();
  let changed = false;
  for (const [id, patch] of patches) {
    const entry = list.find((item) => item.id === id);
    if (!entry) continue;
    Object.assign(entry, patch);
    changed = true;
  }
  if (changed) persist();
}

// A capture that ended up under another name than the one it was promised.
function repath(from, to) {
  const moved = load().filter((item) => item.filePath === from);
  for (const entry of moved) entry.filePath = to;
  if (moved.length) persist();
}

function find(id) {
  return load().find((item) => item.id === id) ?? null;
}

function remove(id, deleteFile = false) {
  const list = load();
  const index = list.findIndex((item) => item.id === id);
  if (index === -1) return list;
  const [entry] = list.splice(index, 1);
  if (deleteFile && entry.filePath) {
    try {
      fs.rmSync(entry.filePath, { force: true });
    } catch (err) {
      console.error('[history] delete file failed', err);
    }
  }
  persist();
  return list;
}

// Files a capture has been promised but that are still being encoded. They are
// not on disk yet, and must not be mistaken for ones the user has deleted.
const pendingFiles = new Set();

// Entries whose file has been removed outside the app are dropped on read.
function list() {
  const items = load();
  const alive = items.filter(
    (item) => !item.filePath || pendingFiles.has(item.filePath) || fs.existsSync(item.filePath),
  );
  if (alive.length !== items.length) {
    cache = alive;
    persist();
  }
  return alive;
}

module.exports = { list, add, update, patchMany, repath, find, remove, setPinned, pendingFiles };

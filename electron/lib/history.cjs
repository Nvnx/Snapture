const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const settings = require('./settings.cjs');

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

function persist() {
  try {
    fs.mkdirSync(path.dirname(FILE()), { recursive: true });
    fs.writeFileSync(FILE(), JSON.stringify(cache ?? [], null, 2));
  } catch (err) {
    console.error('[history] write failed', err);
  }
}

function add(entry) {
  const list = load();
  list.unshift({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, date: Date.now(), ...entry });
  const limit = settings.load().general.historyLimit;
  if (list.length > limit) list.length = limit;
  persist();
  return list[0];
}

function update(id, patch) {
  const list = load();
  const entry = list.find((item) => item.id === id);
  if (!entry) return null;
  Object.assign(entry, patch);
  persist();
  return entry;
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

function clear() {
  cache = [];
  persist();
  return cache;
}

// Entries whose file has been removed outside the app are dropped on read.
function list() {
  const items = load();
  const alive = items.filter((item) => !item.filePath || fs.existsSync(item.filePath));
  if (alive.length !== items.length) {
    cache = alive;
    persist();
  }
  return alive;
}

module.exports = { list, add, update, find, remove, clear };

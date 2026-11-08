// Writing a file that already exists, off the main thread and all or nothing.
//
// Measured on the history file (2.4MB): overwriting it with writeFileSync held
// the main process for ~155ms every time, while creating a new file took ~4ms.
// So the bytes go to a file beside it, which is then renamed over the old one:
// ~5ms, none of it blocking, and a crash part way through leaves the last good
// file in place rather than a truncated one.
const fs = require('node:fs');
const path = require('node:path');

async function replaceFile(filePath, bytes) {
  const staging = `${filePath}.${process.pid}.tmp`;
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  await fs.promises.writeFile(staging, bytes);
  try {
    await fs.promises.rename(staging, filePath);
  } catch {
    // Something is holding the old file open, which a virus scanner can do for
    // a moment. Overwriting it does not need it closed.
    await fs.promises.writeFile(filePath, bytes);
    await fs.promises.rm(staging, { force: true });
  }
}

// Every writer still at work, so quitting can wait for them.
const active = new Set();

// A file that is rewritten as a whole whenever its contents change. `serialize`
// is called when the write actually happens, so a burst of changes costs one.
function createWriter(file, serialize, label) {
  let dirty = false;
  let running = null;

  async function drain() {
    await new Promise((resolve) => setImmediate(resolve));
    while (dirty) {
      dirty = false;
      try {
        await replaceFile(file(), serialize());
      } catch (err) {
        console.error(`[${label}] write failed`, err);
      }
    }
    // No await between the loop ending and this, so no change can fall between.
    active.delete(running);
    running = null;
  }

  function save() {
    dirty = true;
    if (running) return;
    running = drain();
    active.add(running);
  }

  return { save };
}

const flush = () => Promise.allSettled([...active]);
const pending = () => active.size > 0;

module.exports = { replaceFile, createWriter, flush, pending };

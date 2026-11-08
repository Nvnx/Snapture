const { app, clipboard, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const settings = require('./settings.cjs');
const history = require('./history.cjs');
const store = require('./store.cjs');
const toast = require('./toast.cjs');
const { encodeBitmap } = require('./png.cjs');
const codec = require('./codec.cjs');

const pad = (n, len = 2) => String(n).padStart(len, '0');

// ShareX-style filename tokens.
function expandPattern(pattern, meta = {}) {
  const now = new Date();
  const tokens = {
    '%Y': now.getFullYear(),
    '%M': pad(now.getMonth() + 1),
    '%D': pad(now.getDate()),
    '%h': pad(now.getHours()),
    '%m': pad(now.getMinutes()),
    '%s': pad(now.getSeconds()),
    '%ms': pad(now.getMilliseconds(), 3),
    '%width': meta.width ?? 0,
    '%height': meta.height ?? 0,
    '%pn': app.getName(),
    '%un': process.env.USERNAME ?? 'user',
    '%rn': Math.random().toString(36).slice(2, 8),
  };
  let out = pattern || '%Y-%M-%D_%h-%m-%s';
  // Longest tokens first so %ms is not eaten by %m.
  for (const key of Object.keys(tokens).sort((a, b) => b.length - a.length)) {
    out = out.split(key).join(String(tokens[key]));
  }
  return sanitize(out);
}

function sanitize(name) {
  return name.replace(/[<>:"/\\|?*]/g, '-').trim().slice(0, 180) || 'capture';
}

// Paths handed out but not yet written. The capture path picks a filename up
// front and encodes afterwards, so two captures a moment apart would otherwise
// be handed the same name - nothing is on disk yet for existsSync to see. The
// history shares the set, so it does not take a file still being encoded for
// one that has been deleted.
const reserved = history.pendingFiles;

function uniquePath(dir, base, ext) {
  let candidate = path.join(dir, `${base}.${ext}`);
  let counter = 1;
  while (fs.existsSync(candidate) || reserved.has(candidate)) {
    candidate = path.join(dir, `${base} (${counter++}).${ext}`);
  }
  return candidate;
}

function imageFromDataURL(dataURL) {
  return nativeImage.createFromDataURL(dataURL);
}

// A PNG data URL out of a renderer is already exactly the bytes we would write
// to disk. Decoding it and encoding it again costs over a tenth of a second on
// a large capture, so it is carried alongside the decoded image and written
// straight out whenever the configured format matches.
function pngFromDataURL(source) {
  if (typeof source !== 'string') return null;
  const comma = source.indexOf(',');
  if (comma < 0 || !/^data:image\/png;base64$/i.test(source.slice(0, comma))) return null;
  try {
    return Buffer.from(source.slice(comma + 1), 'base64');
  } catch {
    return null;
  }
}

// The extension a capture gets for the format chosen in Settings.
const EXTENSIONS = { png: 'png', jpg: 'jpg', jpeg: 'jpg', webp: 'webp' };
const extensionFor = (format) => EXTENSIONS[String(format).toLowerCase()] ?? 'png';

// The two formats nativeImage writes itself. WebP is not one of them: it goes
// through codec.cjs, and takes a moment that nothing here can wait for.
function encode(image, format, quality) {
  if (format === 'jpg' || format === 'jpeg') return { buffer: image.toJPEG(quality), ext: 'jpg' };
  return { buffer: image.toPNG(), ext: 'png' };
}

async function encodeWebp(image, quality, pixels = null) {
  const size = image.getSize();
  return codec.encodeWebp(pixels ?? image.toBitmap(), size.width, size.height, quality);
}

// Writes `image` to `filePath` in whichever format its extension asks for.
// `png` is used as-is when the encoded bytes are already in hand.
async function writeImageFile(filePath, image, png = null) {
  const cfg = settings.load();
  const ext = extensionFor(path.extname(filePath).slice(1));
  let buffer = ext === 'png' ? png : null;
  if (ext === 'webp') {
    buffer = await encodeWebp(image, cfg.webpQuality);
    if (!buffer) throw new Error('WebP encoding is not available.');
  }
  buffer ??= encode(image, ext, cfg.jpegQuality).buffer;
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  await fs.promises.writeFile(filePath, buffer);
  return filePath;
}

// Where this capture is going, decided without touching the pixels. Splitting
// the naming from the writing is what lets the capture path tell the user the
// file is theirs before the encode has run: a large PNG is a good tenth of a
// second and nothing is waiting on the file itself.
function planSave(meta = {}, size) {
  const cfg = settings.load();
  const dir = cfg.saveFolder;
  fs.mkdirSync(dir, { recursive: true });
  const ext = extensionFor(cfg.imageFormat);
  const base = expandPattern(cfg.fileNamePattern, { ...meta, width: size.width, height: size.height });
  const filePath = uniquePath(dir, base, ext);
  reserved.add(filePath);
  return { filePath, ext, quality: cfg.jpegQuality, webpQuality: cfg.webpQuality };
}

// A path in the save folder for something that is not a still - a recording -
// named by the same pattern and kept from being handed out twice until
// release() says it is on disk.
function planFile(size, ext) {
  const cfg = settings.load();
  fs.mkdirSync(cfg.saveFolder, { recursive: true });
  const base = expandPattern(cfg.fileNamePattern, size);
  const filePath = uniquePath(cfg.saveFolder, base, ext);
  reserved.add(filePath);
  return filePath;
}

const release = (filePath) => reserved.delete(filePath);

// Encodes and writes what planSave set aside. `png` is used as-is when we
// already hold the encoded bytes and the format matches.
function writePlanned(plan, image, png = null) {
  // WebP cannot be written in one go: the file follows a moment later.
  if (plan.ext === 'webp') {
    track(writeWebp(plan, image));
    return plan.filePath;
  }
  try {
    const buffer = png && plan.ext === 'png' ? png : encode(image, plan.ext, plan.quality).buffer;
    fs.writeFileSync(plan.filePath, buffer);
    return plan.filePath;
  } catch (err) {
    console.error('[tasks] save failed', err);
    notify('Could not save capture', err.message, { tone: 'warn' });
    return null;
  } finally {
    reserved.delete(plan.filePath);
  }
}

// Captures still on their way to disk, so quitting can wait for them.
const writing = new Set();

function track(job) {
  writing.add(job);
  job.finally(() => writing.delete(job));
}

// A WebP capture, encoded by the codec page. If that cannot be done the
// capture is not thrown away: it is written as a PNG beside where the WebP
// would have gone, and the library is pointed at that instead.
async function writeWebp(plan, image, pixels = null) {
  try {
    const bytes = await encodeWebp(image, plan.webpQuality, pixels);
    if (bytes) return await fs.promises.writeFile(plan.filePath, bytes);

    const { dir, name } = path.parse(plan.filePath);
    const fallback = uniquePath(dir, name, 'png');
    await fs.promises.writeFile(fallback, image.toPNG());
    history.repath(plan.filePath, fallback);
    notify('Saved as PNG instead', 'This capture could not be encoded as WebP.', { tone: 'warn', filePath: fallback });
  } catch (err) {
    console.error('[tasks] save failed', err);
    notify('Could not save capture', err.message, { tone: 'warn' });
  } finally {
    reserved.delete(plan.filePath);
  }
}

// The same job as writePlanned without holding up the main process: a PNG is
// encoded on a worker thread and the file written asynchronously, and a WebP
// by the codec page. JPEG stays on the synchronous path - it encodes several
// times faster and is not worth a thread.
//
// `pixels` is the capture's raw BGRA when the caller still has it, which saves
// asking the image for another copy. It is handed over for good: see
// encodeBitmap.
function writePlannedLater(plan, image, png = null, pixels = null) {
  if (plan.ext === 'webp') return track(writeWebp(plan, image, pixels));
  if (plan.ext !== 'png' || png) return setImmediate(() => writePlanned(plan, image, png));

  const size = image.getSize();
  const job = encodeBitmap(pixels ?? image.toBitmap(), size.width, size.height)
    .then((bytes) => fs.promises.writeFile(plan.filePath, bytes ?? image.toPNG()))
    .catch((err) => {
      console.error('[tasks] save failed', err);
      notify('Could not save capture', err.message, { tone: 'warn' });
    })
    .finally(() => {
      reserved.delete(plan.filePath);
      writing.delete(job);
    });
  writing.add(job);
}

const flush = () => Promise.allSettled([...writing, store.flush()]);
const hasPendingWrites = () => writing.size > 0 || store.pending();

function saveImage(image, meta = {}, png = null) {
  const size = image.getSize();
  const plan = planSave(meta, size);
  const filePath = writePlanned(plan, image, png);
  return { filePath, width: size.width, height: size.height };
}

function copyImage(image) {
  clipboard.writeImage(image);
}

function notify(title, body, options = {}) {
  toast.show({ title, body, ...options });
}

// Says exactly what was done with the capture, so the confirmation reflects
// the actions that actually ran rather than a generic "captured".
function describe(copied, filePath, size, redacted = 0) {
  const said = describePlain(copied, filePath, size);
  if (redacted) said.body = `${redacted} thing${redacted === 1 ? '' : 's'} hidden - ${said.body}`;
  return said;
}

function describePlain(copied, filePath, size) {
  const dimensions = `${size.width} x ${size.height}`;
  if (copied && filePath) {
    return { title: 'Copied to clipboard', body: `Saved as ${path.basename(filePath)}` };
  }
  if (copied) return { title: 'Copied to clipboard', body: dimensions };
  if (filePath) return { title: 'Saved', body: path.basename(filePath) };
  return { title: 'Captured', body: dimensions };
}

// A capture arrives as raw BGRA pixels from the region overlay, as encoded PNG
// bytes or a data URL from the editor, or as a nativeImage from the
// desktopCapturer fallback.
function toBuffer(src) {
  if (Buffer.isBuffer(src)) return src;
  if (ArrayBuffer.isView(src)) return Buffer.from(src.buffer, src.byteOffset, src.byteLength);
  return null;
}

const isBitmap = (src) => !!src && typeof src === 'object' && 'bitmap' in src && src.width > 0;

function toImage(src) {
  if (typeof src === 'string') return imageFromDataURL(src);
  // Raw pixels: no decode at all, which is the whole point of the overlay
  // handing them over this way.
  if (isBitmap(src)) {
    return nativeImage.createFromBitmap(toBuffer(src.bitmap), { width: src.width, height: src.height });
  }
  const buffer = toBuffer(src);
  return buffer ? nativeImage.createFromBuffer(buffer) : src;
}

// One decode, shared by everything downstream: the clipboard, the file on
// disk, the history thumbnail and the editor all work off this. `png` is the
// encoded bytes when we already have them, so the file on disk costs a write
// rather than a whole second encode.
//
// `pixels` is the raw BGRA the capture arrived as, when it arrived that way.
function decode(source) {
  const raw = isBitmap(source);
  return {
    image: toImage(source),
    png: raw ? null : toBuffer(source) ?? pngFromDataURL(source),
    pixels: raw ? toBuffer(source.bitmap) : null,
  };
}

// As wide as the history grid ever draws a card, and no wider: anything larger
// is encoded, stored as base64 and parsed back on every capture for nothing.
const THUMB_WIDTH = 360;

// JPEG, and the quicker resampler: a PNG thumbnail runs several times the size,
// and the history file holds two hundred of these, is rewritten on every
// capture and is sent to the main window whole.
function thumbnail(image, size) {
  const small = image.resize({ width: Math.min(THUMB_WIDTH, size.width), quality: 'good' });
  return `data:image/jpeg;base64,${small.toJPEG(80).toString('base64')}`;
}

// The pipeline every finished capture runs through, immediately at capture
// time so a capture is never lost by dismissing the editor.
//
// `options.copy` and `options.save` override the stored preferences for this
// one capture - the overlay's Copy button is clipboard only, whatever the
// settings say. `options.onEdit` puts an Edit button on the confirmation card.
function completeCapture(source, meta = {}, encoded = null, pixels = null, options = {}) {
  const cfg = settings.load();
  const image = toImage(source);
  const png = encoded ?? pngFromDataURL(source);
  const size = image.getSize();
  const result = { width: size.width, height: size.height, filePath: null, source: meta.source ?? 'region' };
  const copy = options.copy ?? cfg.afterCapture.copyToClipboard;
  const save = options.save ?? cfg.afterCapture.saveToFile;

  let plan = null;
  if (save) {
    try {
      plan = planSave(meta, size);
      result.filePath = plan.filePath;
    } catch (err) {
      console.error('[tasks] save failed', err);
      notify('Could not save capture', err.message, { tone: 'warn' });
    }
  }

  const entry = history.add({
    filePath: result.filePath,
    width: result.width,
    height: result.height,
    source: result.source,
    thumbnail: thumbnail(image, size),
  });

  const said = describe(copy, result.filePath, size, meta.redacted);
  notify(said.title, said.body, { filePath: result.filePath, thumbnail: entry.thumbnail, onEdit: options.onEdit });

  // The clipboard takes the main process ~55ms on a whole monitor, so the card
  // goes out first and is not held behind it. Then the bytes go to disk: the
  // clipboard holds the picture and the editor works off the decoded image, so
  // the one thing still waiting on the encode is the file itself.
  setImmediate(() => {
    if (copy) copyImage(image);
    if (plan) writePlannedLater(plan, image, png, pixels);
  });

  return { ...result, entry };
}

// Writing an edited capture back over the file the original was saved to, so
// the history entry stays a single item rather than piling up duplicates.
function updateCapture(entryId, source, meta = {}) {
  const cfg = settings.load();
  const image = toImage(source);
  const png = pngFromDataURL(source);
  const size = image.getSize();
  const entry = history.find(entryId);

  if (cfg.afterCapture.copyToClipboard) copyImage(image);

  let filePath = entry?.filePath ?? null;
  if (filePath) {
    try {
      const ext = extensionFor(path.extname(filePath).slice(1));
      if (ext === 'webp') {
        // The old file stays where it is until the new one has been encoded.
        track(
          writeImageFile(filePath, image).catch((err) => {
            console.error('[tasks] rewrite failed', err);
            notify('Could not save the edit', err.message, { tone: 'warn' });
          }),
        );
      } else {
        const bytes = png && ext === 'png' ? png : encode(image, ext, cfg.jpegQuality).buffer;
        track(
          store.replaceFile(filePath, bytes).catch((err) => {
            console.error('[tasks] rewrite failed', err);
            notify('Could not save the edit', err.message, { tone: 'warn' });
          }),
        );
      }
    } catch (err) {
      console.error('[tasks] rewrite failed', err);
      filePath = null;
    }
  }

  if (!filePath && cfg.afterCapture.saveToFile) {
    try {
      filePath = saveImage(image, meta, png).filePath;
    } catch (err) {
      console.error('[tasks] save failed', err);
    }
  }

  const updated = entry
    ? history.update(entryId, {
        filePath,
        width: size.width,
        height: size.height,
        edited: true,
        thumbnail: thumbnail(image, size),
      })
    : history.add({
        filePath,
        width: size.width,
        height: size.height,
        edited: true,
        source: meta.source ?? 'edit',
        thumbnail: thumbnail(image, size),
      });

  notify(
    cfg.afterCapture.copyToClipboard ? 'Copied to clipboard' : 'Saved',
    filePath ? path.basename(filePath) : `${size.width} x ${size.height}`,
    { filePath, thumbnail: updated?.thumbnail },
  );

  return { filePath, width: size.width, height: size.height, entry: updated };
}

module.exports = {
  decode,
  completeCapture,
  updateCapture,
  saveImage,
  copyImage,
  imageFromDataURL,
  expandPattern,
  notify,
  extensionFor,
  writeImageFile,
  planFile,
  release,
  flush,
  hasPendingWrites,
};

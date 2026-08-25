const { app, clipboard, nativeImage, Notification, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const settings = require('./settings.cjs');
const history = require('./history.cjs');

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

function uniquePath(dir, base, ext) {
  let candidate = path.join(dir, `${base}.${ext}`);
  let counter = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${base} (${counter++}).${ext}`);
  }
  return candidate;
}

function imageFromDataURL(dataURL) {
  return nativeImage.createFromDataURL(dataURL);
}

function encode(image, format, quality) {
  if (format === 'jpg' || format === 'jpeg') return { buffer: image.toJPEG(quality), ext: 'jpg' };
  // Electron ships no WebP encoder, so PNG is the lossless fallback.
  return { buffer: image.toPNG(), ext: 'png' };
}

function saveImage(image, meta = {}) {
  const cfg = settings.load();
  const dir = cfg.saveFolder;
  fs.mkdirSync(dir, { recursive: true });
  const size = image.getSize();
  const { buffer, ext } = encode(image, cfg.imageFormat, cfg.jpegQuality);
  const base = expandPattern(cfg.fileNamePattern, { ...meta, width: size.width, height: size.height });
  const filePath = uniquePath(dir, base, ext);
  fs.writeFileSync(filePath, buffer);
  return { filePath, width: size.width, height: size.height, bytes: buffer.length };
}

function copyImage(image) {
  clipboard.writeImage(image);
}

function notify(title, body, filePath) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body, silent: !settings.load().afterCapture.playSound });
  if (filePath) n.on('click', () => shell.showItemInFolder(filePath));
  n.show();
}

const toImage = (src) => (typeof src === 'string' ? imageFromDataURL(src) : src);

function thumbnail(image, size) {
  return image.resize({ width: Math.min(360, size.width) }).toDataURL();
}

// The pipeline every finished capture runs through, immediately at capture
// time so a capture is never lost by dismissing the editor.
function completeCapture(source, meta = {}) {
  const cfg = settings.load();
  const image = toImage(source);
  const size = image.getSize();
  const result = { width: size.width, height: size.height, filePath: null, source: meta.source ?? 'region' };

  if (cfg.afterCapture.copyToClipboard) copyImage(image);

  if (cfg.afterCapture.saveToFile) {
    try {
      const saved = saveImage(image, meta);
      result.filePath = saved.filePath;
      result.bytes = saved.bytes;
    } catch (err) {
      console.error('[tasks] save failed', err);
      notify('NanoCapture', `Could not save capture: ${err.message}`);
    }
  }

  const entry = history.add({
    filePath: result.filePath,
    width: result.width,
    height: result.height,
    source: result.source,
    thumbnail: thumbnail(image, size),
  });

  if (cfg.afterCapture.showNotification) {
    notify(
      'Capture complete',
      result.filePath ? path.basename(result.filePath) : `${result.width} x ${result.height} copied to clipboard`,
      result.filePath,
    );
  }

  return { ...result, entry };
}

// Writing an edited capture back over the file the original was saved to, so
// the history entry stays a single item rather than piling up duplicates.
function updateCapture(entryId, source, meta = {}) {
  const cfg = settings.load();
  const image = toImage(source);
  const size = image.getSize();
  const entry = history.find(entryId);

  if (cfg.afterCapture.copyToClipboard) copyImage(image);

  let filePath = entry?.filePath ?? null;
  if (filePath) {
    try {
      const ext = path.extname(filePath).toLowerCase().replace('.', '');
      const { buffer } = encode(image, ext, cfg.jpegQuality);
      fs.writeFileSync(filePath, buffer);
    } catch (err) {
      console.error('[tasks] rewrite failed', err);
      filePath = null;
    }
  }

  if (!filePath && cfg.afterCapture.saveToFile) {
    try {
      filePath = saveImage(image, meta).filePath;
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

  return { filePath, width: size.width, height: size.height, entry: updated };
}

module.exports = {
  completeCapture,
  updateCapture,
  saveImage,
  copyImage,
  imageFromDataURL,
  expandPattern,
  notify,
  encode,
};

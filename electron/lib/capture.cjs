const { desktopCapturer, screen, nativeImage } = require('electron');

// Renderers receive raw BGRA pixels; PNG encoding a whole desktop was the
// single biggest source of delay before the region overlay appeared.
function toTransfer(image) {
  const size = image.getSize();
  return { bitmap: image.toBitmap(), width: size.width, height: size.height };
}

// desktopCapturer hands back one source per monitor. We always request the
// thumbnail at the monitor's true pixel size so nothing is downscaled.
async function grabDisplays() {
  const displays = screen.getAllDisplays();
  const maxWidth = Math.max(...displays.map((d) => Math.round(d.size.width * d.scaleFactor)));
  const maxHeight = Math.max(...displays.map((d) => Math.round(d.size.height * d.scaleFactor)));

  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: maxWidth, height: maxHeight },
    fetchWindowIcons: false,
  });

  return displays.map((display, index) => {
    const source =
      sources.find((s) => String(s.display_id) === String(display.id)) ?? sources[index] ?? sources[0];
    const image = source ? source.thumbnail : nativeImage.createEmpty();
    const size = image.getSize();
    return {
      id: display.id,
      bounds: display.bounds, // DIP coordinates in the virtual desktop
      scaleFactor: display.scaleFactor,
      pixelWidth: size.width,
      pixelHeight: size.height,
      image,
    };
  });
}

// The union of every monitor, in DIP coordinates.
function virtualBounds() {
  const displays = screen.getAllDisplays();
  const x = Math.min(...displays.map((d) => d.bounds.x));
  const y = Math.min(...displays.map((d) => d.bounds.y));
  const right = Math.max(...displays.map((d) => d.bounds.x + d.bounds.width));
  const bottom = Math.max(...displays.map((d) => d.bounds.y + d.bounds.height));
  return { x, y, width: right - x, height: bottom - y };
}

function displayAt(point) {
  return screen.getDisplayNearestPoint(point);
}

// Crops a DIP rectangle out of a single monitor's grab, at native resolution.
function cropDisplay(grab, dipRect) {
  const scale = grab.pixelWidth / grab.bounds.width;
  const rect = {
    x: Math.round((dipRect.x - grab.bounds.x) * scale),
    y: Math.round((dipRect.y - grab.bounds.y) * scale),
    width: Math.round(dipRect.width * scale),
    height: Math.round(dipRect.height * scale),
  };
  rect.x = Math.max(0, Math.min(rect.x, grab.pixelWidth - 1));
  rect.y = Math.max(0, Math.min(rect.y, grab.pixelHeight - 1));
  rect.width = Math.max(1, Math.min(rect.width, grab.pixelWidth - rect.x));
  rect.height = Math.max(1, Math.min(rect.height, grab.pixelHeight - rect.y));
  return grab.image.crop(rect);
}

async function captureFullscreen() {
  const cursor = screen.getCursorScreenPoint();
  const display = displayAt(cursor);
  const grabs = await grabDisplays();
  const grab = grabs.find((g) => g.id === display.id) ?? grabs[0];
  return { image: grab.image, bounds: grab.bounds };
}

// Where a monitor sits in physical pixels. Monitors can run at different
// scales, so each one is converted on its own rather than scaling the desk.
function pixelBounds(display) {
  try {
    return screen.dipToScreenRect(null, display.bounds);
  } catch {
    return display.bounds;
  }
}

// The whole desk, every monitor at its own resolution, as Windows lays them
// out. Where the monitors do not line up, the gap is black.
function deskPixels(displays = screen.getAllDisplays()) {
  const rects = displays.map(pixelBounds);
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  const right = Math.max(...rects.map((r) => r.x + r.width));
  const bottom = Math.max(...rects.map((r) => r.y + r.height));
  return { x, y, width: right - x, height: bottom - y };
}

// Every monitor in one picture, put together from the desktopCapturer grabs:
// the slow road, for when the helper is not running.
async function captureAllDisplays() {
  const displays = screen.getAllDisplays();
  const desk = deskPixels(displays);
  const grabs = await grabDisplays();
  const stride = desk.width * 4;
  const bitmap = Buffer.alloc(stride * desk.height, Buffer.from([0, 0, 0, 255]));
  for (const grab of grabs) {
    const display = displays.find((d) => d.id === grab.id);
    if (!display || grab.image.isEmpty()) continue;
    const at = pixelBounds(display);
    const left = at.x - desk.x;
    const top = at.y - desk.y;
    const width = Math.min(grab.pixelWidth, desk.width - left);
    const height = Math.min(grab.pixelHeight, desk.height - top);
    if (left < 0 || top < 0 || width <= 0 || height <= 0) continue;
    const pixels = grab.image.toBitmap();
    for (let row = 0; row < height; row += 1) {
      const from = row * grab.pixelWidth * 4;
      pixels.copy(bitmap, (top + row) * stride + left * 4, from, from + width * 4);
    }
  }
  return { bitmap, width: desk.width, height: desk.height };
}

async function captureRect(dipRect) {
  const grabs = await grabDisplays();
  const centre = { x: dipRect.x + dipRect.width / 2, y: dipRect.y + dipRect.height / 2 };
  const display = displayAt(centre);
  const grab = grabs.find((g) => g.id === display.id) ?? grabs[0];
  return { image: cropDisplay(grab, dipRect), bounds: dipRect };
}

module.exports = {
  grabDisplays,
  virtualBounds,
  displayAt,
  cropDisplay,
  captureFullscreen,
  captureRect,
  captureAllDisplays,
  deskPixels,
  toTransfer,
};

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
  toTransfer,
};

const { desktopCapturer, screen } = require('electron');
const grabber = require('./grabber.cjs');

// desktopCapturer.getSources costs 300-700ms on this kind of setup, almost all
// of it in opening the capturers rather than copying pixels - asking for no
// thumbnail at all still costs ~300ms. So it is called once for the source ids
// and never on the capture path; the overlay keeps live streams for those ids
// and pulls a frame in about a millisecond.
let cache = [];
let inFlight = null;

function pair(displays, sources) {
  return displays.map((display, index) => {
    const source =
      sources.find((s) => String(s.display_id) === String(display.id)) ?? sources[index] ?? sources[0];
    return {
      displayId: display.id,
      sourceId: source ? source.id : null,
      bounds: display.bounds,
      // The same rectangle in real pixels, which is what the capture helper
      // counts in.
      pixelRect: grabber.toPixels(display.bounds),
      scaleFactor: display.scaleFactor,
      pixelWidth: Math.round(display.size.width * display.scaleFactor),
      pixelHeight: Math.round(display.size.height * display.scaleFactor),
    };
  });
}

async function refresh() {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    try {
      const sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: 0, height: 0 },
        fetchWindowIcons: false,
      });
      cache = pair(screen.getAllDisplays(), sources);
    } catch (err) {
      console.error('[sources] enumeration failed', err);
    } finally {
      inFlight = null;
    }
    return cache;
  })();
  return inFlight;
}

// Whatever we already know, without waiting.
function cached() {
  return cache;
}

// Where the monitors are, with no capture source ids: all the capture helper
// needs, and free to ask for.
function layout() {
  return pair(screen.getAllDisplays(), []);
}

// The monitor layout can change under us; the ids have to be looked up again.
// Windows reports these in bursts - a single resolution change can fire
// display-metrics-changed a dozen times - and each refresh spends a few hundred
// milliseconds in the browser process opening capturers, so settle first.
let settle = null;

function watch() {
  for (const event of ['display-added', 'display-removed', 'display-metrics-changed']) {
    screen.on(event, () => {
      cache = [];
      clearTimeout(settle);
      settle = setTimeout(() => refresh(), 400);
    });
  }
}

module.exports = { refresh, cached, layout, watch };

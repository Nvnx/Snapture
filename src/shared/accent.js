// Applies the Windows accent colour to the CSS custom properties every page
// draws from. A raw system accent can be very dark or very light, so it is
// nudged into a range that stays legible on the app's dark surfaces, and the
// "ink" colour used on top of accent fills is chosen to contrast with it.

const FALLBACK = '#4cc2ff';

function parse(hex) {
  const value = String(hex ?? '').replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(value)) return null;
  return {
    r: parseInt(value.slice(0, 2), 16),
    g: parseInt(value.slice(2, 4), 16),
    b: parseInt(value.slice(4, 6), 16),
  };
}

const toHex = ({ r, g, b }) =>
  `#${[r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;

// Perceived brightness, 0..1.
function luminance({ r, g, b }) {
  const channel = (v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

const mix = (a, b, t) => ({
  r: a.r + (b.r - a.r) * t,
  g: a.g + (b.g - a.g) * t,
  b: a.b + (b.b - a.b) * t,
});

const WHITE = { r: 255, g: 255, b: 255 };
const BLACK = { r: 0, g: 0, b: 0 };

export function accentPalette(hex) {
  const base = parse(hex) ?? parse(FALLBACK);
  let tone = base;

  // Lift very dark accents so they read against the dark chrome, and pull very
  // light ones back so white text on them is still possible.
  const lum = luminance(base);
  if (lum < 0.14) tone = mix(base, WHITE, Math.min(0.55, (0.14 - lum) * 3.2));
  else if (lum > 0.72) tone = mix(base, BLACK, Math.min(0.35, (lum - 0.72) * 1.6));

  // 0.35 rather than a mid-point: mid-tone accents still need dark ink to stay
  // readable, and white-on-olive was the case that pushed this down.
  const ink = luminance(tone) > 0.35 ? '#10131a' : '#ffffff';
  return {
    accent: toHex(tone),
    ink,
    soft: toHex(mix(tone, { r: 22, g: 24, b: 28 }, 0.72)),
  };
}

export function applyAccent(hex, root = document.documentElement) {
  const palette = accentPalette(hex);
  root.style.setProperty('--accent', palette.accent);
  root.style.setProperty('--accent-ink', palette.ink);
  root.style.setProperty('--accent-soft', palette.soft);
  return palette;
}

// Applies the current accent and keeps following it if it changes in Windows.
export async function followSystemAccent(onChange) {
  const apply = (data) => {
    const palette = applyAccent(data?.accent);
    onChange?.(palette, data);
  };
  apply(await window.snapture.theme.get());
  window.snapture.theme.onChanged(apply);
}

// The annotation document: an ordered list of shapes drawn over the capture.
// Everything lives in image-pixel coordinates so exports are always native size.

let nextId = 1;

export const SHAPES_WITH_BOX = new Set(['rect', 'ellipse', 'blur', 'pixelate', 'spotlight', 'crop']);
export const SHAPES_WITH_ENDS = new Set(['line', 'arrow']);

export function createObject(type, style, patch = {}) {
  return {
    id: nextId++,
    type,
    x: 0,
    y: 0,
    w: 0,
    h: 0,
    points: [],
    text: '',
    number: 1,
    style: { ...style },
    ...patch,
  };
}

export function normalized(obj) {
  if (SHAPES_WITH_ENDS.has(obj.type)) return obj;
  const x = obj.w < 0 ? obj.x + obj.w : obj.x;
  const y = obj.h < 0 ? obj.y + obj.h : obj.y;
  return { ...obj, x, y, w: Math.abs(obj.w), h: Math.abs(obj.h) };
}

export function bounds(obj) {
  if (obj.type === 'pen' || obj.type === 'highlighter') {
    const xs = obj.points.map((p) => p.x);
    const ys = obj.points.map((p) => p.y);
    const pad = obj.style.width / 2 + 2;
    return {
      x: Math.min(...xs) - pad,
      y: Math.min(...ys) - pad,
      w: Math.max(...xs) - Math.min(...xs) + pad * 2,
      h: Math.max(...ys) - Math.min(...ys) + pad * 2,
    };
  }
  if (obj.type === 'text') {
    return { x: obj.x, y: obj.y, w: obj.w || 10, h: obj.h || obj.style.fontSize };
  }
  if (obj.type === 'counter') {
    const r = counterRadius(obj);
    return { x: obj.x - r, y: obj.y - r, w: r * 2, h: r * 2 };
  }
  const n = normalized(obj);
  if (SHAPES_WITH_ENDS.has(obj.type)) {
    return {
      x: Math.min(obj.x, obj.x + obj.w),
      y: Math.min(obj.y, obj.y + obj.h),
      w: Math.abs(obj.w),
      h: Math.abs(obj.h),
    };
  }
  return { x: n.x, y: n.y, w: n.w, h: n.h };
}

export function counterRadius(obj) {
  return Math.max(14, obj.style.fontSize * 0.9);
}

export function translate(obj, dx, dy) {
  if (obj.points.length) {
    obj.points = obj.points.map((p) => ({ x: p.x + dx, y: p.y + dy }));
    return obj;
  }
  obj.x += dx;
  obj.y += dy;
  return obj;
}

/* --------------------------------------------------------------- drawing */

function applyShadow(ctx, obj) {
  if (!obj.style.shadow) return;
  ctx.shadowColor = 'rgba(0,0,0,0.45)';
  ctx.shadowBlur = Math.max(4, obj.style.width * 1.5);
  ctx.shadowOffsetY = 1;
}

function clearShadow(ctx) {
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
}

function roundRectPath(ctx, x, y, w, h, r) {
  const radius = Math.max(0, Math.min(r, Math.min(w, h) / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function strokeAndFill(ctx, obj) {
  const { fill, stroke, width } = obj.style;
  if (fill && fill !== 'transparent') {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  if (width > 0 && stroke && stroke !== 'transparent') {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = width;
    ctx.stroke();
  }
}

function drawPolyline(ctx, points) {
  if (points.length < 2) {
    if (points.length === 1) {
      ctx.beginPath();
      ctx.arc(points[0].x, points[0].y, 0.5, 0, Math.PI * 2);
    }
    return;
  }
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length - 1; i += 1) {
    const mid = { x: (points[i].x + points[i + 1].x) / 2, y: (points[i].y + points[i + 1].y) / 2 };
    ctx.quadraticCurveTo(points[i].x, points[i].y, mid.x, mid.y);
  }
  ctx.lineTo(points[points.length - 1].x, points[points.length - 1].y);
}

function drawArrowHead(ctx, from, to, size, color) {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const spread = Math.PI / 7;
  ctx.beginPath();
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(to.x - size * Math.cos(angle - spread), to.y - size * Math.sin(angle - spread));
  ctx.lineTo(to.x - size * 0.6 * Math.cos(angle), to.y - size * 0.6 * Math.sin(angle));
  ctx.lineTo(to.x - size * Math.cos(angle + spread), to.y - size * Math.sin(angle + spread));
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

// Pixel effects read back whatever has been composited so far, so they blur or
// pixelate the annotations underneath them too, exactly like ShareX.
function drawPixelEffect(ctx, obj, canvas) {
  const b = normalized(obj);
  const x = Math.round(b.x);
  const y = Math.round(b.y);
  const w = Math.round(b.w);
  const h = Math.round(b.h);
  if (w < 2 || h < 2) return;

  if (obj.type === 'pixelate') {
    const size = Math.max(2, obj.style.amount || 12);
    const sw = Math.max(1, Math.round(w / size));
    const sh = Math.max(1, Math.round(h / size));
    const small = document.createElement('canvas');
    small.width = sw;
    small.height = sh;
    const sc = small.getContext('2d');
    sc.imageSmoothingEnabled = true;
    sc.drawImage(canvas, x, y, w, h, 0, 0, sw, sh);
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(small, 0, 0, sw, sh, x, y, w, h);
    ctx.restore();
    return;
  }

  const radius = Math.max(1, obj.style.amount || 12);
  const pad = radius * 2;
  const temp = document.createElement('canvas');
  temp.width = w + pad * 2;
  temp.height = h + pad * 2;
  const tc = temp.getContext('2d');
  // Sample a padded area so the blur does not fade out at the edges.
  tc.drawImage(canvas, x - pad, y - pad, w + pad * 2, h + pad * 2, 0, 0, w + pad * 2, h + pad * 2);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.filter = `blur(${radius}px)`;
  ctx.drawImage(temp, x - pad, y - pad);
  ctx.filter = 'none';
  ctx.restore();
}

function drawText(ctx, obj, measureOnly = false) {
  const { fontSize, fontFamily, stroke, fill, bold, italic } = obj.style;
  ctx.font = `${italic ? 'italic ' : ''}${bold ? '600 ' : ''}${fontSize}px "${fontFamily}", "Segoe UI", sans-serif`;
  ctx.textBaseline = 'top';
  const lines = (obj.text || '').split('\n');
  const lineHeight = fontSize * 1.25;
  const width = Math.max(...lines.map((line) => ctx.measureText(line).width), 8);
  obj.w = width;
  obj.h = lineHeight * lines.length;
  if (measureOnly) return;

  const padding = fontSize * 0.25;
  if (fill && fill !== 'transparent') {
    ctx.fillStyle = fill;
    roundRectPath(ctx, obj.x - padding, obj.y - padding, obj.w + padding * 2, obj.h + padding * 2, padding);
    ctx.fill();
  }
  applyShadow(ctx, obj);
  ctx.fillStyle = stroke;
  lines.forEach((line, index) => ctx.fillText(line, obj.x, obj.y + index * lineHeight));
  clearShadow(ctx);
}

function drawCounter(ctx, obj) {
  const r = counterRadius(obj);
  applyShadow(ctx, obj);
  ctx.beginPath();
  ctx.arc(obj.x, obj.y, r, 0, Math.PI * 2);
  ctx.fillStyle = obj.style.stroke;
  ctx.fill();
  clearShadow(ctx);
  ctx.fillStyle = obj.style.counterText || '#ffffff';
  ctx.font = `600 ${Math.round(r * 1.1)}px "Segoe UI", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(obj.number), obj.x, obj.y + 1);
  ctx.textAlign = 'start';
  ctx.textBaseline = 'alphabetic';
}

export function drawObject(ctx, obj, canvas) {
  ctx.save();
  ctx.globalAlpha = obj.style.opacity ?? 1;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  switch (obj.type) {
    case 'rect': {
      const n = normalized(obj);
      applyShadow(ctx, obj);
      roundRectPath(ctx, n.x, n.y, n.w, n.h, obj.style.radius ?? 0);
      strokeAndFill(ctx, obj);
      break;
    }
    case 'ellipse': {
      const n = normalized(obj);
      applyShadow(ctx, obj);
      ctx.beginPath();
      ctx.ellipse(n.x + n.w / 2, n.y + n.h / 2, Math.max(1, n.w / 2), Math.max(1, n.h / 2), 0, 0, Math.PI * 2);
      strokeAndFill(ctx, obj);
      break;
    }
    case 'line': {
      applyShadow(ctx, obj);
      ctx.beginPath();
      ctx.moveTo(obj.x, obj.y);
      ctx.lineTo(obj.x + obj.w, obj.y + obj.h);
      ctx.strokeStyle = obj.style.stroke;
      ctx.lineWidth = obj.style.width;
      ctx.stroke();
      break;
    }
    case 'arrow': {
      applyShadow(ctx, obj);
      const from = { x: obj.x, y: obj.y };
      const to = { x: obj.x + obj.w, y: obj.y + obj.h };
      const head = Math.max(10, obj.style.width * 3.2);
      const angle = Math.atan2(to.y - from.y, to.x - from.x);
      const shaftEnd = { x: to.x - head * 0.55 * Math.cos(angle), y: to.y - head * 0.55 * Math.sin(angle) };
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(shaftEnd.x, shaftEnd.y);
      ctx.strokeStyle = obj.style.stroke;
      ctx.lineWidth = obj.style.width;
      ctx.stroke();
      drawArrowHead(ctx, from, to, head, obj.style.stroke);
      break;
    }
    case 'pen': {
      applyShadow(ctx, obj);
      drawPolyline(ctx, obj.points);
      ctx.strokeStyle = obj.style.stroke;
      ctx.lineWidth = obj.style.width;
      ctx.stroke();
      break;
    }
    case 'highlighter': {
      ctx.globalCompositeOperation = 'multiply';
      ctx.globalAlpha = 0.45 * (obj.style.opacity ?? 1);
      ctx.lineCap = 'butt';
      drawPolyline(ctx, obj.points);
      ctx.strokeStyle = obj.style.stroke;
      ctx.lineWidth = Math.max(obj.style.width * 3, 12);
      ctx.stroke();
      break;
    }
    case 'spotlight': {
      // Darkens everything except the chosen rectangle.
      const n = normalized(obj);
      ctx.fillStyle = `rgba(0,0,0,${obj.style.amount ?? 0.55})`;
      ctx.beginPath();
      ctx.rect(0, 0, canvas.width, canvas.height);
      roundRectPath(ctx, n.x, n.y, n.w, n.h, obj.style.radius ?? 0);
      ctx.fill('evenodd');
      break;
    }
    case 'blur':
    case 'pixelate':
      drawPixelEffect(ctx, obj, canvas);
      break;
    case 'text':
      drawText(ctx, obj);
      break;
    case 'counter':
      drawCounter(ctx, obj);
      break;
    default:
      break;
  }
  ctx.restore();
}

export function renderScene(ctx, canvas, image, objects, skipId = null) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  for (const obj of objects) {
    if (obj.id === skipId) continue;
    drawObject(ctx, obj, canvas);
  }
}

/* ----------------------------------------------------------- hit testing */

function pointNearSegment(pt, a, b, tolerance) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq === 0 ? 0 : Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / lengthSq));
  const px = a.x + t * dx;
  const py = a.y + t * dy;
  return Math.hypot(pt.x - px, pt.y - py) <= tolerance;
}

export function hitTest(obj, pt, tolerance = 6) {
  const b = bounds(obj);
  switch (obj.type) {
    case 'line':
    case 'arrow':
      return pointNearSegment(
        pt,
        { x: obj.x, y: obj.y },
        { x: obj.x + obj.w, y: obj.y + obj.h },
        Math.max(tolerance, obj.style.width),
      );
    case 'pen':
    case 'highlighter': {
      const width = Math.max(tolerance, obj.style.width);
      for (let i = 1; i < obj.points.length; i += 1) {
        if (pointNearSegment(pt, obj.points[i - 1], obj.points[i], width)) return true;
      }
      return obj.points.length === 1 && Math.hypot(pt.x - obj.points[0].x, pt.y - obj.points[0].y) <= width;
    }
    case 'counter':
      return Math.hypot(pt.x - obj.x, pt.y - obj.y) <= counterRadius(obj) + 2;
    case 'ellipse': {
      const n = normalized(obj);
      const rx = Math.max(1, n.w / 2);
      const ry = Math.max(1, n.h / 2);
      const nx = (pt.x - (n.x + rx)) / rx;
      const ny = (pt.y - (n.y + ry)) / ry;
      const d = nx * nx + ny * ny;
      const filled = obj.style.fill && obj.style.fill !== 'transparent';
      if (filled) return d <= 1.05;
      const inner = Math.max(0, 1 - (obj.style.width + tolerance) / Math.min(rx, ry));
      return d <= 1.15 && d >= inner * inner;
    }
    case 'rect': {
      const filled = obj.style.fill && obj.style.fill !== 'transparent';
      const outside = pt.x < b.x - tolerance || pt.x > b.x + b.w + tolerance || pt.y < b.y - tolerance || pt.y > b.y + b.h + tolerance;
      if (outside) return false;
      if (filled) return true;
      const innerPad = obj.style.width + tolerance;
      return !(
        pt.x > b.x + innerPad &&
        pt.x < b.x + b.w - innerPad &&
        pt.y > b.y + innerPad &&
        pt.y < b.y + b.h - innerPad
      );
    }
    default:
      return pt.x >= b.x - tolerance && pt.x <= b.x + b.w + tolerance && pt.y >= b.y - tolerance && pt.y <= b.y + b.h + tolerance;
  }
}

export function topmostAt(objects, pt, tolerance) {
  for (let i = objects.length - 1; i >= 0; i -= 1) {
    if (hitTest(objects[i], pt, tolerance)) return objects[i];
  }
  return null;
}

export function measureText(ctx, obj) {
  drawText(ctx, obj, true);
  return { w: obj.w, h: obj.h };
}

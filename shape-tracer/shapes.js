// Shape model shared by tracer, rasterizer, code generator and editor.
// Coordinates are in source-image pixels (floats). Types:
//   rect     { x, y, w, h }
//   rrect    { x, y, w, h, r }          r = corner radius in px
//   ellipse  { x, y, w, h }             inscribed in the box
//   polygon  { points: [{x, y}, ...] }  closed
//   polyline { points: [{x, y}, ...] }  open, stroke only
// Every shape also has fill ('#rrggbb' | null) and stroke ('#rrggbb' | null).

export const BOX_TYPES = new Set(['rect', 'rrect', 'ellipse']);
export const isBox = s => BOX_TYPES.has(s.type);
export const isClosed = s => s.type !== 'polyline';

export function shapeBBox(s) {
  if (isBox(s)) return { x0: s.x, y0: s.y, x1: s.x + s.w, y1: s.y + s.h };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of s.points) {
    x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
  }
  return { x0, y0, x1, y1 };
}

export function bounds(shapes) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of shapes) {
    const b = shapeBBox(s);
    x0 = Math.min(x0, b.x0); y0 = Math.min(y0, b.y0);
    x1 = Math.max(x1, b.x1); y1 = Math.max(y1, b.y1);
  }
  return shapes.length ? { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 } : null;
}

// Closed outline as a point list (arcs/ellipses polygonized).
export function toPolygon(s) {
  if (s.type === 'polygon' || s.type === 'polyline') return s.points;
  const { x, y, w, h } = s;
  if (s.type === 'rect') return [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
  if (s.type === 'ellipse') {
    const cx = x + w / 2, cy = y + h / 2, n = 48, pts = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      pts.push({ x: cx + Math.cos(a) * w / 2, y: cy + Math.sin(a) * h / 2 });
    }
    return pts;
  }
  // rrect
  const r = Math.max(0, Math.min(s.r, w / 2, h / 2)), pts = [], n = 8;
  const corners = [
    [x + w - r, y + r, -Math.PI / 2], [x + w - r, y + h - r, 0],
    [x + r, y + h - r, Math.PI / 2], [x + r, y + r, Math.PI],
  ];
  for (const [cx, cy, a0] of corners)
    for (let i = 0; i <= n; i++) {
      const a = a0 + (i / n) * Math.PI / 2;
      pts.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
    }
  return pts;
}

export function pointInPolygon(pts, px, py) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a.y > py) !== (b.y > py) && px < (b.x - a.x) * (py - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export function distToSegment(px, py, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, len2 = dx * dx + dy * dy;
  let t = len2 ? ((px - a.x) * dx + (py - a.y) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
}

export function distToOutline(pts, px, py, closed) {
  let d = Infinity;
  const n = pts.length, last = closed ? n : n - 1;
  for (let i = 0; i < last; i++) d = Math.min(d, distToSegment(px, py, pts[i], pts[(i + 1) % n]));
  return d;
}

export function hitTest(s, px, py, tol) {
  const pts = toPolygon(s);
  if (isClosed(s) && s.fill && pointInPolygon(pts, px, py)) return true;
  return distToOutline(pts, px, py, isClosed(s)) <= tol;
}

// Drag handles: box corners, or polygon/polyline vertices.
export function handles(s) {
  if (isBox(s)) return [
    { id: 'nw', x: s.x, y: s.y }, { id: 'ne', x: s.x + s.w, y: s.y },
    { id: 'sw', x: s.x, y: s.y + s.h }, { id: 'se', x: s.x + s.w, y: s.y + s.h },
  ];
  return s.points.map((p, i) => ({ id: i, x: p.x, y: p.y }));
}

export function moveHandle(s, id, px, py) {
  if (!isBox(s)) { s.points[id] = { x: px, y: py }; return; }
  const x1 = s.x + s.w, y1 = s.y + s.h;
  let nx0 = s.x, ny0 = s.y, nx1 = x1, ny1 = y1;
  if (id.includes('w')) nx0 = px; else nx1 = px;
  if (id.includes('n')) ny0 = py; else ny1 = py;
  s.x = Math.min(nx0, nx1); s.y = Math.min(ny0, ny1);
  s.w = Math.abs(nx1 - nx0); s.h = Math.abs(ny1 - ny0);
}

export function translate(s, dx, dy) {
  if (isBox(s)) { s.x += dx; s.y += dy; return; }
  s.points = s.points.map(p => ({ x: p.x + dx, y: p.y + dy }));
}

export const cloneShapes = shapes => JSON.parse(JSON.stringify(shapes));

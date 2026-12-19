// Rasterize shapes into crisp pixel art at a target size (no anti-aliasing).
// The bounding box of all shapes is mapped onto the W×H target.
import { bounds, toPolygon, pointInPolygon, distToOutline, isClosed } from './shapes.js';

const hex = c => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];

export function rasterize(shapes, W, H) {
  const out = new Uint8ClampedArray(W * H * 4);
  const b = bounds(shapes);
  if (!b || W < 1 || H < 1) return out;
  const sx = W / (b.w || 1), sy = H / (b.h || 1);
  const put = (x, y, rgb) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const i = (y * W + x) * 4;
    out[i] = rgb[0]; out[i + 1] = rgb[1]; out[i + 2] = rgb[2]; out[i + 3] = 255;
  };

  for (const s of shapes) {
    const pts = toPolygon(s).map(p => ({ x: (p.x - b.x0) * sx, y: (p.y - b.y0) * sy }));
    if (!isClosed(s)) {
      if (s.stroke) drawPolyline(pts, hex(s.stroke), put);
      continue;
    }
    const fill = s.fill && hex(s.fill), stroke = s.stroke && hex(s.stroke);
    let x0 = W, y0 = H, x1 = 0, y1 = 0;
    for (const p of pts) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
    for (let y = Math.max(0, Math.floor(y0)); y < Math.min(H, Math.ceil(y1)); y++)
      for (let x = Math.max(0, Math.floor(x0)); x < Math.min(W, Math.ceil(x1)); x++) {
        const cx = x + 0.5, cy = y + 0.5;
        if (!pointInPolygon(pts, cx, cy)) continue;
        // Outline = the 1px band just inside the edge.
        if (stroke && distToOutline(pts, cx, cy, true) < 1) put(x, y, stroke);
        else if (fill) put(x, y, fill);
      }
  }
  return out;
}

// Bresenham between rounded vertices: 1px lines with no gaps.
function drawPolyline(pts, rgb, put) {
  for (let i = 0; i < pts.length - 1; i++) {
    let x0 = Math.floor(pts[i].x), y0 = Math.floor(pts[i].y);
    const x1 = Math.floor(pts[i + 1].x), y1 = Math.floor(pts[i + 1].y);
    const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), stx = x0 < x1 ? 1 : -1, sty = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      put(x0, y0, rgb);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += stx; }
      if (e2 <= dx) { err += dx; y0 += sty; }
    }
  }
}

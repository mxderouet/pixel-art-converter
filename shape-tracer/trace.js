// Auto-trace black-on-white line art into editable shapes.
//
// 1. Binarize: dark pixels are "ink".
// 2. Enclosed white areas ("faces") separated only by a shared line are parts
//    of one object (bed blanket + strip, couch cushions); a face enclosed by
//    another is its own object (pillows, burners, a tub inside its frame).
//    (merge rules in traceImage). Each object becomes ONE shape fitted to its outline (rect / rounded rect /
//    ellipse, else polygon); its dividing lines are left for step 4.
// 3. Small 3-4 sided corners inside an object (a folded blanket tip) become
//    polygons.
// 4. Ink not explained by any shape outline (dividing lines, hangers, faucets,
//    open strokes) is thinned to a 1px skeleton and traced into polylines.
import { toPolygon, distToOutline } from './shapes.js';

const FILL = '#d0d0d0', STROKE = '#1a1a1a';

export function binarize(data, w, h, threshold = 128) {
  const ink = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const a = data[i * 4 + 3] / 255;
    const lum = (0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]) * a + 255 * (1 - a);
    ink[i] = lum < threshold ? 1 : 0;
  }
  return ink;
}

// Median length of ink runs (rows and columns) = typical line thickness.
export function strokeWidth(ink, w, h) {
  const runs = [];
  const scan = (len, outer, at) => {
    for (let o = 0; o < outer; o++) {
      let run = 0;
      for (let i = 0; i <= len; i++) {
        if (i < len && ink[at(o, i)]) run++;
        else { if (run > 0 && run <= 20) runs.push(run); run = 0; }
      }
    }
  };
  scan(w, h, (y, x) => y * w + x);
  scan(h, w, (x, y) => y * w + x);
  if (!runs.length) return 1;
  runs.sort((a, b) => a - b);
  return Math.max(1, runs[Math.floor(runs.length / 2)]);
}

// Connected white areas (4-connectivity) that do not touch the image border.
export function findRegions(ink, w, h, minArea) {
  const seen = new Uint8Array(w * h), regions = [];
  for (let start = 0; start < w * h; start++) {
    if (ink[start] || seen[start]) continue;
    const pixels = [], stack = [start];
    let border = false, x0 = w, y0 = h, x1 = -1, y1 = -1;
    seen[start] = 1;
    while (stack.length) {
      const p = stack.pop(), x = p % w, y = (p - x) / w;
      pixels.push(p);
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border = true;
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
      for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1])
        if (q >= 0 && !ink[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
    }
    if (!border && pixels.length >= minArea) regions.push({ pixels, x0, y0, x1, y1 });
  }
  return regions;
}

// Local binary mask helpers --------------------------------------------------

function fillHoles(m, w, h) {
  const out = new Uint8Array(w * h), stack = [];
  for (let x = 0; x < w; x++) { stack.push(x, (h - 1) * w + x); }
  for (let y = 0; y < h; y++) { stack.push(y * w, y * w + w - 1); }
  while (stack.length) {
    const p = stack.pop();
    if (m[p] || out[p]) continue;
    out[p] = 1;
    const x = p % w, y = (p - x) / w;
    if (x > 0) stack.push(p - 1);
    if (x < w - 1) stack.push(p + 1);
    if (y > 0) stack.push(p - w);
    if (y < h - 1) stack.push(p + w);
  }
  for (let i = 0; i < w * h; i++) out[i] = out[i] ? 0 : 1;
  return out;
}

// Grow by a round (Euclidean) disk so circles stay circular.
export function dilate(m, w, h, n) {
  const out = new Uint8Array(m), disk = [];
  for (let dy = -n; dy <= n; dy++) for (let dx = -n; dx <= n; dx++)
    if (dx * dx + dy * dy <= n * n + 0.5) disk.push([dx, dy]);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!m[y * w + x]) continue;
    for (const [dx, dy] of disk) {
      const nx = x + dx, ny = y + dy;
      if (nx >= 0 && ny >= 0 && nx < w && ny < h) out[ny * w + nx] = 1;
    }
  }
  return out;
}

export function erode(m, w, h, n) {
  const inv = new Uint8Array(m.length);
  for (let i = 0; i < m.length; i++) inv[i] = m[i] ? 0 : 1;
  const grown = dilate(inv, w, h, n);
  for (let i = 0; i < m.length; i++) inv[i] = grown[i] ? 0 : 1;
  return inv;
}

function maskBox(m, w, h) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1, area = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (m[y * w + x]) {
    area++; x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  return { x0, y0, bw: x1 - x0 + 1, bh: y1 - y0 + 1, area };
}

// Intersection-over-union between the mask and an ideal shape test.
function iou(m, w, box, inside) {
  let inter = 0, shapeArea = 0;
  for (let y = box.y0; y < box.y0 + box.bh; y++) for (let x = box.x0; x < box.x0 + box.bw; x++) {
    if (!inside(x + 0.5, y + 0.5)) continue;
    shapeArea++;
    if (m[y * w + x]) inter++;
  }
  return inter / (box.area + shapeArea - inter);
}

function insideRRect(px, py, x, y, w, h, r) {
  const qx = Math.max(x + r - px, 0, px - (x + w - r));
  const qy = Math.max(y + r - py, 0, py - (y + h - r));
  return px >= x && px <= x + w && py >= y && py <= y + h && qx * qx + qy * qy <= r * r;
}

// Moore-neighbour boundary trace, returns pixel-centre points.
function traceBoundary(m, w, h) {
  let start = -1;
  for (let i = 0; i < w * h; i++) if (m[i]) { start = i; break; }
  if (start < 0) return [];
  const dirs = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  const at = (x, y) => x >= 0 && y >= 0 && x < w && y < h && m[y * w + x];
  const sx = start % w, sy = (start - sx) / w, pts = [];
  let x = sx, y = sy, dir = 6;
  for (let guard = 0; guard < w * h * 4; guard++) {
    pts.push({ x: x + 0.5, y: y + 0.5 });
    let found = false;
    for (let k = 0; k < 8; k++) {
      const d = (dir + 6 + k) % 8, nx = x + dirs[d][0], ny = y + dirs[d][1];
      if (at(nx, ny)) { x = nx; y = ny; dir = d; found = true; break; }
    }
    if (!found || (x === sx && y === sy)) break;
  }
  return pts;
}

// Douglas-Peucker on pts[a..b] (inclusive), returns the kept points.
function douglasPeucker(pts, a, b, eps) {
  let best = -1, idx = -1;
  const dx = pts[b].x - pts[a].x, dy = pts[b].y - pts[a].y, len = Math.hypot(dx, dy);
  for (let i = a + 1; i < b; i++) {
    const d = len
      ? Math.abs(dy * pts[i].x - dx * pts[i].y + pts[b].x * pts[a].y - pts[b].y * pts[a].x) / len
      : Math.hypot(pts[i].x - pts[a].x, pts[i].y - pts[a].y);
    if (d > best) { best = d; idx = i; }
  }
  if (best <= eps) return [pts[a], pts[b]];
  return [...douglasPeucker(pts, a, idx, eps).slice(0, -1), ...douglasPeucker(pts, idx, b, eps)];
}

export function simplify(pts, eps, closed) {
  if (pts.length < 3) return pts;
  if (!closed) return douglasPeucker(pts, 0, pts.length - 1, eps);
  // Closed ring: split at the point farthest from the start, simplify both halves.
  let far = 0, fd = -1;
  pts.forEach((p, i) => { const d = Math.hypot(p.x - pts[0].x, p.y - pts[0].y); if (d > fd) { fd = d; far = i; } });
  const ring = [...pts, pts[0]];
  return [
    ...douglasPeucker(ring, 0, far, eps).slice(0, -1),
    ...douglasPeucker(ring, far, ring.length - 1, eps).slice(0, -1),
  ];
}

// Copy a pixel list into a padded local mask.
function localMask(pixels, w, x0, y0, x1, y1, pad) {
  const ox = x0 - pad, oy = y0 - pad, lw = x1 - x0 + 1 + pad * 2, lh = y1 - y0 + 1 + pad * 2;
  const m = new Uint8Array(lw * lh);
  for (const p of pixels) {
    const x = p % w, y = (p - x) / w;
    m[(y - oy) * lw + (x - ox)] = 1;
  }
  return { m, ox, oy, lw, lh };
}

// Fit a filled mask to the best of rect / rounded rect / ellipse, else a polygon.
// `grow` expands the result outward (a white region grows by the stroke width
// so the shape covers its own outline; keeps sharp corners sharp, circles round).
function fitMask(m, lw, lh, ox, oy, grow, sw) {
  const box = maskBox(m, lw, lh);
  const { x0, y0, bw, bh } = box;
  const g = { x: x0 + ox - grow, y: y0 + oy - grow, w: bw + grow * 2, h: bh + grow * 2 };

  const cands = [{ score: iou(m, lw, box, () => true), shape: { type: 'rect', ...g } }];
  const cx = x0 + bw / 2, cy = y0 + bh / 2;
  cands.push({
    // Small bonus: a near-circular rounded rect ties with an ellipse, and the ellipse is what was drawn.
    score: iou(m, lw, box, (px, py) => ((px - cx) / (bw / 2)) ** 2 + ((py - cy) / (bh / 2)) ** 2 <= 1) + 0.02,
    shape: { type: 'ellipse', ...g },
  });
  for (let r = 1; r <= Math.min(bw, bh) / 2; r++) {
    // Rounded corners must clearly beat a plain rect to be worth the extra shape type.
    cands.push({
      score: iou(m, lw, box, (px, py) => insideRRect(px, py, x0, y0, bw, bh, r)) - 0.005,
      shape: { type: 'rrect', ...g, r: r + grow },
    });
  }
  cands.sort((a, b) => b.score - a.score);
  if (cands[0].score >= 0.93) return cands[0].shape;

  const outline = grow ? dilate(m, lw, lh, grow) : m;
  const ring = traceBoundary(outline, lw, lh).map(p => ({ x: p.x + ox, y: p.y + oy }));
  return { type: 'polygon', points: simplify(ring, Math.max(1, sw * 0.75), true) };
}

// Zhang-Suen thinning, in place.
export function thin(m, w, h) {
  const idx = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : m[y * w + x]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const step of [0, 1]) {
      const del = [];
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if (!m[y * w + x]) continue;
        const n = [idx(x, y - 1), idx(x + 1, y - 1), idx(x + 1, y), idx(x + 1, y + 1),
                   idx(x, y + 1), idx(x - 1, y + 1), idx(x - 1, y), idx(x - 1, y - 1)];
        const b = n.reduce((s, v) => s + v, 0);
        if (b < 2 || b > 6) continue;
        let a = 0;
        for (let i = 0; i < 8; i++) if (!n[i] && n[(i + 1) % 8]) a++;
        if (a !== 1) continue;
        if (step === 0 ? (n[0] * n[2] * n[4] || n[2] * n[4] * n[6]) : (n[0] * n[2] * n[6] || n[0] * n[4] * n[6])) continue;
        del.push(y * w + x);
      }
      for (const p of del) m[p] = 0;
      if (del.length) changed = true;
    }
  }
}

// Walk a 1px skeleton into point paths.
export function skeletonPaths(m, w, h) {
  const nbrs = p => {
    const x = p % w, y = (p - x) / w, out = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const nx = x + dx, ny = y + dy;
      if (nx >= 0 && ny >= 0 && nx < w && ny < h && m[ny * w + nx]) out.push(ny * w + nx);
    }
    return out;
  };
  const used = new Set(), key = (a, b) => (a < b ? `${a},${b}` : `${b},${a}`), paths = [];
  const walk = (from, to) => {
    const path = [from, to];
    used.add(key(from, to));
    let prev = from, cur = to;
    while (nbrs(cur).length === 2) {
      const next = nbrs(cur).find(q => q !== prev);
      if (used.has(key(cur, next))) break;
      used.add(key(cur, next));
      path.push(next); prev = cur; cur = next;
    }
    return path;
  };
  const nodes = [];
  for (let p = 0; p < w * h; p++) if (m[p] && nbrs(p).length !== 2) nodes.push(p);
  for (const p of nodes) for (const q of nbrs(p)) if (!used.has(key(p, q))) paths.push(walk(p, q));
  for (let p = 0; p < w * h; p++) if (m[p]) for (const q of nbrs(p)) if (!used.has(key(p, q))) paths.push(walk(p, q));
  return paths.map(path => path.map(p => ({ x: (p % w) + 0.5, y: Math.floor(p / w) + 0.5 })));
}

export function removeSmallComponents(m, w, h, min) {
  const seen = new Uint8Array(w * h);
  for (let s = 0; s < w * h; s++) {
    if (!m[s] || seen[s]) continue;
    const comp = [], stack = [s];
    seen[s] = 1;
    while (stack.length) {
      const p = stack.pop(), x = p % w, y = (p - x) / w;
      comp.push(p);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy, q = ny * w + nx;
        if (nx >= 0 && ny >= 0 && nx < w && ny < h && m[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
      }
    }
    if (comp.length < min) for (const p of comp) m[p] = 0;
  }
}

// Small enclosed corners (e.g. a folded blanket tip) are kept as shapes when
// they cover less than this share of their object and have at most 4 sides.
const SMALL_FACE = 0.1;

export function traceImage(data, w, h, { threshold = 128, minArea = 12 } = {}) {
  const ink = binarize(data, w, h, threshold);
  const sw = strokeWidth(ink, w, h);
  const faces = findRegions(ink, w, h, minArea);

  const label = new Int32Array(w * h).fill(-1);
  faces.forEach((f, i) => { for (const p of f.pixels) label[p] = i; });
  // Shared border between neighbouring faces: for each face, how many of its
  // edge pixels lie within reach of each neighbour.
  const reach = sw + 2, disk = [];
  for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++)
    if (dx * dx + dy * dy <= reach * reach) disk.push([dx, dy]);
  faces.forEach((f, i) => {
    f.edge = 0;
    f.shared = new Map();
    for (const p of f.pixels) {
      const x = p % w, y = (p - x) / w;
      if (!(ink[p - 1] || ink[p + 1] || ink[p - w] || ink[p + w])) continue;
      f.edge++;
      const near = new Set();
      for (const [dx, dy] of disk) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const j = label[ny * w + nx];
        if (j >= 0 && j !== i) near.add(j);
      }
      for (const j of near) f.shared.set(j, (f.shared.get(j) || 0) + 1);
    }
  });

  // One shape for a group of faces: their union with dividing lines closed
  // over, grown by the stroke width to cover the outline.
  const groupShape = members => {
    const pixels = members.flatMap(f => f.pixels);
    const x0 = Math.min(...members.map(f => f.x0)), y0 = Math.min(...members.map(f => f.y0));
    const x1 = Math.max(...members.map(f => f.x1)), y1 = Math.max(...members.map(f => f.y1));
    const L = localMask(pixels, w, x0, y0, x1, y1, sw * 2 + 2);
    let m = L.m;
    if (members.length > 1) m = erode(dilate(m, L.lw, L.lh, sw), L.lw, L.lh, sw);
    m = fillHoles(m, L.lw, L.lh);
    return fitMask(m, L.lw, L.lh, L.ox, L.oy, sw, sw);
  };

  // 1. Faces separated only by a dividing line are parts of one object (bed
  //    blanket + strip, couch cushions). Two neighbouring groups merge when the
  //    line they share is a minor part of the smaller one's border (a tub
  //    wrapped by its frame shares nearly all of it) and the merged result is
  //    still a simple shape (a table with chairs, or a toilet bowl on its tank,
  //    is not).
  let groups = faces.map((f, i) => ({ members: [f], ids: new Set([i]), shape: null }));
  const sharedBetween = (a, b) => {
    let n = 0;
    for (const f of a.members) for (const j of b.ids) n += f.shared.get(j) || 0;
    return n;
  };
  const edgeOf = g => g.members.reduce((n, f) => n + f.edge, 0);
  for (let merged = true; merged;) {
    merged = false;
    outer: for (let a = 0; a < groups.length; a++) for (let b = a + 1; b < groups.length; b++) {
      const A = groups[a], B = groups[b];
      const ab = sharedBetween(A, B), ba = sharedBetween(B, A);
      if (!ab && !ba) continue;
      const frac = Math.max(ab / (edgeOf(A) || 1), ba / (edgeOf(B) || 1));
      if (frac >= 0.6) continue;
      const shape = groupShape([...A.members, ...B.members]);
      if (shape.type === 'polygon') continue;
      groups[a] = { members: [...A.members, ...B.members], ids: new Set([...A.ids, ...B.ids]), shape };
      groups.splice(b, 1);
      merged = true;
      break outer;
    }
  }

  // 2. One shape per object, containers first.
  const objects = groups.map(g => ({
    members: g.members,
    area: g.members.reduce((n, f) => n + f.pixels.length, 0),
    shape: g.shape || groupShape(g.members),
  }));
  objects.sort((a, b) => b.area - a.area);
  const shapes = objects.map(o => ({ ...o.shape, fill: FILL, stroke: STROKE }));

  // Small 3-4 sided corners inside a multi-part object (a folded blanket tip).
  for (const o of objects) {
    if (o.members.length < 2) continue;
    for (const f of o.members) {
      if (f.pixels.length >= o.area * SMALL_FACE) continue;
      const L = localMask(f.pixels, w, f.x0, f.y0, f.x1, f.y1, sw + 2);
      const s = fitMask(fillHoles(L.m, L.lw, L.lh), L.lw, L.lh, L.ox, L.oy, sw, sw);
      if (s.type === 'polygon' && s.points.length > 4) continue;
      shapes.push({ ...s, fill: FILL, stroke: STROKE });
    }
  }

  // 3. Ink within reach of a shape outline is explained; the rest (dividing
  //    lines, hangers, faucets, open strokes) becomes polylines.
  const residual = new Uint8Array(ink);
  for (const s of shapes) {
    const pts = toPolygon(s), reach = sw + 1;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of pts) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
    for (let y = Math.max(0, Math.floor(y0 - reach)); y < Math.min(h, Math.ceil(y1 + reach)); y++)
      for (let x = Math.max(0, Math.floor(x0 - reach)); x < Math.min(w, Math.ceil(x1 + reach)); x++)
        if (residual[y * w + x] && distToOutline(pts, x + 0.5, y + 0.5, true) <= reach) residual[y * w + x] = 0;
  }
  removeSmallComponents(residual, w, h, sw * sw * 3);
  thin(residual, w, h);
  const minLen = Math.max(4, sw * 2);
  for (const path of skeletonPaths(residual, w, h)) {
    if (path.length < minLen) continue;
    shapes.push({ type: 'polyline', points: simplify(path, 1, false), fill: null, stroke: STROKE });
  }
  return { shapes, strokeWidth: sw };
}

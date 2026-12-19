// Clean a photo / scan of a paper drawing into crisp black-on-white line art
// that traceImage can read:
// 1. Even out the paper: estimate the paper brightness per block (block 90th
//    percentile, median-smoothed, interpolated) and divide by it, so shadows and uneven lighting
//    become white and only the strokes stay dark.
// 2. Ink = normalized brightness below `ink` (0-255).
// 3. Join small gaps (close by 1px), drop specks.
// 4. Thin to 1px centre lines, prune short side spurs (pencil fuzz).
// 5. Erase the hand-drawn wobble (geometrize): every stroke is replaced by
//    straight segments and circular arcs fitted within `tolerance` px; round
//    closed loops become circles / ellipses; near-horizontal / vertical
//    segments are straightened; free line ends close small gaps by snapping
//    to a nearby stroke. Redrawn at a uniform `lineWidth`.
import { dilate, erode, thin, removeSmallComponents, strokeWidth, skeletonPaths } from './trace.js';

export const MAX_SIDE = 600;

export function normalizePaper(data, w, h) {
  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const a = data[i * 4 + 3] / 255;
    lum[i] = (0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]) * a + 255 * (1 - a);
  }
  const B = Math.max(8, Math.round(Math.max(w, h) / 40));
  const gw = Math.ceil(w / B), gh = Math.ceil(h / B);
  // Paper level per block = 90th percentile brightness (a plain max would
  // pick up sensor noise / grain peaks).
  const hist = new Uint32Array(gw * gh * 256), count = new Uint32Array(gw * gh);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const g = ((y / B) | 0) * gw + ((x / B) | 0);
    hist[g * 256 + Math.min(255, lum[y * w + x] | 0)]++;
    count[g]++;
  }
  const grid = new Float32Array(gw * gh);
  for (let g = 0; g < gw * gh; g++) {
    let left = count[g] * 0.1, v = 255;
    while (v > 0 && (left -= hist[g * 256 + v]) > 0) v--;
    grid[g] = v;
  }
  // Smooth with a 3x3 median: removes odd blocks but keeps shadow edges sharp
  // (a neighbourhood max/mean would lend a shadowed block the brightness of
  // the lit paper next to it, turning the shadow edge into 'ink').
  const nb = (src, f) => {
    const out = new Float32Array(gw * gh);
    for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
      const vals = [];
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const x = gx + dx, y = gy + dy;
        if (x >= 0 && y >= 0 && x < gw && y < gh) vals.push(src[y * gw + x]);
      }
      out[gy * gw + gx] = f(vals);
    }
    return out;
  };
  const bg = nb(grid, v => v.sort((a, b) => a - b)[v.length >> 1]);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const fx = Math.min(gw - 1, Math.max(0, x / B - 0.5)), fy = Math.min(gh - 1, Math.max(0, y / B - 0.5));
    const x0 = fx | 0, y0 = fy | 0, x1 = Math.min(gw - 1, x0 + 1), y1 = Math.min(gh - 1, y0 + 1);
    const tx = fx - x0, ty = fy - y0;
    const b = (bg[y0 * gw + x0] * (1 - tx) + bg[y0 * gw + x1] * tx) * (1 - ty)
            + (bg[y1 * gw + x0] * (1 - tx) + bg[y1 * gw + x1] * tx) * ty;
    out[y * w + x] = Math.min(255, (lum[y * w + x] / Math.max(1, b)) * 255);
  }
  return out;
}

// Remove side branches shorter than k px from a 1px skeleton, keeping the
// full length of the main lines.
function pruneSpurs(sk, w, h, k) {
  const n8 = (m, p) => {
    const x = p % w, y = (p - x) / w, out = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const nx = x + dx, ny = y + dy;
      if (nx >= 0 && ny >= 0 && nx < w && ny < h && m[ny * w + nx]) out.push(ny * w + nx);
    }
    return out;
  };
  const m = new Uint8Array(sk);
  for (let i = 0; i < k; i++) {
    const ends = [];
    for (let p = 0; p < w * h; p++) if (m[p] && n8(m, p).length <= 1) ends.push(p);
    for (const p of ends) m[p] = 0;
  }
  // Regrow from the surviving line ends along the original skeleton.
  let front = [];
  for (let p = 0; p < w * h; p++) if (m[p] && n8(m, p).length === 1) front.push(p);
  for (let i = 0; i < k && front.length; i++) {
    const next = [];
    for (const p of front) for (const q of n8(sk, p)) if (!m[q]) { m[q] = 1; next.push(q); }
    front = next;
  }
  return m;
}

// Zhang-Suen leaves redundant pixels (L-shaped stair corners, 3-pixel
// triangles) that make every stair step look like a junction to the path
// walker. A pixel is redundant when its neighbours (2 or more) stay
// connected to each other without it; a pixel in the middle of a line is
// kept because its two neighbours do not touch. Sequential, in place.
function removeStaircase(m, w, h) {
  const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : m[y * w + x]);
  const ring = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!m[y * w + x]) continue;
    const nb = ring.filter(([dx, dy]) => at(x + dx, y + dy));
    if (nb.length < 2) continue;
    // Connected groups among the neighbours (adjacent = within 1 step).
    const seen = new Set([0]), stack = [0];
    while (stack.length) {
      const i = stack.pop();
      nb.forEach((q, j) => {
        if (!seen.has(j) && Math.abs(q[0] - nb[i][0]) <= 1 && Math.abs(q[1] - nb[i][1]) <= 1) { seen.add(j); stack.push(j); }
      });
    }
    if (seen.size === nb.length) m[y * w + x] = 0;
  }
}

export function cleanLines(data, w, h, { ink = 215, lineWidth = 3, tolerance = 2 } = {}) {
  const norm = normalizePaper(data, w, h);
  let m = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) m[i] = norm[i] < ink ? 1 : 0;
  m = erode(dilate(m, w, h, 1), w, h, 1);
  const sw = Math.max(1, strokeWidth(m, w, h));
  removeSmallComponents(m, w, h, Math.max(6, sw * sw * 3));
  thin(m, w, h);
  m = pruneSpurs(m, w, h, Math.max(2, Math.round(sw * 1.5)));
  removeSmallComponents(m, w, h, Math.max(4, sw * 2));
  removeStaircase(m, w, h);
  const gap = Math.max(4, sw * 3);
  const prims = geometrize(skeletonPaths(m, w, h), { tolerance, gap });
  const lines = renderPrims(prims, w, h, lineWidth);
  const out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const v = lines[i] ? 0 : 255;
    out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = v;
    out[i * 4 + 3] = 255;
  }
  return out;
}

// ── Geometrize: skeleton paths → lines, arcs, circles, ellipses ─────────────

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// Chain skeleton fragments that meet end to end (Zhang-Suen staircases split
// one stroke into several paths at false junctions).
function chainPaths(paths) {
  paths = paths.filter(p => p.length >= 2).map(p => [...p]);
  const near = 1.5;
  let merged = true;
  while (merged) {
    merged = false;
    outer:
    for (let i = 0; i < paths.length; i++) for (const ei of [0, 1]) {
      const a = ei ? paths[i][paths[i].length - 1] : paths[i][0];
      const hits = [];
      for (let j = 0; j < paths.length; j++) for (const ej of [0, 1]) {
        if (j === i && ej === ei) continue;
        const b = ej ? paths[j][paths[j].length - 1] : paths[j][0];
        if (dist(a, b) <= near) hits.push([j, ej]);
      }
      if (hits.length !== 1 || hits[0][0] === i) continue;
      const [j, ej] = hits[0];
      const pi = ei ? paths[i] : paths[i].reverse();
      const pj = ej ? paths[j].reverse() : paths[j];
      paths[i] = pi.concat(pj);
      paths.splice(j, 1);
      merged = true;
      break outer;
    }
  }
  return paths;
}

function fitLine(pts) {
  const n = pts.length;
  let mx = 0, my = 0;
  for (const p of pts) { mx += p.x; my += p.y; }
  mx /= n; my /= n;
  let sxx = 0, sxy = 0, syy = 0;
  for (const p of pts) { const dx = p.x - mx, dy = p.y - my; sxx += dx * dx; sxy += dx * dy; syy += dy * dy; }
  const a = 0.5 * Math.atan2(2 * sxy, sxx - syy), ux = Math.cos(a), uy = Math.sin(a);
  let err = 0;
  for (const p of pts) err = Math.max(err, Math.abs(-(p.x - mx) * uy + (p.y - my) * ux));
  const t0 = (pts[0].x - mx) * ux + (pts[0].y - my) * uy, t1 = (pts[n - 1].x - mx) * ux + (pts[n - 1].y - my) * uy;
  return { err, a: { x: mx + ux * t0, y: my + uy * t0 }, b: { x: mx + ux * t1, y: my + uy * t1 } };
}

// Algebraic (Kasa) circle fit; err = max radial deviation.
function fitCircle(pts) {
  const n = pts.length;
  if (n < 6) return null;
  let mx = 0, my = 0;
  for (const p of pts) { mx += p.x; my += p.y; }
  mx /= n; my /= n;
  let suu = 0, suv = 0, svv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
  for (const p of pts) {
    const u = p.x - mx, v = p.y - my;
    suu += u * u; suv += u * v; svv += v * v;
    suuu += u * u * u; svvv += v * v * v; suvv += u * v * v; svuu += v * u * u;
  }
  const det = suu * svv - suv * suv;
  if (Math.abs(det) < 1e-9) return null;
  const r1 = (suuu + suvv) / 2, r2 = (svvv + svuu) / 2;
  const uc = (r1 * svv - r2 * suv) / det, vc = (r2 * suu - r1 * suv) / det;
  const cx = uc + mx, cy = vc + my, r = Math.sqrt(uc * uc + vc * vc + (suu + svv) / n);
  let err = 0;
  for (const p of pts) err = Math.max(err, Math.abs(Math.hypot(p.x - cx, p.y - cy) - r));
  return { cx, cy, r, err };
}

function arcFrom(pts, c) {
  const ang = p => Math.atan2(p.y - c.cy, p.x - c.cx);
  const a0 = ang(pts[0]), am = ang(pts[pts.length >> 1]), a1 = ang(pts[pts.length - 1]);
  // Sweep direction: the one that passes through the middle point.
  const norm = a => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const ccw = norm(am - a0) < norm(a1 - a0);
  const sweep = ccw ? norm(a1 - a0) : -norm(a0 - a1);
  return { type: 'arc', cx: c.cx, cy: c.cy, r: c.r, a0, sweep };
}

// Ellipse from second moments of a closed loop; err = max deviation.
function fitEllipse(pts) {
  const n = pts.length;
  let mx = 0, my = 0;
  for (const p of pts) { mx += p.x; my += p.y; }
  mx /= n; my /= n;
  let sxx = 0, sxy = 0, syy = 0;
  for (const p of pts) { const dx = p.x - mx, dy = p.y - my; sxx += dx * dx; sxy += dx * dy; syy += dy * dy; }
  sxx /= n; sxy /= n; syy /= n;
  const rot = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const c = Math.cos(rot), s = Math.sin(rot);
  const l1 = sxx * c * c + 2 * sxy * c * s + syy * s * s, l2 = sxx * s * s - 2 * sxy * c * s + syy * c * c;
  const rx = Math.sqrt(2 * Math.max(l1, 1e-6)), ry = Math.sqrt(2 * Math.max(l2, 1e-6));
  let err = 0;
  for (const p of pts) {
    const dx = p.x - mx, dy = p.y - my, u = dx * c + dy * s, v = -dx * s + dy * c;
    const k = Math.hypot(u / rx, v / ry) || 1;
    err = Math.max(err, Math.hypot(u - u / k, v - v / k));
  }
  return { type: 'ellipse', cx: mx, cy: my, rx, ry, rot, err };
}

// Near-horizontal / vertical segments are made exact (rotated about their midpoint).
function straighten(seg) {
  const dx = seg.b.x - seg.a.x, dy = seg.b.y - seg.a.y, len = Math.hypot(dx, dy);
  const ang = Math.abs(Math.atan2(dy, dx)) * 180 / Math.PI;
  const mx = (seg.a.x + seg.b.x) / 2, my = (seg.a.y + seg.b.y) / 2;
  if (Math.min(ang, 180 - ang) <= 6) {
    const sx = Math.sign(dx) || 1;
    return { type: 'line', a: { x: mx - sx * len / 2, y: my }, b: { x: mx + sx * len / 2, y: my } };
  }
  if (Math.abs(ang - 90) <= 6) {
    const sy = Math.sign(dy) || 1;
    return { type: 'line', a: { x: mx, y: my - sy * len / 2 }, b: { x: mx, y: my + sy * len / 2 } };
  }
  return { type: 'line', a: seg.a, b: seg.b };
}

// Greedy: from each start take the longest run of points that still fits a
// line or an arc within tol; prefer the line unless the arc is clearly longer.
function segmentPath(pts, tol) {
  const out = [];
  let i = 0;
  while (i < pts.length - 1) {
    let jl = i + 1;
    while (jl + 1 < pts.length && fitLine(pts.slice(i, jl + 2)).err <= tol) jl++;
    let ja = i, arc = null;
    for (let j = i + 5; j < pts.length; j++) {
      const c = fitCircle(pts.slice(i, j + 1));
      // Keep extending past a single wobble; stop once the fit is clearly off.
      if (!c || c.err > tol || c.r > 4 * Math.max(dist(pts[i], pts[j]), 1)) { if (j - i > 12 && c && c.err > tol * 2) break; continue; }
      ja = j; arc = c;
    }
    if (arc && ja > jl * 1.15 + 2 - i * 0.15) {
      out.push(arcFrom(pts.slice(i, ja + 1), arc));
      i = ja;
    } else {
      const f = fitLine(pts.slice(i, jl + 1));
      out.push(straighten(f));
      i = jl;
    }
  }
  // Re-join consecutive pieces at a shared point so the stroke stays connected.
  for (let k = 1; k < out.length; k++) {
    const prev = out[k - 1], cur = out[k];
    if (prev.type === 'line' && cur.type === 'line') {
      const m = { x: (prev.b.x + cur.a.x) / 2, y: (prev.b.y + cur.a.y) / 2 };
      prev.b = m; cur.a = m;
    }
  }
  return out;
}

export function geometrize(paths, { tolerance = 2, gap = 6 } = {}) {
  const prims = [];
  const chains = chainPaths(paths).filter(p => p.length >= 3);
  const free = [];  // open stroke ends that may close a gap
  for (const pts of chains) {
    const closed = pts.length > 10 && dist(pts[0], pts[pts.length - 1]) <= 2;
    if (closed) {
      const c = fitCircle(pts);
      if (c && c.err <= tolerance * 1.5) { prims.push({ type: 'ellipse', cx: c.cx, cy: c.cy, rx: c.r, ry: c.r, rot: 0 }); continue; }
      const e = fitEllipse(pts);
      if (e.err <= tolerance * 1.5) { prims.push(e); continue; }
    }
    const segs = segmentPath(pts, tolerance);
    prims.push(...segs);
    if (!closed && segs.length) {
      free.push({ p: pts[0], dir: pts[Math.min(3, pts.length - 1)], own: pts });
      free.push({ p: pts[pts.length - 1], dir: pts[Math.max(0, pts.length - 4)], own: pts });
    }
  }
  // Gap closing: a free end within `gap` px of another stroke gets a short
  // straight connector to the nearest point of it.
  for (const f of free) {
    let best = null, bd = gap;
    for (const pts of chains) {
      if (pts === f.own) continue;
      for (const q of pts) { const d = dist(f.p, q); if (d < bd) { bd = d; best = q; } }
    }
    if (best && bd > 1) prims.push({ type: 'line', a: f.p, b: best });
  }
  return prims;
}

// Stamp a disk of width lw along every primitive.
export function renderPrims(prims, w, h, lw) {
  const m = new Uint8Array(w * h), r = Math.max(0.5, lw / 2), disk = [];
  const R = Math.ceil(r);
  for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) if (dx * dx + dy * dy <= r * r + 0.25) disk.push([dx, dy]);
  const stamp = (x, y) => {
    const px = Math.floor(x), py = Math.floor(y);
    for (const [dx, dy] of disk) {
      const X = px + dx, Y = py + dy;
      if (X >= 0 && Y >= 0 && X < w && Y < h) m[Y * w + X] = 1;
    }
  };
  for (const p of prims) {
    if (p.type === 'line') {
      const n = Math.max(1, Math.ceil(dist(p.a, p.b) * 2));
      for (let i = 0; i <= n; i++) stamp(p.a.x + (p.b.x - p.a.x) * i / n, p.a.y + (p.b.y - p.a.y) * i / n);
    } else if (p.type === 'arc') {
      const n = Math.max(2, Math.ceil(Math.abs(p.sweep) * p.r * 2));
      for (let i = 0; i <= n; i++) { const a = p.a0 + p.sweep * i / n; stamp(p.cx + p.r * Math.cos(a), p.cy + p.r * Math.sin(a)); }
    } else if (p.type === 'ellipse') {
      const n = Math.max(8, Math.ceil(2 * Math.PI * Math.max(p.rx, p.ry) * 2));
      const c = Math.cos(p.rot), s = Math.sin(p.rot);
      for (let i = 0; i < n; i++) {
        const t = 2 * Math.PI * i / n, u = p.rx * Math.cos(t), v = p.ry * Math.sin(t);
        stamp(p.cx + u * c - v * s, p.cy + u * s + v * c);
      }
    }
  }
  return m;
}

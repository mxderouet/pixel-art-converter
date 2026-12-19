// Run: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { traceImage, simplify } from '../shape-tracer/trace.js';
import { rasterize } from '../shape-tracer/raster.js';
import { toPhaserCode } from '../shape-tracer/codegen.js';
import { cleanLines } from '../shape-tracer/clean.js';

// White RGBA canvas with a paint(x, y) -> boolean ink predicate.
function image(w, h, ink) {
  const data = new Uint8ClampedArray(w * h * 4).fill(255);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++)
    if (ink(x + 0.5, y + 0.5)) data.set([0, 0, 0, 255], (y * w + x) * 4);
  return { data, w, h };
}
const ring = (inOuter, inInner) => (x, y) => inOuter(x, y) && !inInner(x, y);
const rectIn = (x0, y0, x1, y1) => (x, y) => x >= x0 && x < x1 && y >= y0 && y < y1;
const ellipseIn = (cx, cy, rx, ry) => (x, y) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;

const trace = img => traceImage(img.data, img.w, img.h).shapes;

test('rectangle outline traces to a single rect covering the outline', () => {
  const shapes = trace(image(80, 60, ring(rectIn(10, 10, 70, 50), rectIn(13, 13, 67, 47))));
  assert.equal(shapes.length, 1);
  const s = shapes[0];
  assert.equal(s.type, 'rect');
  assert.ok(Math.abs(s.x - 10) <= 1 && Math.abs(s.y - 10) <= 1, `origin ${s.x},${s.y}`);
  assert.ok(Math.abs(s.w - 60) <= 2 && Math.abs(s.h - 40) <= 2, `size ${s.w}x${s.h}`);
});

test('circle outline traces to an ellipse', () => {
  const shapes = trace(image(80, 80, ring(ellipseIn(40, 40, 30, 30), ellipseIn(40, 40, 27, 27))));
  assert.equal(shapes.length, 1);
  assert.equal(shapes[0].type, 'ellipse');
  assert.ok(Math.abs(shapes[0].w - 60) <= 2);
});

test('rounded rectangle outline traces to rrect', () => {
  const rr = (x0, y0, x1, y1, r) => (x, y) => {
    const qx = Math.max(x0 + r - x, 0, x - (x1 - r)), qy = Math.max(y0 + r - y, 0, y - (y1 - r));
    return x >= x0 && x < x1 && y >= y0 && y < y1 && qx * qx + qy * qy <= r * r;
  };
  const shapes = trace(image(100, 70, ring(rr(10, 10, 90, 60, 14), rr(13, 13, 87, 57, 11))));
  assert.equal(shapes.length, 1);
  assert.equal(shapes[0].type, 'rrect');
  assert.ok(shapes[0].r >= 8, `radius ${shapes[0].r}`);
});

test('L-shaped outline falls back to a polygon', () => {
  const L = (x, y) => rectIn(10, 10, 40, 70)(x, y) || rectIn(10, 40, 80, 70)(x, y);
  const Lin = (x, y) => rectIn(13, 13, 37, 67)(x, y) || rectIn(13, 43, 77, 67)(x, y);
  const shapes = trace(image(90, 80, ring(L, Lin)));
  assert.equal(shapes.length, 1);
  assert.equal(shapes[0].type, 'polygon');
  assert.ok(shapes[0].points.length >= 6 && shapes[0].points.length <= 10, `${shapes[0].points.length} points`);
});

test('open stroke traces to a polyline', () => {
  const shapes = trace(image(80, 40, rectIn(10, 18, 70, 21)));
  assert.equal(shapes.length, 1);
  assert.equal(shapes[0].type, 'polyline');
  assert.equal(shapes[0].fill, null);
});

test('nested outlines: container first, inner shape drawn on top', () => {
  const outer = ring(rectIn(5, 5, 95, 75), rectIn(8, 8, 92, 72));
  const inner = ring(ellipseIn(50, 40, 15, 15), ellipseIn(50, 40, 12, 12));
  const shapes = trace(image(100, 80, (x, y) => outer(x, y) || inner(x, y)));
  assert.deepEqual(shapes.map(s => s.type), ['rect', 'ellipse']);
});

test('a dividing line inside an outline stays a line, not stacked shapes', () => {
  const outer = ring(rectIn(10, 10, 90, 70), rectIn(13, 13, 87, 67));
  const divider = rectIn(38, 13, 41, 67);
  const shapes = trace(image(100, 80, (x, y) => outer(x, y) || divider(x, y)));
  assert.deepEqual(shapes.map(s => s.type), ['rect', 'polyline']);
  const xs = shapes[1].points.map(p => p.x);
  assert.ok(Math.max(...xs) - Math.min(...xs) <= 2, 'divider is vertical');
});

test('a stroke that encloses nothing is a line, not a filled shape', () => {
  const shapes = trace(image(60, 80, rectIn(0, 0, 3, 80)));
  assert.deepEqual(shapes.map(s => s.type), ['polyline']);
});

test('simplify keeps the corners of a square ring', () => {
  const pts = [];
  for (let i = 0; i < 10; i++) pts.push({ x: i, y: 0 });
  for (let i = 0; i < 10; i++) pts.push({ x: 10, y: i });
  for (let i = 10; i > 0; i--) pts.push({ x: i, y: 10 });
  for (let i = 10; i > 0; i--) pts.push({ x: 0, y: i });
  assert.equal(simplify(pts, 0.5, true).length, 4);
});

test('rasterize maps the shape bounds onto the target and outlines 1px', () => {
  const px = rasterize([{ type: 'rect', x: 0, y: 0, w: 100, h: 50, fill: '#ff0000', stroke: '#000000' }], 10, 5);
  const at = (x, y) => Array.from(px.slice((y * 10 + x) * 4, (y * 10 + x) * 4 + 4));
  assert.deepEqual(at(0, 0), [0, 0, 0, 255]);
  assert.deepEqual(at(9, 4), [0, 0, 0, 255]);
  assert.deepEqual(at(5, 2), [255, 0, 0, 255]);
});

test('codegen emits w/h-relative Phaser calls', () => {
  const code = toPhaserCode([
    { type: 'rect', x: 0, y: 0, w: 100, h: 50, fill: '#336699', stroke: '#000000' },
    { type: 'ellipse', x: 25, y: 0, w: 50, h: 50, fill: '#ffffff', stroke: null },
  ], '_drawTest');
  assert.match(code, /^function _drawTest\(gfx, x, y, w, h\) \{/);
  assert.match(code, /gfx\.fillStyle\(0x336699, 1\);/);
  assert.match(code, /gfx\.fillRect\(x \+ w \* 0, y \+ h \* 0, w \* 1, h \* 1\);/);
  assert.match(code, /gfx\.fillEllipse\(x \+ w \* 0\.5, y \+ h \* 0\.5, w \* 0\.5, h \* 1\);/);
  assert.doesNotMatch(code, /strokeEllipse/);
});

// Photo-like version of an ink predicate: grey strokes, light falloff across
// the page, deterministic grain.
function photo(w, h, ink) {
  const data = new Uint8ClampedArray(w * h * 4);
  let seed = 3;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const light = 0.55 + 0.45 * x / w;
    const v = ((ink(x + 0.5, y + 0.5) ? 0.45 : 1) * light + (rnd() - 0.5) * 0.12) * 255;
    data.set([v, v * 0.95, v * 0.88, 255], (y * w + x) * 4);
  }
  return { data, w, h };
}

// The synthetic grain is heavier than a phone photo's: use a lower Ink, as a
// user would with the slider.
test('cleanLines turns an unevenly lit, grainy rectangle into one clean rect', () => {
  const p = photo(160, 120, ring(rectIn(20, 20, 140, 100), rectIn(24, 24, 136, 96)));
  const clean = cleanLines(p.data, p.w, p.h, { ink: 190 });
  const pure = [...clean].every((v, i) => i % 4 === 3 ? v === 255 : v === 0 || v === 255);
  assert.ok(pure, 'output is black on white only');
  const shapes = traceImage(clean, p.w, p.h).shapes;
  assert.equal(shapes.length, 1, shapes.map(s => s.type).join());
  assert.equal(shapes[0].type, 'rect');
  assert.ok(Math.abs(shapes[0].x - 20) <= 2 && Math.abs(shapes[0].w - 120) <= 3, `${shapes[0].x} ${shapes[0].w}`);
});

test('cleanLines draws lines at the requested width and drops specks', () => {
  const p = photo(120, 60, (x, y) => (y > 28 && y < 34 && x > 10 && x < 110) || (Math.hypot(x - 60, y - 50) < 1.2));
  const w = p.w, clean = cleanLines(p.data, p.w, p.h, { ink: 190, lineWidth: 3 });
  const inkAt = (x, y) => clean[(y * w + x) * 4] === 0;
  let col = 0;
  for (let y = 0; y < p.h; y++) col += inkAt(60, y) ? 1 : 0;
  assert.equal(col, 3, 'line is 3px thick');
  for (let y = 44; y < 56; y++) for (let x = 56; x < 64; x++) assert.ok(!inkAt(x, y), 'speck removed');
});

test('cleanLines erases hand-drawn wobble: wobbly circle -> circle, wobbly stroke -> straight line', () => {
  const p = photo(140, 80, (x, y) => {
    const t = Math.atan2(y - 40, x - 40), r = 22 + 1.2 * Math.sin(5 * t);
    const onCircle = Math.abs(Math.hypot(x - 40, y - 40) - r) < 1.6;
    const onLine = x > 80 && x < 130 && Math.abs(y - (40 + 1.2 * Math.sin(x / 3))) < 1.6;
    return onCircle || onLine;
  });
  const clean = cleanLines(p.data, p.w, p.h, { ink: 190, lineWidth: 1 });
  const inkAt = (x, y) => clean[(y * p.w + x) * 4] === 0;
  // The redrawn line is exactly one row: straight.
  const rows = new Set();
  for (let x = 85; x < 125; x++) for (let y = 30; y < 50; y++) if (inkAt(x, y)) rows.add(y);
  assert.equal(rows.size, 1, `line rows ${[...rows]}`);
  // Every circle pixel sits on one radius (+-1).
  const radii = [];
  for (let y = 0; y < p.h; y++) for (let x = 0; x < 75; x++) if (inkAt(x, y)) radii.push(Math.hypot(x + 0.5 - 40, y + 0.5 - 40));
  const span = Math.max(...radii) - Math.min(...radii);
  assert.ok(span <= 2, `radius span ${span.toFixed(2)}`);
});

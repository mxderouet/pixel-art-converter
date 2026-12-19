// Run: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { traceImage, simplify } from '../shape-tracer/trace.js';
import { rasterize } from '../shape-tracer/raster.js';
import { toPhaserCode } from '../shape-tracer/codegen.js';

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

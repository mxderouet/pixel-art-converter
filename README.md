# Pixel Art Converter

A lightweight, client-side tool that converts any image into pixel art directly in the browser — no uploads, no server, no dependencies.

## Features

- **Drag & drop or click to upload** any image format (`jpg`, `png`, `webp`, `gif`, …)
- **Adjustable block size** (2–64 px) via a live slider
- **Color / B&W mode** toggle — grayscale is applied at the pixel-data level and preserved in the downloaded file
- **Remove BG / Keep BG** toggle — removes near-white backgrounds before pixelating (threshold 230/255), useful for sprite reference images
- **Image info** — shows pixel dimensions and block count for both the original and the output
- **Checkerboard preview** on the output canvas — makes transparency visible
- **Download as PNG** — exports the exact pixelated canvas, including the active color mode
- Zero dependencies, zero build step — plain HTML + CSS + JS

## Shape Tracer

`shape-tracer.html` (linked from the converter header) turns black-on-white line art — e.g. a floor-plan furniture icon — into editable vector shapes, previews them as crisp pixel art, and exports a Phaser Graphics draw function.

- **Auto-trace** — one shape per object, not one per white area. Enclosed white areas separated only by a dividing line (bed blanket + side strip, couch cushions) merge into one object when the result is still a simple shape; an area wrapped by another (pillows, burners, a tub in its frame) is an object of its own. Each object is fitted to the best of rectangle / rounded rectangle / ellipse (polygon fallback). Dividing lines and other loose ink (hangers, faucets) become lines; small 3–4 sided corners (a folded blanket tip) become polygons. Tunable threshold and minimum area.
- **Line editor** — reference shown underneath at adjustable opacity. Tools: select, rect, rounded rect, ellipse, polygon, line (keys V R U E P L). Line: click the start, then the end (double-click the line later to add a bend point). Polygon: click to add points, then finish with the Finish button, Enter, a double-click, or a click on the first point; Esc cancels. Drag shapes and handles; double-click an edge to add a point; right-click a point to remove it; arrows nudge (Shift = 10 px); Del deletes; Ctrl+Z undoes. Snap to whole source pixels.
- **Per-shape properties** — fill / outline colour or none, corner radius, draw order.
- **Pixel preview** — the bounds of all shapes mapped onto a W×H target (aspect lock), rasterized without anti-aliasing with a 1 px outline; downloadable as PNG.
- **Phaser code** — `function _drawX(gfx, x, y, w, h)` with every coordinate a fraction of `w`/`h`, ready to paste into a furniture painter such as After's `RoomGenerator.js`.

Tests (no dependencies): `node --test test/shape-tracer.test.mjs`

## Usage

Open `index.html` through a local HTTP server (opening it directly as a `file://` URL may trigger OS default app association):

```bash
python -m http.server 8765
# then visit http://localhost:8765
```

## Project structure

```
pixel-art-converter/
├── index.html              # converter markup & favicon
├── style.css               # dark-theme styles (shared)
├── script.js               # pixelation logic, mode toggle, download
├── shape-tracer.html       # shape tracer page
├── shape-tracer/
│   ├── shapes.js           # shape model + geometry helpers
│   ├── trace.js            # auto-trace: regions → primitives, residual ink → polylines
│   ├── raster.js           # crisp pixel-art rasterizer
│   ├── codegen.js          # Phaser Graphics code generator
│   ├── editor.js           # editor UI
│   └── tracer.css          # tracer styles
└── test/
    └── shape-tracer.test.mjs
```

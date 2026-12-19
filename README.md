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

`shape-tracer.html` (linked from the converter header) turns black-on-white line art — e.g. a floor-plan furniture icon — or a photo / scan of a paper drawing into editable vector shapes, previews them as crisp pixel art, and exports a Phaser Graphics draw function.

- **Load** — drop a file, click to upload, or paste an image (Ctrl+V, also replaces the current one). ⟲ / ⟳ rotate it 90°. The last image (as rotated) and all settings are kept in `localStorage` and come back after a reload; *Change image* forgets the image.
- **Live reload** — when served from `localhost`, the page reloads itself within a second of any of the tool's files changing on disk (polls `Last-Modified`), keeping the image and settings.
- **Clean lines** (on by default) — for photos and scans: large images are scaled to 600 px max, the paper is evened out (shadows and uneven lighting become white), specks are dropped and small gaps closed, then every stroke is thinned to its centre line (pencil-fuzz spurs pruned) and the hand-drawn wobble is erased: each stroke is refitted as straight segments and circular arcs, round closed loops become circles / ellipses, near-horizontal / vertical segments are straightened, and a loose line end close to another stroke is joined to it. Redrawn as black lines of one width. *Ink* keeps fainter strokes when raised; *Smooth* is how far (px) the fitted geometry may stray from the drawn stroke (higher = fewer, simpler pieces); *Line* sets the redrawn width. The cleaned image is what gets traced and shown under the editor; untick it to trace the upload as is. Changing a setting re-cleans and re-traces (Undo restores the previous shapes).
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
│   ├── clean.js            # photo/scan → clean line art: lines, arcs, circles
│   ├── trace.js            # auto-trace: regions → primitives, residual ink → polylines
│   ├── raster.js           # crisp pixel-art rasterizer
│   ├── codegen.js          # Phaser Graphics code generator
│   ├── editor.js           # editor UI
│   ├── live-reload.js      # localhost only: reload on file change
│   └── tracer.css          # tracer styles
└── test/
    └── shape-tracer.test.mjs
```

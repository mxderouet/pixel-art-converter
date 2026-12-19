import { traceImage } from './trace.js';
import { cleanLines, MAX_SIDE } from './clean.js';
import { rasterize } from './raster.js';
import { toPhaserCode } from './codegen.js';
import {
  bounds, toPolygon, hitTest, handles, moveHandle, translate, cloneShapes,
  isBox, isClosed, distToSegment,
} from './shapes.js';

const $ = id => document.getElementById(id);
const editor = $('editor'), ctx = editor.getContext('2d');
const preview = $('preview'), pctx = preview.getContext('2d');
const DEFAULT_FILL = '#d0d0d0', DEFAULT_STROKE = '#1a1a1a';

// srcData: the upload (scaled down to MAX_SIDE); imgData / ref: what is traced
// and shown under the editor (the cleaned lines, or the upload as is).
let srcData = null, imgData = null, ref = null;
let shapes = [], sel = -1, tool = 'select';
let history = [];
let scale = 1, cursor = null;
let drag = null;   // { mode: 'move'|'handle'|'create', id, last, start, before, pushed }
let draft = null;  // polygon/polyline being clicked: { type, points }
let propSnapshot = null;

// ── Image loading ────────────────────────────────────────────────────────────

const uploadZone = $('upload-zone'), fileInput = $('file-input');
uploadZone.addEventListener('click', () => fileInput.click());
uploadZone.addEventListener('dragover', e => { e.preventDefault(); uploadZone.classList.add('drag-over'); });
uploadZone.addEventListener('dragleave', () => uploadZone.classList.remove('drag-over'));
uploadZone.addEventListener('drop', e => {
  e.preventDefault();
  uploadZone.classList.remove('drag-over');
  const f = e.dataTransfer.files[0];
  if (f && f.type.startsWith('image/')) loadFile(f);
});
fileInput.addEventListener('change', () => fileInput.files[0] && loadFile(fileInput.files[0]));
// Ctrl+V: paste an image from the clipboard (replaces the current one).
document.addEventListener('paste', e => {
  if (['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;
  const item = [...(e.clipboardData?.items || [])].find(i => i.type.startsWith('image/'));
  if (!item) return;
  e.preventDefault();
  loadFile(item.getAsFile());
});
$('change-btn').addEventListener('click', () => {
  $('workspace').classList.add('hidden');
  uploadZone.classList.remove('hidden');
  fileInput.value = '';
  localStorage.removeItem(STORE + '.image');
});

function loadFile(file) {
  const url = URL.createObjectURL(file);
  const name = '_draw' + (file.name || 'pasted').replace(/\.[^.]+$/, '').replace(/(^|[^a-z0-9])([a-z0-9])/gi, (_, __, ch) => ch.toUpperCase());
  loadURL(url, name, () => URL.revokeObjectURL(url));
}

function loadURL(url, fnName, done) {
  const image = new Image();
  image.onload = () => {
    done?.();
    const k = Math.min(1, MAX_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(image.naturalWidth * k));
    c.height = Math.max(1, Math.round(image.naturalHeight * k));
    const cx = c.getContext('2d');
    cx.drawImage(image, 0, 0, c.width, c.height);
    srcData = cx.getImageData(0, 0, c.width, c.height);
    $('fn-name').value = fnName;
    remember();
    start();
  };
  image.src = url;
}

function start() {
  prepare();
  uploadZone.classList.add('hidden');
  $('workspace').classList.remove('hidden');
  history = [];
  layout();
  autoTrace(false);
}

// Rotate the upload 90 degrees (dir -1 = left / counter-clockwise, 1 = right).
function rotate(dir) {
  if (!srcData) return;
  const { width: w, height: h } = srcData;
  const src = document.createElement('canvas');
  src.width = w; src.height = h;
  src.getContext('2d').putImageData(srcData, 0, 0);
  const c = document.createElement('canvas');
  c.width = h; c.height = w;
  const cx = c.getContext('2d');
  cx.translate(h / 2, w / 2);
  cx.rotate(dir * Math.PI / 2);
  cx.drawImage(src, -w / 2, -h / 2);
  srcData = cx.getImageData(0, 0, h, w);
  remember();
  start();
}
$('rot-left').addEventListener('click', () => rotate(-1));
$('rot-right').addEventListener('click', () => rotate(1));

// ── Session memory: last image + settings survive a reload ──────────────────

const STORE = 'shapeTracer.v1';
const SETTINGS = ['clean', 'ink', 'smooth', 'line-width', 'threshold', 'min-area', 'opacity', 'target-w', 'target-h', 'fn-name'];

function remember() {
  try {
    const c = document.createElement('canvas');
    c.width = srcData.width; c.height = srcData.height;
    c.getContext('2d').putImageData(srcData, 0, 0);
    localStorage.setItem(STORE + '.image', c.toDataURL('image/png'));
  } catch { /* storage full or unavailable: just don't remember */ }
  saveSettings();
}

function saveSettings() {
  const s = {};
  for (const id of SETTINGS) s[id] = $(id).type === 'checkbox' ? $(id).checked : $(id).value;
  try { localStorage.setItem(STORE + '.settings', JSON.stringify(s)); } catch { /* ignore */ }
}
for (const id of SETTINGS) $(id).addEventListener('change', saveSettings);

function restore() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE + '.settings') || '{}');
    for (const [id, v] of Object.entries(s)) {
      if (!$(id)) continue;
      if ($(id).type === 'checkbox') $(id).checked = v; else $(id).value = v;
    }
  } catch { /* ignore */ }
  const img = localStorage.getItem(STORE + '.image');
  if (img) loadURL(img, $('fn-name').value);
}

// Build the traced image (cleaned or not) and the reference canvas from it.
function prepare() {
  if (!srcData) return;
  const { width: w, height: h } = srcData;
  imgData = $('clean').checked
    ? new ImageData(cleanLines(srcData.data, w, h, {
        ink: +$('ink').value,
        lineWidth: Math.max(1, +$('line-width').value || 1),
        tolerance: +$('smooth').value,
      }), w, h)
    : srcData;
  ref = document.createElement('canvas');
  ref.width = w; ref.height = h;
  ref.getContext('2d').putImageData(imgData, 0, 0);
}

function recleanAndTrace() {
  if (!srcData) return;
  prepare();
  autoTrace();
}
for (const id of ['clean', 'ink', 'smooth', 'line-width']) $(id).addEventListener('change', recleanAndTrace);

// ── History ──────────────────────────────────────────────────────────────────

function pushHistory(state = cloneShapes(shapes)) {
  history.push(state);
  if (history.length > 100) history.shift();
}

function undo() {
  if (!history.length) return;
  shapes = history.pop();
  if (sel >= shapes.length) sel = -1;
  changed();
}

// ── Tracing ──────────────────────────────────────────────────────────────────

function autoTrace(record = true) {
  if (!imgData) return;
  if (record) pushHistory();
  const res = traceImage(imgData.data, imgData.width, imgData.height, {
    threshold: +$('threshold').value,
    minArea: Math.max(1, +$('min-area').value || 1),
  });
  shapes = res.shapes;
  sel = -1;
  changed();
}

$('trace-btn').addEventListener('click', () => autoTrace());
$('clear-btn').addEventListener('click', () => { pushHistory(); shapes = []; sel = -1; changed(); });
$('undo-btn').addEventListener('click', undo);

// ── Tools ────────────────────────────────────────────────────────────────────

function setTool(t) {
  tool = t;
  setDraft(null);
  document.querySelectorAll('#tools button[data-tool]').forEach(b => b.classList.toggle('active', b.dataset.tool === t));
  draw();
}
// blur() so a later Enter/Space doesn't re-click the focused tool button.
document.querySelectorAll('#tools button[data-tool]').forEach(b => b.addEventListener('click', () => { b.blur(); setTool(b.dataset.tool); }));
$('finish-btn').addEventListener('click', () => { $('finish-btn').blur(); if (draft) finishDraft(); });

function setDraft(d) {
  draft = d;
  const polygon = d?.type === 'polygon';
  $('finish-btn').classList.toggle('hidden', !polygon);
  $('draft-hint').classList.toggle('hidden', !polygon);
}

// ── Editor canvas ────────────────────────────────────────────────────────────

function layout() {
  if (!ref) return;
  const maxW = Math.max(200, editor.parentElement.clientWidth - 20);
  const maxH = Math.max(300, window.innerHeight - 220);
  scale = Math.min(maxW / ref.width, maxH / ref.height, 8);
  editor.width = Math.round(ref.width * scale);
  editor.height = Math.round(ref.height * scale);
  draw();
}
window.addEventListener('resize', layout);

const snap = v => ($('snap').checked ? Math.round(v) : v);

function imgPoint(e) {
  const r = editor.getBoundingClientRect();
  return {
    x: (e.clientX - r.left) * (editor.width / r.width) / scale,
    y: (e.clientY - r.top) * (editor.height / r.height) / scale,
  };
}

function tracePath(pts, closed) {
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(p.x * scale, p.y * scale) : ctx.moveTo(p.x * scale, p.y * scale)));
  if (closed) ctx.closePath();
}

function draw() {
  if (!ref) return;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, editor.width, editor.height);
  ctx.imageSmoothingEnabled = false;
  ctx.globalAlpha = +$('opacity').value / 100;
  ctx.drawImage(ref, 0, 0, editor.width, editor.height);
  ctx.globalAlpha = 1;

  shapes.forEach((s, i) => {
    tracePath(toPolygon(s), isClosed(s));
    if (isClosed(s) && s.fill) {
      ctx.globalAlpha = 0.35;
      ctx.fillStyle = s.fill;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    ctx.lineWidth = i === sel ? 2 : 1.5;
    ctx.strokeStyle = i === sel ? '#ff7a00' : '#0a84ff';
    ctx.stroke();
  });

  if (sel >= 0) {
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#ff7a00';
    ctx.lineWidth = 1.5;
    for (const h of handles(shapes[sel])) {
      ctx.fillRect(h.x * scale - 4, h.y * scale - 4, 8, 8);
      ctx.strokeRect(h.x * scale - 4, h.y * scale - 4, 8, 8);
    }
  }

  if (draft) {
    const pts = cursor ? [...draft.points, cursor] : draft.points;
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = '#ff7a00';
    ctx.lineWidth = 1.5;
    tracePath(pts, draft.type === 'polygon');
    ctx.stroke();
    ctx.setLineDash([]);
  }
}

function handleAt(p) {
  if (sel < 0) return null;
  const tol = 7 / scale;
  return handles(shapes[sel]).find(h => Math.abs(h.x - p.x) <= tol && Math.abs(h.y - p.y) <= tol) || null;
}

function shapeAt(p) {
  for (let i = shapes.length - 1; i >= 0; i--) if (hitTest(shapes[i], p.x, p.y, 5 / scale)) return i;
  return -1;
}

// Record the pre-drag state only once something actually changes.
function touch() {
  if (drag && !drag.pushed) { pushHistory(drag.before); drag.pushed = true; }
}

editor.addEventListener('pointerdown', e => {
  if (e.button !== 0) return;
  editor.setPointerCapture(e.pointerId);
  const p = imgPoint(e), ps = { x: snap(p.x), y: snap(p.y) };
  const before = cloneShapes(shapes);

  if (tool === 'select') {
    const h = handleAt(p);
    if (h) { drag = { mode: 'handle', id: h.id, before }; return; }
    sel = shapeAt(p);
    drag = sel >= 0 ? { mode: 'move', last: ps, before } : null;
    syncProps(); draw();
    return;
  }
  if (tool === 'polygon' || tool === 'polyline') {
    if (!draft) { setDraft({ type: tool, points: [ps] }); draw(); return; }
    // Clicking the first point again closes a polygon.
    const first = draft.points[0], tol = 7 / scale;
    if (tool === 'polygon' && draft.points.length >= 3 && Math.abs(p.x - first.x) <= tol && Math.abs(p.y - first.y) <= tol) {
      finishDraft();
      return;
    }
    draft.points.push(ps);
    // A line is two clicks: start and end.
    if (tool === 'polyline') { finishDraft(); return; }
    draw();
    return;
  }
  // Box tools: drag out a new shape.
  shapes.push({ type: tool, x: ps.x, y: ps.y, w: 0, h: 0, r: 4, fill: DEFAULT_FILL, stroke: DEFAULT_STROKE });
  sel = shapes.length - 1;
  drag = { mode: 'create', start: ps, before, pushed: false };
});

editor.addEventListener('pointermove', e => {
  const p = imgPoint(e), ps = { x: snap(p.x), y: snap(p.y) };
  cursor = ps;
  if (!drag) { if (draft) draw(); return; }
  const s = shapes[sel];
  touch();
  if (drag.mode === 'handle') moveHandle(s, drag.id, ps.x, ps.y);
  else if (drag.mode === 'move') { translate(s, ps.x - drag.last.x, ps.y - drag.last.y); drag.last = ps; }
  else {
    s.x = Math.min(drag.start.x, ps.x); s.y = Math.min(drag.start.y, ps.y);
    s.w = Math.abs(ps.x - drag.start.x); s.h = Math.abs(ps.y - drag.start.y);
  }
  draw();
  schedulePreview();
});

editor.addEventListener('pointerup', () => {
  if (!drag) return;
  if (drag.mode === 'create') {
    const s = shapes[sel];
    if (s.w < 2 || s.h < 2) {
      shapes.pop(); sel = -1;
      if (drag.pushed) history.pop();
    }
    setTool('select');
  }
  drag = null;
  changed();
});

editor.addEventListener('dblclick', e => {
  if (draft) {
    // The double-click's two pointerdowns added the same point twice.
    const pts = draft.points;
    if (pts.length > 1 && pts.at(-1).x === pts.at(-2).x && pts.at(-1).y === pts.at(-2).y) pts.pop();
    finishDraft();
    return;
  }
  // Insert a vertex on the nearest polygon/polyline edge.
  if (sel < 0 || isBox(shapes[sel])) return;
  const s = shapes[sel], p = imgPoint(e), n = s.points.length;
  let best = -1, bd = Infinity;
  for (let i = 0; i < (isClosed(s) ? n : n - 1); i++) {
    const d = distToSegment(p.x, p.y, s.points[i], s.points[(i + 1) % n]);
    if (d < bd) { bd = d; best = i; }
  }
  if (bd > 6 / scale) return;
  pushHistory();
  s.points.splice(best + 1, 0, { x: snap(p.x), y: snap(p.y) });
  changed();
});

editor.addEventListener('contextmenu', e => {
  e.preventDefault();
  const h = handleAt(imgPoint(e));
  if (!h || isBox(shapes[sel])) return;
  const s = shapes[sel];
  if (s.points.length <= (isClosed(s) ? 3 : 2)) return;
  pushHistory();
  s.points.splice(h.id, 1);
  changed();
});

function finishDraft() {
  const min = draft.type === 'polygon' ? 3 : 2;
  if (draft.points.length >= min) {
    pushHistory();
    shapes.push({
      type: draft.type, points: draft.points,
      fill: draft.type === 'polygon' ? DEFAULT_FILL : null, stroke: DEFAULT_STROKE,
    });
    sel = shapes.length - 1;
  }
  setTool('select');
  changed();
}

document.addEventListener('keydown', e => {
  if (!ref || ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); return; }
  if (e.key === 'Enter' && draft) { e.preventDefault(); finishDraft(); return; }
  if (e.key === 'Escape') { sel = -1; setTool('select'); changed(); return; }
  if ((e.key === 'Delete' || e.key === 'Backspace') && sel >= 0) {
    e.preventDefault();
    pushHistory(); shapes.splice(sel, 1); sel = -1; changed();
    return;
  }
  const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  if (arrows[e.key] && sel >= 0) {
    e.preventDefault();
    const k = e.shiftKey ? 10 : 1;
    pushHistory();
    translate(shapes[sel], arrows[e.key][0] * k, arrows[e.key][1] * k);
    changed();
    return;
  }
  const keys = { v: 'select', r: 'rect', u: 'rrect', e: 'ellipse', p: 'polygon', l: 'polyline' };
  if (!e.ctrlKey && !e.metaKey && keys[e.key.toLowerCase()]) setTool(keys[e.key.toLowerCase()]);
});

$('opacity').addEventListener('input', draw);

// ── Selected-shape properties ────────────────────────────────────────────────

function syncProps() {
  const s = shapes[sel];
  $('props-empty').classList.toggle('hidden', !!s);
  $('props-body').classList.toggle('hidden', !s);
  $('props-type').textContent = s ? `· ${s.type}` : '';
  if (!s) return;
  const closed = isClosed(s);
  $('fill-color').value = s.fill || DEFAULT_FILL;
  $('fill-none').checked = !s.fill;
  $('fill-color').disabled = $('fill-none').disabled = !closed;
  $('stroke-color').value = s.stroke || DEFAULT_STROKE;
  $('stroke-none').checked = !s.stroke;
  $('radius-row').classList.toggle('hidden', s.type !== 'rrect');
  if (s.type === 'rrect') {
    $('radius').max = Math.max(1, Math.floor(Math.min(s.w, s.h) / 2));
    $('radius').value = s.r;
  }
}

// Live edit on 'input', one undo step per gesture on 'change'.
function bindProp(id, apply) {
  $(id).addEventListener('input', () => {
    if (sel < 0) return;
    if (!propSnapshot) propSnapshot = cloneShapes(shapes);
    apply(shapes[sel]);
    draw(); schedulePreview();
  });
  $(id).addEventListener('change', () => {
    if (propSnapshot) { pushHistory(propSnapshot); propSnapshot = null; }
    changed();
  });
}
bindProp('fill-color', s => { s.fill = $('fill-color').value; $('fill-none').checked = false; });
bindProp('fill-none', s => { s.fill = $('fill-none').checked ? null : $('fill-color').value; });
bindProp('stroke-color', s => { s.stroke = $('stroke-color').value; $('stroke-none').checked = false; });
bindProp('stroke-none', s => { s.stroke = $('stroke-none').checked ? null : $('stroke-color').value; });
bindProp('radius', s => { s.r = +$('radius').value; });

$('front-btn').addEventListener('click', () => {
  if (sel < 0) return;
  pushHistory(); shapes.push(shapes.splice(sel, 1)[0]); sel = shapes.length - 1; changed();
});
$('back-btn').addEventListener('click', () => {
  if (sel < 0) return;
  pushHistory(); shapes.unshift(shapes.splice(sel, 1)[0]); sel = 0; changed();
});
$('delete-btn').addEventListener('click', () => {
  if (sel < 0) return;
  pushHistory(); shapes.splice(sel, 1); sel = -1; changed();
});

// ── Pixel preview & export ───────────────────────────────────────────────────

function targetSize() {
  return { W: Math.max(1, +$('target-w').value || 1), H: Math.max(1, +$('target-h').value || 1) };
}

function fitAspect(from) {
  const b = bounds(shapes);
  if (!$('lock-aspect').checked || !b || !b.w || !b.h) return;
  if (from === 'h') $('target-w').value = Math.max(1, Math.round(+$('target-h').value * b.w / b.h));
  else $('target-h').value = Math.max(1, Math.round(+$('target-w').value * b.h / b.w));
}
$('target-w').addEventListener('input', () => { fitAspect('w'); renderPreview(); });
$('target-h').addEventListener('input', () => { fitAspect('h'); renderPreview(); });
$('lock-aspect').addEventListener('change', () => { fitAspect('w'); renderPreview(); });

function rasterCanvas() {
  const { W, H } = targetSize();
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  c.getContext('2d').putImageData(new ImageData(rasterize(shapes, W, H), W, H), 0, 0);
  return c;
}

function renderPreview() {
  const { W, H } = targetSize();
  const z = Math.max(1, Math.floor(Math.min(340 / W, 340 / H)));
  preview.width = W * z; preview.height = H * z;
  pctx.imageSmoothingEnabled = false;
  pctx.clearRect(0, 0, preview.width, preview.height);
  pctx.drawImage(rasterCanvas(), 0, 0, W * z, H * z);
  if (z >= 6) {
    pctx.strokeStyle = 'rgba(255,255,255,0.07)';
    pctx.lineWidth = 1;
    pctx.beginPath();
    for (let x = 0; x <= W; x++) { pctx.moveTo(x * z + 0.5, 0); pctx.lineTo(x * z + 0.5, H * z); }
    for (let y = 0; y <= H; y++) { pctx.moveTo(0, y * z + 0.5); pctx.lineTo(W * z, y * z + 0.5); }
    pctx.stroke();
  }
}

let previewQueued = false;
function schedulePreview() {
  if (previewQueued) return;
  previewQueued = true;
  requestAnimationFrame(() => { previewQueued = false; renderPreview(); });
}

function renderCode() {
  const name = $('fn-name').value.trim().replace(/[^\w$]/g, '_') || '_drawPiece';
  $('code').value = toPhaserCode(shapes, name);
}
$('fn-name').addEventListener('input', renderCode);

$('copy-btn').addEventListener('click', async () => {
  await navigator.clipboard.writeText($('code').value);
  $('copy-btn').textContent = 'Copied';
  setTimeout(() => ($('copy-btn').textContent = 'Copy code'), 1200);
});

$('png-btn').addEventListener('click', () => {
  rasterCanvas().toBlob(blob => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${$('fn-name').value || 'shape'}.png`;
    a.click();
    URL.revokeObjectURL(a.href);
  });
});

// Shapes changed: redraw everything that depends on them.
function changed() {
  fitAspect('w');
  syncProps();
  draw();
  renderPreview();
  renderCode();
}

// Bring back the last image and settings after a reload.
restore();

// Dev convenience: when served from localhost, reload the page as soon as one
// of the tool's own files changes on disk (python http.server sends
// Last-Modified). The editor restores the last image and settings itself.
const FILES = [
  'shape-tracer.html', 'style.css', 'shape-tracer/tracer.css', 'shape-tracer/editor.js',
  'shape-tracer/clean.js', 'shape-tracer/trace.js', 'shape-tracer/shapes.js',
  'shape-tracer/raster.js', 'shape-tracer/codegen.js',
];

if (['localhost', '127.0.0.1'].includes(location.hostname)) {
  const stamps = {};
  const check = async () => {
    for (const f of FILES) {
      try {
        const r = await fetch(f, { method: 'HEAD', cache: 'no-store' });
        const t = r.headers.get('Last-Modified');
        if (!t) continue;
        if (stamps[f] && stamps[f] !== t) { location.reload(); return; }
        stamps[f] = t;
      } catch { /* server restarting: try again next round */ }
    }
    setTimeout(check, 1000);
  };
  check();
}

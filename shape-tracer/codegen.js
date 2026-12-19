// Generate a Phaser Graphics draw function, in the style of After's
// RoomGenerator.js furniture painters: function _drawX(gfx, x, y, w, h).
// Every coordinate is a fraction of w/h, so the piece scales to any size.
import { bounds } from './shapes.js';

const n = v => +v.toFixed(3);
const hex = c => '0x' + c.slice(1).toLowerCase();

export function toPhaserCode(shapes, name = '_drawPiece') {
  const b = bounds(shapes);
  if (!b) return `function ${name}(gfx, x, y, w, h) {\n}\n`;
  const fx = v => n((v - b.x0) / (b.w || 1)), fy = v => n((v - b.y0) / (b.h || 1));
  const fw = v => n(v / (b.w || 1)), fh = v => n(v / (b.h || 1));
  const X = v => `x + w * ${fx(v)}`, Y = v => `y + h * ${fy(v)}`;
  const lines = [`function ${name}(gfx, x, y, w, h) {`];
  let fillStyle = null, lineStyle = null, ptsCount = 0;
  const useFill = c => { if (c !== fillStyle) { lines.push(`  gfx.fillStyle(${hex(c)}, 1);`); fillStyle = c; } };
  const useLine = c => { if (c !== lineStyle) { lines.push(`  gfx.lineStyle(1, ${hex(c)}, 1);`); lineStyle = c; } };

  for (const s of shapes) {
    if (s.type === 'rect' || s.type === 'rrect') {
      const args = `${X(s.x)}, ${Y(s.y)}, w * ${fw(s.w)}, h * ${fh(s.h)}`;
      const r = s.type === 'rrect' ? `, Math.min(w * ${fw(s.r)}, h * ${fh(s.r)})` : '';
      const fn = s.type === 'rrect' ? 'RoundedRect' : 'Rect';
      if (s.fill) { useFill(s.fill); lines.push(`  gfx.fill${fn}(${args}${r});`); }
      if (s.stroke) { useLine(s.stroke); lines.push(`  gfx.stroke${fn}(${args}${r});`); }
    } else if (s.type === 'ellipse') {
      const args = `${X(s.x + s.w / 2)}, ${Y(s.y + s.h / 2)}, w * ${fw(s.w)}, h * ${fh(s.h)}`;
      if (s.fill) { useFill(s.fill); lines.push(`  gfx.fillEllipse(${args});`); }
      if (s.stroke) { useLine(s.stroke); lines.push(`  gfx.strokeEllipse(${args});`); }
    } else {
      const v = `p${ptsCount++}`;
      const pts = s.points.map(p => `{ x: ${X(p.x)}, y: ${Y(p.y)} }`).join(', ');
      lines.push(`  const ${v} = [${pts}];`);
      const closed = s.type === 'polygon';
      if (closed && s.fill) { useFill(s.fill); lines.push(`  gfx.fillPoints(${v}, true);`); }
      if (s.stroke) { useLine(s.stroke); lines.push(`  gfx.strokePoints(${v}, ${closed});`); }
    }
  }
  lines.push('}');
  return lines.join('\n') + '\n';
}

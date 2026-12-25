/** Overlays: event spans across rows, the selection window, the now mark, the crosshair. */
import { formatInstant, splitAcrossRows } from "../../time";
import { withAlpha } from "../theme";
import type { Helicorder } from "./Helicorder";
import { rowY, timeToXY, xyToTime, type Layout } from "./layout";

export function drawSpans(c: Helicorder, l: Layout): void {
  c.spanRects.begin();
  // Each event is a box in its type's colour across the rows it spans; no text, so a busy drum stays readable.
  // What it is shows on hover (the page's tooltip) and on click (the event's details).
  for (const s of [...c.spans].sort((a, b) => a.start - b.start)) {
    const hovered = c.hoverEvent === s.id;
    for (const p of splitAcrossRows(s.start, Math.max(s.end, s.start + 1000), c.rows)) {
      const r = c.rows[p.row]!;
      const x0 = l.left + ((p.start - r.start) / (r.end - r.start)) * l.width;
      const x1 = l.left + ((p.end - r.start) / (r.end - r.start)) * l.width;
      const rect = c.spanRects.take();
      (rect as unknown as { __event?: string }).__event = s.id;
      rect.setShape({ x: x0, y: rowY(c, p.row, l) + 1, width: Math.max(4, x1 - x0), height: Math.max(2, l.rh - 2), r: 2 });
      rect.setStyle({ fill: withAlpha(s.color, s.selected ? 0.45 : hovered ? 0.38 : 0.28), stroke: s.color, lineWidth: s.selected ? 2 : 1 });
    }
  }
  c.spanRects.end();
}

export function drawSelection(c: Helicorder, l: Layout): void {
  c.selRects.begin();
  const s = c.selection;
  const th = c.theme;
  if (s) {
    for (const p of splitAcrossRows(s.start, s.end, c.rows)) {
      const r = c.rows[p.row]!;
      const x0 = l.left + ((p.start - r.start) / (r.end - r.start)) * l.width;
      const x1 = l.left + ((p.end - r.start) / (r.end - r.start)) * l.width;
      const rect = c.selRects.take();
      rect.setShape({ x: x0, y: rowY(c, p.row, l), width: Math.max(2, x1 - x0), height: l.rh });
      rect.setStyle({ fill: withAlpha(th.accent, th.dark ? 0.22 : 0.14), stroke: th.accent, lineWidth: 1.5 });
    }
  }
  c.selRects.end();
}

export function drawNow(c: Helicorder, l: Layout): void {
  if (c.o.end !== null) {
    c.nowMark.hide();
    return;
  }
  const p = timeToXY(c, Date.now(), l);
  if (!p) {
    c.nowMark.hide();
    return;
  }
  const y = rowY(c, p.row, l);
  c.nowMark.setShape({ x1: p.x, y1: y + 1, x2: p.x, y2: y + l.rh - 1 });
  c.nowMark.setStyle({ stroke: c.theme.accent, lineWidth: 2 });
  c.nowMark.show();
}

export function drawCross(c: Helicorder, l: Layout): void {
  const h = c.hover;
  const t = h ? xyToTime(c, h.x, h.y, l) : null;
  if (!h || t === null) {
    c.cross.hide();
    c.crossLabel.hide();
    return;
  }
  const th = c.theme;
  const row = Math.floor((h.y - l.top) / l.rh);
  const y = rowY(c, row, l);
  const x = Math.round(h.x) + 0.5;
  c.cross.setShape({ x1: x, y1: y - l.rh * 0.5, x2: x, y2: y + l.rh * 1.5 });
  c.cross.setStyle({ stroke: th.muted, lineDash: [3, 3], lineWidth: 1 });
  c.cross.show();
  c.crossLabel.attr({ x, y: y - 2 });
  c.crossLabel.setStyle({ text: formatInstant(t, c.opts.timeZone, false).slice(11), fill: th.surface, backgroundColor: th.fg, padding: [2, 5], borderRadius: 4, font: `600 12px ${th.mono}`, align: x > l.left + l.width - 60 ? "right" : "center", verticalAlign: "bottom" });
  c.crossLabel.show();
}

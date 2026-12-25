/** Drawing a frame: rows requested from the worker, the shared amplitude scale applied, traces placed. */
import { type RowsResponse } from "../../engine";
import { localParts } from "../../time";
import { withAlpha } from "../theme";
import { TraceShape } from "../trace";
import type { Helicorder } from "./Helicorder";
import { columnCount, layout, rowY, type Layout } from "./layout";
import { heliKey, markOnce } from "./loading";
import { AXIS_H, GUTTER, type RowsReq } from "./options";
import { drawCross, drawNow, drawSelection, drawSpans } from "./overlays";

export function frame(c: Helicorder): void {
  const l = layout(c);
  const th = c.theme;
  c.hit.setShape({ x: l.left, y: l.top, width: l.width, height: l.bottom - l.top });

  // Minutes into the row across the top.
  c.axis.update({
    t0: 0,
    t1: c.o.intervalMs,
    left: l.left,
    width: l.width,
    top: l.top,
    bottom: l.bottom,
    labelY: AXIS_H - 5,
    timeZone: "UTC",
    theme: th,
    offsetLabels: (t) => (t === 0 ? "+0" : t % 60_000 === 0 ? `+${t / 60_000} min` : `+${t / 1000} s`),
  });

  // Row start times down the left, the date where a row starts a new day.
  c.rowLabels.begin();
  c.rowLines.begin();
  const every = Math.max(1, Math.ceil(14 / l.rh));
  c.rows.forEach((r, i) => {
    const y = rowY(c, i, l) + l.rh / 2;
    const line = c.rowLines.take();
    line.setShape({ x1: l.left, y1: Math.round(y) + 0.5, x2: l.left + l.width, y2: Math.round(y) + 0.5 });
    line.setStyle({ stroke: withAlpha(th.line.startsWith("#") ? th.line : "#dfe3ee", 0.6), lineWidth: 1 });
    if (i % every !== 0 && i !== c.rows.length - 1) return;
    const p = localParts(r.start, c.opts.timeZone);
    const newDay = (p.h === 0 && p.mi === 0) || i === 0;
    const t = c.rowLabels.take();
    t.attr({ x: GUTTER - 8, y });
    t.setStyle({
      text: `${newDay ? `${String(p.d).padStart(2, "0")}/${String(p.mo).padStart(2, "0")} ` : ""}${String(p.h).padStart(2, "0")}:${String(p.mi).padStart(2, "0")}`,
      fill: newDay ? th.fg : th.muted,
      font: `${newDay ? 600 : 500} 12px ${th.mono}`,
      align: "right",
      verticalAlign: "middle",
    });
  });
  c.rowLabels.end();
  c.rowLines.end();

  drawSpans(c, l);
  drawSelection(c, l);
  drawNow(c, l);
  drawCross(c, l);

  if (c.needData && c.stream && c.rows.length) {
    c.needData = false;
    const key = heliKey(c)!;
    c.gate.request({ key, rows: c.rows.map((r) => ({ start: r.start, end: r.end })), columns: columnCount(c), amp: c.amp });
  }
  if (c.drawn && c.tracesDirty) {
    c.tracesDirty = false;
    layoutTraces(c, l);
  }
}

export function apply(c: Helicorder, req: RowsReq, res: RowsResponse): void {
  if (req.key !== heliKey(c)) {
    c.schedule(true);
    return;
  }
  c.drawn = { req, res };
  c.tracesDirty = true;
  if (res.rows.some((r) => r.kind !== "empty")) markOnce(c, "wavecharts:heli:first-draw");
  c.schedule();
}

export function layoutTraces(c: Helicorder, l: Layout): void {
  const { req, res } = c.drawn!;
  const th = c.theme;
  while (c.traces.length < req.rows.length) {
    const tr = new TraceShape({ silent: true, z: 10, style: { lineWidth: 1, fill: null as unknown as string, lineJoin: "round" } });
    c.traceGroup.add(tr);
    c.traces.push(tr);
  }
  const half = Number.isFinite(res.halfRange) && res.halfRange > 0 ? res.halfRange : 1;
  const k = (l.rh * 0.42 * c.amp) / half;
  c.traces.forEach((tr, i) => {
    // The response's rows are the requested rows; place them where those times are now (after a row shift).
    const r = req.rows[i];
    const row = r ? c.rows.findIndex((x) => x.start === r.start) : -1;
    const view = res.rows[i];
    if (row < 0 || !view || view.kind === "empty" || !Number.isFinite(res.centres[i]!)) {
      tr.hide();
      return;
    }
    tr.show();
    tr.setShape({ view, left: l.left, width: l.width, columns: req.columns, cy: rowY(c, row, l) + l.rh / 2, centre: res.centres[i]!, k, clip: l.rh * Math.max(0.5, c.o.clipRows) });
    tr.setStyle({ stroke: th.rowColors[row % 2]!, lineWidth: 1 });
  });
}

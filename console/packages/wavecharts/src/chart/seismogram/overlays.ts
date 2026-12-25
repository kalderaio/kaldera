/** Overlays: event spans, the pick window, phase picks, the crosshair and its readout. */
import { formatInstant } from "../../time";
import { withAlpha } from "../theme";
import type { Seismogram } from "./Seismogram";
import { formatAmp } from "./format";
import { timeToX, trackY, xToTime, type Layout } from "./layout";
import { AXIS_H } from "./types";

export function drawSpans(c: Seismogram, l: Layout): void {
  c.spans.begin();
  c.spanLabels.begin();
  let labelEnd = -Infinity;
  for (const s of [...c.spansData].sort((a, b) => a.start - b.start)) {
    if (s.end < c.t0 || s.start > c.t1) continue;
    const x0 = Math.max(l.left, timeToX(c, s.start, l));
    const x1 = Math.min(l.left + l.width, timeToX(c, s.end, l));
    const r = c.spans.take();
    (r as unknown as { __event?: string }).__event = s.id;
    r.setShape({ x: x0, y: l.top, width: Math.max(2, x1 - x0), height: l.bottom - l.top });
    r.setStyle({ fill: withAlpha(s.color, s.selected ? 0.2 : 0.11), stroke: withAlpha(s.color, 0.7), lineWidth: s.selected ? 1.5 : 1 });
    if (x0 < labelEnd) continue;
    labelEnd = x0 + s.label.length * 7.5 + 14;
    const t = c.spanLabels.take();
    t.attr({ x: x0 + 4, y: l.top + 3 });
    t.setStyle({ text: s.label, fill: "#fff", backgroundColor: s.color, padding: [1, 5], borderRadius: 4, font: `600 12px ${c.theme.font}`, verticalAlign: "top" });
  }
  c.spans.end();
  c.spanLabels.end();
}

export function drawPickWindow(c: Seismogram, l: Layout): void {
  const w = c.pick;
  if (!w) {
    c.winRect.hide();
    c.winEdges.forEach((e) => e.hide());
    c.winLabel.hide();
    return;
  }
  const x0 = timeToX(c, w.start, l);
  const x1 = timeToX(c, w.end, l);
  const th = c.theme;
  c.winRect.setShape({ x: x0, y: l.top, width: Math.max(1, x1 - x0), height: l.bottom - l.top });
  c.winRect.setStyle({ fill: withAlpha(th.accent, th.dark ? 0.16 : 0.1) });
  c.winRect.show();
  [x0, x1].forEach((x, i) => {
    const e = c.winEdges[i]!;
    e.setShape({ x1: x, y1: l.top, x2: x, y2: l.bottom });
    e.setStyle({ stroke: th.accent, lineWidth: 2, lineDash: i === 0 ? false : [4, 3] });
    e.show();
  });
  // At the bottom of the window, clear of the phase labels at the top of each track.
  c.winLabel.attr({ x: (x0 + x1) / 2, y: l.bottom - 3 });
  c.winLabel.setStyle({ text: `${((w.end - w.start) / 1000).toFixed(1)} s`, fill: th.accentSoft && th.dark ? th.fg : "#fff", backgroundColor: th.accent, padding: [1, 6], borderRadius: 4, font: `600 12px ${th.font}`, align: "center", verticalAlign: "bottom" });
  c.winLabel.show();
}

const POLARITY_MARK = { up: "↑", down: "↓", uncertain: "?" } as const;

export function drawPicks(c: Seismogram, l: Layout): void {
  c.pickLines.begin();
  c.pickLabels.begin();
  const th = c.theme;
  for (const p of c.picks) {
    let i = c.tracks.findIndex((t) => t.id === p.trackId);
    if (i < 0) i = c.tracks.findIndex((t) => t.pickSid === p.sid);
    if (i < 0 || p.time < c.t0 || p.time > c.t1) continue;
    const x = Math.round(timeToX(c, p.time, l)) + 0.5;
    const y = trackY(c, i, l);
    const color = p.phase === "P" ? th.accent : th.warn;
    const sel = p.id === c.selectedPick;
    const line = c.pickLines.take();
    (line as unknown as { __pick?: string }).__pick = p.id;
    line.setShape({ x1: x, y1: y, x2: x, y2: y + l.th });
    line.setStyle({ stroke: color, lineWidth: sel ? 3 : 2 });
    const t = c.pickLabels.take();
    t.attr({ x: x + 3, y: y + 2 });
    t.setStyle({ text: p.phase + (p.polarity ? POLARITY_MARK[p.polarity] : ""), fill: "#fff", backgroundColor: color, padding: [0, 4], borderRadius: 3, font: `700 12px ${th.font}`, verticalAlign: "top" });
  }
  c.pickLines.end();
  c.pickLabels.end();
}

/** Candidates: a dashed muted line and a faint label ("P?") on their tracks, under the event's picks. */
export function drawCandidates(c: Seismogram, l: Layout): void {
  c.candLines.begin();
  c.candLabels.begin();
  const th = c.theme;
  for (const p of c.candidates) {
    let i = c.tracks.findIndex((t) => t.sid === p.sid && !t.derive);
    if (i < 0) i = c.tracks.findIndex((t) => t.pickSid === p.sid || t.sid === p.sid);
    if (i < 0 || p.time < c.t0 || p.time > c.t1) continue;
    const x = Math.round(timeToX(c, p.time, l)) + 0.5;
    const y = trackY(c, i, l);
    const color = p.phase === "S" ? th.warn : th.accent;
    const line = c.candLines.take();
    (line as unknown as { __candidate?: string }).__candidate = p.id;
    line.setShape({ x1: x, y1: y + 2, x2: x, y2: y + l.th - 2 });
    line.setStyle({ stroke: withAlpha(color, p.selected ? 0.9 : 0.45), lineWidth: p.selected ? 2.5 : 2, lineDash: [4, 3] });
    const t = c.candLabels.take();
    t.attr({ x: x + 3, y: y + l.th - 2 });
    t.setStyle({ text: `${p.phase}?`, fill: color, backgroundColor: withAlpha(th.surface, 0.85), padding: [0, 3], borderRadius: 3, font: `600 12px ${th.font}`, verticalAlign: "bottom", opacity: p.selected ? 1 : 0.7 });
  }
  c.candLines.end();
  c.candLabels.end();
}

export function drawCrosshair(c: Seismogram, l: Layout): void {
  const h = c.hover;
  if (!h || h.x < l.left || h.x > l.left + l.width) {
    c.crossLine.hide();
    c.crossLabel.hide();
    return;
  }
  const th = c.theme;
  const x = Math.round(h.x) + 0.5;
  c.crossLine.setShape({ x1: x, y1: l.top, x2: x, y2: l.bottom });
  c.crossLine.setStyle({ stroke: th.muted, lineWidth: 1, lineDash: [3, 3] });
  c.crossLine.show();
  const time = xToTime(c, h.x);
  c.crossLabel.attr({ x, y: AXIS_H - 3 });
  c.crossLabel.setStyle({ text: formatInstant(time, c.opts.timeZone).slice(11), fill: th.surface, backgroundColor: th.fg, padding: [2, 5], borderRadius: 4, font: `600 12px ${th.mono}`, align: "center", verticalAlign: "bottom" });
  c.crossLabel.show();
}

export function cursorText(c: Seismogram, time: number, track: number): string {
  const t = c.tracks[track];
  const d = c.drawn;
  let value = "";
  if (t && d) {
    const v = d.views[track];
    if (v && v.kind === "minmax") {
      const c = Math.floor(((time - d.t0) / (d.t1 - d.t0)) * v.min.length);
      const lo = v.min[c];
      const hi = v.max[c];
      if (lo !== undefined && lo === lo) value = ` · ${formatAmp(lo, t)} … ${formatAmp(hi!, t)}`;
    } else if (v && v.kind === "points") {
      const col = ((time - d.t0) / (d.t1 - d.t0)) * c.requested.columns;
      let best = -1;
      let bd = Infinity;
      for (let i = 0; i < v.x.length; i++) {
        const dd = Math.abs(v.x[i]! - col);
        if (dd < bd) {
          bd = dd;
          best = i;
        }
      }
      if (best >= 0) value = ` · ${formatAmp(v.y[best]!, t)}`;
    }
  }
  return `${formatInstant(time, c.opts.timeZone)}${t ? ` · ${t.label}` : ""}${value}`;
}

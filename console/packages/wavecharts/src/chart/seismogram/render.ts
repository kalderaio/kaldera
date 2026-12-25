/** Drawing a frame: the view requested from the worker, applied traces, track furniture and spectrograms. */
import { Image as ZImage, Rect, Text } from "zrender";
import { type SpectrogramResponse, type ViewResponse } from "../../engine";
import { withAlpha } from "../theme";
import { TraceShape } from "../trace";
import type { Seismogram } from "./Seismogram";
import { dataKey, extentOf, formatAmp } from "./format";
import { layout, timeToX, trackY, type Layout } from "./layout";
import { markOnce } from "./loading";
import { heldScales, lockKey } from "./scaleLock";
import { drawCandidates, drawCrosshair, drawPickWindow, drawPicks, drawSpans } from "./overlays";
import { AXIS_H, type SeismoTrack, type TrackEls, type ViewReq } from "./types";

export function frame(c: Seismogram): void {
  const l = layout(c);
  const th = c.theme;
  c.hit.setShape({ x: l.left, y: l.top, width: l.width, height: l.bottom - l.top });

  c.axis.update({ t0: c.t0, t1: c.t1, left: l.left, width: l.width, top: l.top, bottom: l.bottom, labelY: AXIS_H - 6, timeZone: c.opts.timeZone, theme: th });

  // Tracks: backgrounds, labels and the instant transform of the last drawn traces.
  c.tracks.forEach((t, i) => {
    const e = c.els[i]!;
    const y = trackY(c, i, l);
    e.bg.setShape({ x: l.left, y, width: l.width, height: l.th });
    e.bg.setStyle({ fill: i % 2 ? th.surface : withAlpha(th.surface2.startsWith("#") ? th.surface2 : "#eef1f8", 0.55), stroke: null as unknown as string });
    // Shared scaling compares amplitudes across tracks, so a large signal overlaps its neighbours as on paper;
    // per-track scaling keeps each trace within its own track.
    e.clip.setShape(c.scaling === "shared" ? { x: l.left, y: l.top, width: l.width, height: l.bottom - l.top } : { x: l.left, y, width: l.width, height: l.th });
    e.label.attr({ x: 12, y: y + Math.min(l.th / 2, 18) });
    e.label.setStyle({ text: t.label, fill: th.fg, font: `600 12px ${th.font}`, verticalAlign: "middle" });
    e.sub.attr({ x: 12, y: y + Math.min(l.th / 2, 18) + 15 });
    const s = c.drawn?.scales[i];
    const hasData = c.drawn?.views[i] && c.drawn.views[i]!.kind !== "empty";
    e.sub.setStyle({ text: s && hasData && l.th > 34 ? `±${formatAmp(s.half / (c.amp * (c.trackAmp.get(t.id) ?? 1)), t)}` : "", fill: th.muted, font: `500 12px ${th.mono}`, verticalAlign: "middle" });
    if (c.drawn) {
      const sx = (c.drawn.t1 - c.drawn.t0) / (c.t1 - c.t0);
      const ex = l.left - l.left * sx + ((c.drawn.t0 - c.t0) / (c.t1 - c.t0)) * l.width;
      e.trace.attr({ scaleX: sx, x: ex });
    }
    e.trace.setStyle({ stroke: c.showSpec ? (th.dark ? "#ffffff" : "#ffffff") : th.fg, opacity: c.showTrace ? 1 : 0 });
    placeSpectrogram(c, e, t, y, l);
  });

  drawSpans(c, l);
  drawPickWindow(c, l);
  drawCandidates(c, l);
  drawPicks(c, l);
  drawCrosshair(c, l);

  if (c.needData && c.tracks.length > 0) {
    c.needData = false;
    const columns = Math.max(10, Math.round(l.width * (c.opts.devicePixelRatio ?? (window.devicePixelRatio || 1))));
    c.gate.request({ t0: c.t0, t1: c.t1, columns, tracks: c.tracks, filter: c.filter });
  }
}

export function applyView(c: Seismogram, req: ViewReq, res: ViewResponse): void {
  // The response is drawn for the view it was asked for; the instant transform maps it to the current view.
  if (req.tracks !== c.tracks) {
    c.needData = true;
    c.schedule();
    return;
  }
  c.requested = req;
  const l = layout(c);
  // The held scale (scaleLock.ts): fitted once per window, kept while panning and zooming in time.
  const extents = res.tracks.map((v) => extentOf(v));
  const held = heldScales(c.scaleLock, lockKey(c.tracks.map((t) => t.id), c.filter, c.scaling), c.tracks.map((t) => t.id), extents, c.scaling, c.loading === 0);
  c.scaleLock = held.lock;
  // A track without data keeps the shared scale but shows no amplitude label (see frame).
  const columns = req.columns;
  if (res.tracks.some((v) => v.kind !== "empty")) markOnce(c, "wavecharts:seis:first-draw");
  c.drawn = { t0: req.t0, t1: req.t1, views: res.tracks, scales: held.scales };
  c.tracks.forEach((t, i) => {
    const e = c.els[i]!;
    const s = c.drawn!.scales[i]!;
    const amp = c.amp * (c.trackAmp.get(t.id) ?? 1);
    const y = trackY(c, i, l);
    e.trace.attr({ scaleX: 1, x: 0 });
    e.trace.setShape({
      view: res.tracks[i] ?? null,
      left: l.left,
      width: l.width,
      columns,
      cy: y + l.th / 2,
      centre: s.centre,
      k: ((l.th / 2) * 0.92 * amp) / s.half,
      clip: c.scaling === "shared" ? Infinity : l.th / 2,
    });
  });
  c.schedule();
}

export function makeTrack(c: Seismogram): TrackEls {
  const clip = new Rect({ shape: { x: 0, y: 0, width: 0, height: 0 } });
  const trace = new TraceShape({ silent: true, z: 10, style: { lineWidth: 1, fill: null as unknown as string, strokeNoScale: true, lineJoin: "round" } });
  trace.setClipPath(clip);
  const bg = new Rect({ silent: true, z: -1 });
  const label = new Text({ silent: true, z: 5 });
  const sub = new Text({ silent: true, z: 5 });
  const spec = new ZImage({ silent: true, z: 2 });
  spec.setClipPath(new Rect({ shape: { x: 0, y: 0, width: 0, height: 0 } }));
  c.bgGroup.add(bg);
  c.bgGroup.add(spec);
  c.traceGroup.add(trace);
  c.overlay.add(label);
  c.overlay.add(sub);
  return { trace, bg, label, sub, spec, specKey: "", clip };
}

export function placeSpectrogram(c: Seismogram, e: TrackEls, t: SeismoTrack, y: number, l: Layout): void {
  if (!c.showSpec || !c.loaded) {
    e.spec.hide();
    return;
  }
  const key = `${t.sid}|${c.filter}|${c.loaded.start}|${c.loaded.end}`;
  if (e.specKey !== key) {
    e.specKey = key;
    e.spec.hide();
    const { start, end } = c.loaded;
    c.opts.client.spectrogram(dataKey(t.sid), start, end, c.filter ?? undefined, 25).then((sp) => {
      if (c.disposed || e.specKey !== key) return;
      (e.spec as unknown as { __sp?: SpectrogramResponse }).__sp = sp;
      if (sp?.bitmap) e.spec.setStyle({ image: sp.bitmap as unknown as HTMLImageElement });
      c.schedule();
    });
    return;
  }
  const sp = (e.spec as unknown as { __sp?: SpectrogramResponse }).__sp;
  if (!sp?.bitmap) return;
  const x0 = timeToX(c, sp.t0, l);
  const x1 = timeToX(c, sp.t1, l);
  e.spec.setStyle({ x: x0, y, width: Math.max(1, x1 - x0), height: l.th });
  (e.spec.getClipPath() as Rect).setShape({ x: l.left, y, width: l.width, height: l.th });
  e.spec.show();
}

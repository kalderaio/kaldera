/** Pointer, wheel and keyboard: pan, zoom, zoom box, picking windows and phases, the cursor readout. */
import { withAlpha } from "../theme";
import type { Seismogram } from "./Seismogram";
import { layout, timeToX, trackAt, xToTime } from "./layout";
import { ensureLoaded } from "./loading";
import { cursorText } from "./overlays";
import { EDGE_PX, MIN_VIEW_MS } from "./types";

export function bindInput(c: Seismogram): void {
  const zr = c.zr;
  const pos = (e: { offsetX: number; offsetY: number }) => ({ x: e.offsetX, y: e.offsetY });

  zr.on("mousemove", (e) => {
    const p = pos(e);
    const track = trackAt(c, p.y);
    c.hover = { ...p, track };
    if (c.drag) onDrag(c, p.x, p.y);
    else updateHoverCursor(c, p.x, track);
    const time = xToTime(c, p.x);
    const l = layout(c);
    c.events.emit("cursor", p.x >= l.left && p.x <= l.left + l.width ? { time, trackId: c.tracks[track]?.id ?? null, text: cursorText(c, time, track) } : null);
    c.schedule();
  });
  zr.on("globalout", () => {
    if (c.drag) return;
    c.hover = null;
    c.events.emit("cursor", null);
    c.schedule();
  });
  zr.on("mousedown", (e) => {
    const ev = e.event as MouseEvent;
    if (ev.button !== 0) return;
    c.dom.focus({ preventScroll: true });
    const p = pos(e);
    const l = layout(c);
    if (p.x < l.left || p.x > l.left + l.width || p.y < l.top) return;
    const t = xToTime(c, p.x);
    const target = e.target as unknown as { __pick?: string; __candidate?: string } | undefined;
    if (target?.__candidate) {
      c.events.emit("candidate", { id: target.__candidate, via: "click", x: p.x, y: p.y });
      return;
    }
    if (target?.__pick) {
      c.selectedPick = target.__pick;
      c.drag = { kind: "phase", id: target.__pick };
      c.schedule();
      return;
    }
    c.selectedPick = null;
    if (c.mode === "zoom" || c.zoomOnce || ev.altKey) {
      c.drag = { kind: "zoom", anchor: t, x: p.x };
      return;
    }
    if (c.mode === "pick") {
      const w = c.pick;
      if (w) {
        const xs = timeToX(c, w.start, l);
        const xe = timeToX(c, w.end, l);
        if (Math.abs(p.x - xs) <= EDGE_PX) {
          c.drag = { kind: "pick-edge", edge: "start" };
          return;
        }
        if (Math.abs(p.x - xe) <= EDGE_PX) {
          c.drag = { kind: "pick-edge", edge: "end" };
          return;
        }
        if (p.x > xs && p.x < xe && !ev.shiftKey) {
          c.drag = { kind: "pick-move", x: p.x, start: w.start, end: w.end };
          return;
        }
      }
      c.drag = { kind: "pick-new", anchor: t };
      c.pick = { start: t, end: t };
      c.schedule();
      return;
    }
    c.drag = { kind: "pan", x: p.x, t0: c.t0, t1: c.t1 };
    c.hit.attr({ cursor: "grabbing" });
  });

  const up = () => {
    const d = c.drag;
    if (!d) return;
    c.drag = null;
    c.hit.attr({ cursor: c.mode === "pan" ? "grab" : "crosshair" });
    if (d.kind === "pick-new" || d.kind === "pick-move" || d.kind === "pick-edge") {
      if (c.pick && c.pick.end - c.pick.start < 300) c.pick = null; // a click, not a drag
      c.events.emit("pickWindow", c.pick);
    } else if (d.kind === "phase") {
      c.events.emit("picks", c.picks);
    } else if (d.kind === "zoom") {
      c.zoomBox.hide();
      c.zoomOnce = false;
      const t = c.hover ? xToTime(c, c.hover.x) : d.anchor;
      const a = Math.min(t, d.anchor);
      const b = Math.max(t, d.anchor);
      if (b - a >= MIN_VIEW_MS) c.setView(a, b);
    }
    c.schedule();
  };
  document.addEventListener("mouseup", up);

  const wheel = (ev: WheelEvent) => {
    ev.preventDefault();
    const rect = c.dom.getBoundingClientRect();
    const x = ev.clientX - rect.left;
    const y = ev.clientY - rect.top;
    const dy = ev.deltaMode === 1 ? ev.deltaY * 16 : ev.deltaY;
    if (ev.shiftKey || ev.altKey) {
      const track = ev.altKey ? c.tracks[trackAt(c, y)]?.id : undefined;
      c.scaleAmplitude(Math.exp(-dy * 0.002), track);
      return;
    }
    if (Math.abs(ev.deltaX) > Math.abs(ev.deltaY)) {
      c.pan(ev.deltaX / Math.max(200, rect.width));
      return;
    }
    c.zoom(Math.exp(dy * 0.0015), xToTime(c, x));
  };
  c.dom.addEventListener("wheel", wheel, { passive: false });

  const key = (ev: KeyboardEvent) => {
    if (ev.target !== c.dom || ev.metaKey || ev.ctrlKey) return;
    const k = ev.key;
    const handled = () => ev.preventDefault();
    if (k === "ArrowLeft") (c.pan(ev.shiftKey ? -0.5 : -0.1), handled());
    else if (k === "ArrowRight") (c.pan(ev.shiftKey ? 0.5 : 0.1), handled());
    else if (k === "ArrowUp" && ev.shiftKey) (c.zoom(0.8), handled());
    else if (k === "ArrowDown" && ev.shiftKey) (c.zoom(1.25), handled());
    else if (k === "ArrowUp") (c.scaleAmplitude(1.25), handled());
    else if (k === "ArrowDown") (c.scaleAmplitude(0.8), handled());
    else if (k === "+" || k === "=") (c.zoom(0.8), handled());
    else if (k === "-" || k === "_") (c.zoom(1.25), handled());
    else if (k === "f" || k === "F") (c.fit(), handled());
    else if (k === "e" || k === "E") (c.firstMinute(), handled());
    else if (k === "r" || k === "R") (c.resetAmplitude(), handled());
    else if (k === "z" || k === "Z") ((c.zoomOnce = true), handled());
    else if (k === "p" || k === "P") (c.placePhase("P"), handled());
    else if (k === "s" || k === "S") (c.placePhase("S"), handled());
    else if (k === "u" || k === "U") (c.setPolarity("up") && handled());
    else if (k === "d" || k === "D") (c.setPolarity("down") && handled());
    else if (k === "x" || k === "X") (c.setPolarity("uncertain") && handled());
    else if (k === "i" || k === "I") {
      const cand = c.candidateAtCursor();
      if (cand && c.hover) (c.events.emit("candidate", { id: cand.id, via: "key", x: c.hover.x, y: c.hover.y }), handled());
    }
    else if (k === "Delete" || k === "Backspace") {
      if (c.selectedPick) (c.removeSelectedPick(), handled());
    } else if (k === "Escape") {
      if (c.pick) {
        c.pick = null;
        c.events.emit("pickWindow", null);
        c.schedule();
        handled();
      }
    }
  };
  c.dom.addEventListener("keydown", key);

  c.unbind = () => {
    document.removeEventListener("mouseup", up);
    c.dom.removeEventListener("wheel", wheel);
    c.dom.removeEventListener("keydown", key);
  };
}

export function updateHoverCursor(c: Seismogram, x: number, track: number): void {
  if (c.mode !== "pick" || !c.pick || track < 0) return;
  const l = layout(c);
  const xs = timeToX(c, c.pick.start, l);
  const xe = timeToX(c, c.pick.end, l);
  const edge = Math.abs(x - xs) <= EDGE_PX || Math.abs(x - xe) <= EDGE_PX;
  c.hit.attr({ cursor: edge ? "ew-resize" : x > xs && x < xe ? "move" : "crosshair" });
}

export function onDrag(c: Seismogram, x: number, _y: number): void {
  const d = c.drag!;
  const l = layout(c);
  const t = xToTime(c, x);
  switch (d.kind) {
    case "pan": {
      const dt = ((x - d.x) / l.width) * (d.t1 - d.t0);
      c.t0 = d.t0 - dt;
      c.t1 = d.t1 - dt;
      ensureLoaded(c);
      c.emitView();
      c.needData = true;
      break;
    }
    case "pick-new":
      c.pick = { start: Math.min(d.anchor, t), end: Math.max(d.anchor, t) };
      break;
    case "pick-move": {
      const dt = ((x - d.x) / l.width) * (c.t1 - c.t0);
      c.pick = { start: d.start + dt, end: d.end + dt };
      break;
    }
    case "pick-edge":
      if (c.pick) {
        const o = d.edge === "start" ? c.pick.end : c.pick.start;
        c.pick = { start: Math.min(o, t), end: Math.max(o, t) };
        if (t > o && d.edge === "start") d.edge = "end";
        else if (t < o && d.edge === "end") d.edge = "start";
      }
      break;
    case "phase":
      c.picks = c.picks.map((p) => (p.id === d.id ? { ...p, time: t } : p));
      break;
    case "zoom": {
      const th = c.theme;
      c.zoomBox.setShape({ x: Math.min(x, d.x), y: l.top, width: Math.abs(x - d.x), height: l.bottom - l.top });
      c.zoomBox.setStyle({ fill: withAlpha(th.fg, 0.08), stroke: th.muted, lineDash: [4, 3] });
      c.zoomBox.show();
      break;
    }
  }
}

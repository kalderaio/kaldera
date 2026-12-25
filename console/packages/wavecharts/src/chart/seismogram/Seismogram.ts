/**
 * The seismogram: the selected window of several channels on one time axis, at full rate, with
 * filtering, spectrograms and picking. Interaction state lives here; the page receives only results (the view,
 * the event window, the picks and the cursor) through events.
 */
// zrender registers its canvas painter as a side effect of this module; a production build drops it unless it is
// imported explicitly, and zrender.init then fails ("is not a constructor").
import "zrender/lib/canvas/canvas.js";
import * as zrender from "zrender";
import { Group, Line, Rect, Text } from "zrender";
import { type TraceView } from "../../envelope";
import { type ViewResponse } from "../../engine";
import { RequestGate } from "../../gate";
import { TimeAxis } from "../axis";
import { Emitter } from "../emitter";
import { Pool } from "../pool";
import { onThemeChange, readChartTheme, type ChartTheme } from "../theme";
import { dataKey } from "./format";
import { bindInput } from "./input";
import { nearestCandidate } from "./candidates";
import { xToTime } from "./layout";
import { ensureLoaded, load } from "./loading";
import { applyView, frame, makeTrack } from "./render";
import { type ScaleLock } from "./scaleLock";
import { type CandidatePick, type EventSpan, MAX_VIEW_MS, MIN_VIEW_MS, type Phase, type PhasePick, type PickWindow, type Polarity, type SeismoMode, type SeismoTrack, type SeismogramEvents, type SeismogramOptions, type TrackEls, type ViewReq } from "./types";

export let pickSeq = 0;

export class Seismogram {
  readonly events = new Emitter<SeismogramEvents>();
  zr: zrender.ZRenderType;
  theme: ChartTheme;
  root = new Group();
  gridGroup = new Group();
  bgGroup = new Group();
  traceGroup = new Group();
  overlay = new Group();
  axis: TimeAxis;
  els: TrackEls[] = [];
  spans: Pool<Rect>;
  spanLabels: Pool<Text>;
  pickLines: Pool<Line>;
  pickLabels: Pool<Text>;
  candLines: Pool<Line>;
  candLabels: Pool<Text>;
  hit: Rect;
  crossLine: Line;
  crossLabel: Text;
  winRect: Rect;
  winEdges: [Line, Line];
  winLabel: Text;
  zoomBox: Rect;
  gate: RequestGate<ViewReq, { req: ViewReq; res: ViewResponse }>;
  unsubTheme: () => void;
  raf = 0;
  disposed = false;

  tracks: SeismoTrack[] = [];
  t0 = 0;
  t1 = 60_000;
  window: PickWindow | null = null;
  filter: string | null;
  scaling: "shared" | "track";
  amp = 1;
  trackAmp = new Map<string, number>();
  mode: SeismoMode;
  pick: PickWindow | null = null;
  picks: PhasePick[] = [];
  selectedPick: string | null = null;
  candidates: CandidatePick[] = [];
  spansData: EventSpan[] = [];
  showSpec = false;
  showTrace = true;
  hover: { x: number; y: number; track: number } | null = null;
  drawn: { t0: number; t1: number; views: TraceView[]; scales: { centre: number; half: number }[] } | null = null;
  loaded: { start: number; end: number } | null = null;
  /** The amplitude scale held while moving through time (scaleLock.ts); null fits the next settled view. */
  scaleLock: ScaleLock | null = null;
  loading = 0;
  drag:
    | { kind: "pan"; x: number; t0: number; t1: number }
    | { kind: "pick-new"; anchor: number }
    | { kind: "pick-move"; x: number; start: number; end: number }
    | { kind: "pick-edge"; edge: "start" | "end" }
    | { kind: "phase"; id: string }
    | { kind: "zoom"; anchor: number; x: number }
    | null = null;
  zoomOnce = false;

  constructor(
    readonly dom: HTMLElement,
    readonly opts: SeismogramOptions,
  ) {
    this.theme = readChartTheme();
    this.filter = opts.filter ?? null;
    this.scaling = opts.scaling ?? "shared";
    this.mode = opts.mode ?? "pan";
    this.zr = zrender.init(dom, { renderer: "canvas", devicePixelRatio: opts.devicePixelRatio });
    this.zr.add(this.root);
    this.root.add(this.bgGroup);
    this.root.add(this.gridGroup);
    this.root.add(this.traceGroup);
    this.root.add(this.overlay);
    this.axis = new TimeAxis(this.gridGroup);
    this.root.add(this.axis.group);
    this.spans = new Pool(this.bgGroup, () => {
      const r = new Rect({ z: 1, cursor: "pointer" });
      r.on("click", () => {
        const id = (r as unknown as { __event?: string }).__event;
        if (id) this.events.emit("eventClick", id);
      });
      return r;
    });
    this.spanLabels = new Pool(this.overlay, () => new Text({ silent: true, z: 30 }));
    this.pickLines = new Pool(this.overlay, () => new Line({ z: 40, cursor: "ew-resize" }));
    this.pickLabels = new Pool(this.overlay, () => new Text({ silent: true, z: 41 }));
    this.candLines = new Pool(this.overlay, () => new Line({ z: 38, cursor: "pointer" }));
    this.candLabels = new Pool(this.overlay, () => new Text({ silent: true, z: 39 }));
    this.hit = new Rect({ z: 0, style: { fill: "rgba(0,0,0,0)" }, cursor: "grab" });
    this.bgGroup.add(this.hit);
    this.winRect = new Rect({ z: 20, silent: true });
    this.winEdges = [new Line({ z: 21, silent: true }), new Line({ z: 21, silent: true })];
    this.winLabel = new Text({ z: 22, silent: true });
    this.zoomBox = new Rect({ z: 50, silent: true });
    this.crossLine = new Line({ z: 60, silent: true });
    this.crossLabel = new Text({ z: 61, silent: true });
    [this.winRect, ...this.winEdges, this.winLabel, this.zoomBox, this.crossLine, this.crossLabel].forEach((e) => {
      this.overlay.add(e);
      e.hide();
    });

    this.gate = new RequestGate(
      (_id, r) => this.opts.client.view(r.tracks.map((t) => ({ key: dataKey(t.sid), filter: r.filter ?? undefined })), { t0: r.t0, t1: r.t1, width: r.columns }).then((res) => ({ req: r, res })),
      ({ req, res }) => applyView(this, req, res),
      (e) => this.events.emit("error", e instanceof Error ? e.message : String(e)),
    );

    bindInput(this);
    this.unsubTheme = onThemeChange(() => {
      this.theme = readChartTheme();
      this.schedule(true);
    });
    // For end-to-end checks and debugging in the browser: the chart behind an element.
    (dom as unknown as { __wavechart?: unknown }).__wavechart = this;
    dom.setAttribute("role", "application");
    dom.setAttribute("aria-roledescription", "seismogram");
    if (opts.label) dom.setAttribute("aria-label", opts.label);
    if (!dom.hasAttribute("tabindex")) dom.tabIndex = 0;
  }

  // ---- public API ----------------------------------------------------------------------------------------

  setTracks(tracks: SeismoTrack[]): void {
    const same = tracks.length === this.tracks.length && tracks.every((t, i) => t.id === this.tracks[i]!.id && t.sid === this.tracks[i]!.sid);
    this.tracks = tracks;
    while (this.els.length < tracks.length) this.els.push(makeTrack(this));
    this.els.forEach((e, i) => {
      const on = i < tracks.length;
      for (const el of [e.trace, e.bg, e.label, e.sub, e.spec]) (on ? el.show() : el.hide());
    });
    if (!same) {
      this.drawn = null;
      this.scaleLock = null;
      if (this.window) load(this, this.window.start, this.window.end);
    }
    this.schedule(true);
  }

  /** Loads [start, end) (with a margin) and shows it. */
  setWindow(start: number, end: number, view?: { t0: number; t1: number }): void {
    this.window = { start, end };
    this.t0 = view?.t0 ?? start;
    this.t1 = view?.t1 ?? end;
    this.loaded = null;
    this.drawn = null;
    this.scaleLock = null;
    load(this, start, end);
    this.emitView();
    this.schedule(true);
  }

  setView(t0: number, t1: number): void {
    const span = Math.min(MAX_VIEW_MS, Math.max(MIN_VIEW_MS, t1 - t0));
    const mid = (t0 + t1) / 2;
    this.t0 = t1 - t0 === span ? t0 : mid - span / 2;
    this.t1 = this.t0 + span;
    ensureLoaded(this);
    this.emitView();
    this.schedule(true);
  }

  getView(): { t0: number; t1: number } {
    return { t0: this.t0, t1: this.t1 };
  }

  setFilter(filter: string | null): void {
    if (filter === this.filter) return;
    this.filter = filter;
    this.scaleLock = null;
    this.els.forEach((e) => (e.specKey = ""));
    this.schedule(true);
  }

  setScaling(s: "shared" | "track"): void {
    this.scaling = s;
    this.scaleLock = null;
    this.schedule(true);
  }

  /** Multiplies the amplitude of every track (or of one) by f. */
  scaleAmplitude(f: number, trackId?: string): void {
    if (trackId) this.trackAmp.set(trackId, (this.trackAmp.get(trackId) ?? 1) * f);
    else this.amp *= f;
    this.schedule(true);
  }

  /** Back to the fitted amplitude (R): the gains are cleared and the scale is fitted to the current view. */
  resetAmplitude(): void {
    this.amp = 1;
    this.trackAmp.clear();
    this.scaleLock = null;
    this.schedule(true);
  }

  setMode(m: SeismoMode): void {
    this.mode = m;
    this.hit.attr({ cursor: m === "pan" ? "grab" : "crosshair" });
    this.events.emit("mode", m);
  }

  getMode(): SeismoMode {
    return this.mode;
  }

  setPickWindow(w: PickWindow | null): void {
    this.pick = w;
    this.schedule();
  }

  setPicks(p: PhasePick[]): void {
    this.picks = p;
    this.schedule();
  }

  /** Picks drawn dimmed beside the event's, for the analyst to take in. */
  setCandidates(c: CandidatePick[]): void {
    this.candidates = c;
    this.schedule();
  }

  /** The candidate nearest the cursor on the track under it, within 40 px; null for none. */
  candidateAtCursor(): CandidatePick | null {
    const h = this.hover;
    const track = h ? this.tracks[h.track] : undefined;
    if (!h || !track) return null;
    const px = (this.t1 - this.t0) / Math.max(1, this.zr.getWidth() ?? 1);
    return nearestCandidate(this.candidates, [track.pickSid ?? track.sid, track.sid], xToTime(this, h.x), 40 * px);
  }

  setEvents(spans: EventSpan[]): void {
    this.spansData = spans;
    this.schedule();
  }

  setSpectrogram(on: boolean): void {
    this.showSpec = on;
    this.schedule(true);
  }

  setTraceVisible(on: boolean): void {
    this.showTrace = on;
    this.schedule();
  }

  /** Fits the view to the loaded window ("F"), or shows its first minute ("E"). */
  fit(): void {
    if (this.window) this.setView(this.window.start, this.window.end);
  }

  firstMinute(): void {
    if (this.window) this.setView(this.window.start, this.window.start + 60_000);
  }

  zoom(factor: number, at?: number): void {
    const c = at ?? (this.t0 + this.t1) / 2;
    const f = (c - this.t0) / (this.t1 - this.t0);
    const span = Math.min(MAX_VIEW_MS, Math.max(MIN_VIEW_MS, (this.t1 - this.t0) * factor));
    this.t0 = c - f * span;
    this.t1 = this.t0 + span;
    ensureLoaded(this);
    this.emitView();
    this.schedule(true);
  }

  pan(fraction: number): void {
    const d = (this.t1 - this.t0) * fraction;
    this.t0 += d;
    this.t1 += d;
    ensureLoaded(this);
    this.emitView();
    this.schedule(true);
  }

  /** Places a phase pick at the cursor on the track under it (the P and S keys). */
  placePhase(phase: Phase, at?: { time: number; trackId: string }): PhasePick | null {
    let time = at?.time;
    let trackId = at?.trackId;
    if (time === undefined || trackId === undefined) {
      if (!this.hover || this.hover.track < 0) return null;
      time = xToTime(this, this.hover.x);
      trackId = this.tracks[this.hover.track]?.id;
    }
    const track = this.tracks.find((t) => t.id === trackId);
    if (!track) return null;
    // One pick per phase per track: placing it again moves it.
    const existing = this.picks.find((p) => p.trackId === track.id && p.phase === phase);
    const p: PhasePick = existing ? { ...existing, time } : { id: `pick-${++pickSeq}`, trackId: track.id, sid: track.pickSid ?? track.sid, phase, time };
    this.picks = existing ? this.picks.map((x) => (x.id === p.id ? p : x)) : [...this.picks, p];
    this.selectedPick = p.id;
    this.events.emit("picks", this.picks);
    this.schedule();
    return p;
  }

  /** Marks the selected P pick's first motion (U, D, X); the same mark again clears it. False when no P is selected. */
  setPolarity(polarity: Polarity): boolean {
    const sel = this.picks.find((p) => p.id === this.selectedPick);
    if (!sel || sel.phase !== "P") return false;
    const next = sel.polarity === polarity ? undefined : polarity;
    this.picks = this.picks.map((p) => (p.id === sel.id ? { ...p, polarity: next } : p));
    this.events.emit("picks", this.picks);
    this.schedule();
    return true;
  }

  removeSelectedPick(): void {
    if (!this.selectedPick) return;
    this.picks = this.picks.filter((p) => p.id !== this.selectedPick);
    this.selectedPick = null;
    this.events.emit("picks", this.picks);
    this.schedule();
  }

  resize(): void {
    this.zr.resize();
    this.schedule(true);
  }

  /** A PNG of the chart (for reports). */
  toDataURL(): string {
    const painter = this.zr.painter as unknown as { getRenderedCanvas?: (o: { backgroundColor: string; pixelRatio?: number }) => HTMLCanvasElement };
    return painter.getRenderedCanvas?.({ backgroundColor: this.theme.surface })?.toDataURL("image/png") ?? "";
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.gate.dispose();
    this.unsubTheme();
    this.unbind?.();
    this.events.clear();
    this.zr.dispose();
  }

  // ---- data ----------------------------------------------------------------------------------------------

  marked = new Set<string>();

  // ---- layout and drawing --------------------------------------------------------------------------------

  needData = false;

  schedule(data = false): void {
    if (data) this.needData = true;
    if (this.raf || this.disposed) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      frame(this);
    });
  }

  requested: { t0: number; t1: number; columns: number } = { t0: 0, t1: 1, columns: 1 };

  emitView(): void {
    this.events.emit("view", { t0: this.t0, t1: this.t1 });
  }

  // ---- input ---------------------------------------------------------------------------------------------

  unbind?: () => void;

}

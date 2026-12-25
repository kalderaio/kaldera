/**
 * The helicorder: 12 to 24 hours of one channel folded into rows aligned to the row interval in the
 * volcano's time zone, oldest at the top, scrolling in realtime. Rows come from envelope tiles (a few kilobytes
 * each, cached in the worker); the live feed extends the newest row; one amplitude scale keeps rows comparable.
 */
// zrender registers its canvas painter as a side effect of this module; a production build drops it unless it is
// imported explicitly, and zrender.init then fails ("is not a constructor").
import "zrender/lib/canvas/canvas.js";
import * as zrender from "zrender";
import { Group, Line, Rect, Text } from "zrender";
import { type WaveClient } from "../../client";
import { type RowsResponse } from "../../engine";
import { RequestGate } from "../../gate";
import { type HelicorderRow } from "../../time";
import { TimeAxis } from "../axis";
import { Emitter } from "../emitter";
import { Pool } from "../pool";
import { type EventSpan, type PickWindow } from "../seismogram";
import { onThemeChange, readChartTheme, type ChartTheme } from "../theme";
import { TraceShape } from "../trace";
import { bindInput } from "./input";
import { heliKey, refreshRows, tick } from "./loading";
import { DEFAULT_HELICORDER, type HelicorderEvents, type HelicorderOptions, type HelicorderStream, type RowState, type RowsReq } from "./options";
import { apply, frame } from "./render";
import { scrollRows, setEnd } from "./scroll";

export class Helicorder {
  readonly events = new Emitter<HelicorderEvents>();
  zr: zrender.ZRenderType;
  theme: ChartTheme;
  root = new Group();
  gridGroup = new Group();
  back = new Group();
  traceGroup = new Group();
  overlay = new Group();
  axis: TimeAxis;
  traces: TraceShape[] = [];
  rowLabels: Pool<Text>;
  rowLines: Pool<Line>;
  spanRects: Pool<Rect>;
  selRects: Pool<Rect>;
  hit: Rect;
  cross: Line;
  crossLabel: Text;
  nowMark: Line;
  gate: RequestGate<RowsReq, { req: RowsReq; res: RowsResponse }>;
  unsubTheme: () => void;
  raf = 0;
  timer: ReturnType<typeof setInterval> | undefined;
  disposed = false;

  stream: HelicorderStream | null = null;
  o: HelicorderOptions = { ...DEFAULT_HELICORDER };
  rows: HelicorderRow[] = [];
  rowState = new Map<string, RowState>();
  queue: HelicorderRow[] = [];
  active = 0;
  amp = 1;
  spans: EventSpan[] = [];
  hoverEvent: string | null = null;
  selection: PickWindow | null = null;
  hover: { x: number; y: number } | null = null;
  drawn: { res: RowsResponse; req: RowsReq } | null = null;
  needData = false;
  lastLive = 0;
  liveThrottle: ReturnType<typeof setTimeout> | undefined;

  constructor(
    readonly dom: HTMLElement,
    readonly opts: { client: WaveClient; timeZone: string; label?: string; devicePixelRatio?: number },
  ) {
    this.theme = readChartTheme();
    this.zr = zrender.init(dom, { renderer: "canvas", devicePixelRatio: opts.devicePixelRatio });
    this.zr.add(this.root);
    for (const g of [this.back, this.gridGroup, this.traceGroup, this.overlay]) this.root.add(g);
    this.axis = new TimeAxis(this.gridGroup);
    this.root.add(this.axis.group);
    this.rowLabels = new Pool(this.overlay, () => new Text({ silent: true, z: 5 }));
    this.rowLines = new Pool(this.gridGroup, () => new Line({ silent: true, z: 0 }));
    this.spanRects = new Pool(this.back, () => {
      const r = new Rect({ z: 2, cursor: "pointer" });
      const id = () => (r as unknown as { __event?: string }).__event;
      r.on("click", (e) => {
        e.cancelBubble = true;
        const ev = id();
        if (ev) this.events.emit("eventClick", { id: ev, x: e.offsetX, y: e.offsetY });
      });
      r.on("mouseover", () => {
        this.hoverEvent = id() ?? null;
        this.schedule();
      });
      r.on("mouseout", () => {
        this.hoverEvent = null;
        this.schedule();
      });
      return r;
    });
    this.selRects = new Pool(this.overlay, () => new Rect({ silent: true, z: 20 }));
    this.hit = new Rect({ z: 0, style: { fill: "rgba(0,0,0,0)" }, cursor: "crosshair" });
    this.back.add(this.hit);
    this.cross = new Line({ silent: true, z: 40 });
    this.crossLabel = new Text({ silent: true, z: 41 });
    this.nowMark = new Line({ silent: true, z: 15 });
    [this.cross, this.crossLabel, this.nowMark].forEach((e) => {
      this.overlay.add(e);
      e.hide();
    });
    this.gate = new RequestGate(
      (_id, r) => this.opts.client.rows(r.key, r.rows, r.columns).then((res) => ({ req: r, res })),
      (x) => apply(this, x.req, x.res),
      (e) => this.events.emit("error", e instanceof Error ? e.message : String(e)),
    );
    bindInput(this);
    this.unsubTheme = onThemeChange(() => {
      this.theme = readChartTheme();
      this.schedule(true);
    });
    this.timer = setInterval(() => tick(this), 1000);
    queueMicrotask(() => {
      if (!this.disposed) this.events.emit("view", { end: this.o.end });
    });
    // For end-to-end checks and debugging in the browser: the chart behind an element.
    (dom as unknown as { __wavechart?: unknown }).__wavechart = this;
    dom.setAttribute("role", "application");
    dom.setAttribute("aria-roledescription", "helicorder");
    if (opts.label) dom.setAttribute("aria-label", opts.label);
    if (!dom.hasAttribute("tabindex")) dom.tabIndex = 0;
  }

  // ---- public API ----------------------------------------------------------------------------------------

  setStream(s: HelicorderStream | null): void {
    if (s?.sid === this.stream?.sid) {
      this.stream = s;
      this.schedule();
      return;
    }
    this.stream = s;
    this.rowState.clear();
    this.drawn = null;
    refreshRows(this);
  }

  setOptions(o: Partial<HelicorderOptions>): void {
    const before = this.o;
    this.o = { ...this.o, ...o };
    if (before.end !== this.o.end) this.events.emit("view", { end: this.o.end });
    if (before.filter !== this.o.filter) this.rowState.clear();
    if (before.filter !== this.o.filter || before.intervalMs !== this.o.intervalMs) this.drawn = null;
    refreshRows(this);
  }

  getOptions(): HelicorderOptions {
    return this.o;
  }

  setEvents(spans: EventSpan[]): void {
    this.spans = spans;
    this.schedule();
  }

  setSelection(w: PickWindow | null): void {
    this.selection = w;
    this.schedule();
  }

  /** Moves the selection by whole windows (the ← and → keys). */
  stepSelection(n: number): void {
    const s = this.selection;
    if (!s) return;
    const d = (s.end - s.start) * n;
    this.selection = { start: s.start + d, end: s.end + d };
    this.events.emit("select", this.selection);
    this.schedule();
  }

  /** Moves the drum by n rows: negative is older (up), positive newer; past the newest row it follows the clock. */
  scrollRows(n: number): void {
    scrollRows(this, n);
  }

  goLive(): void {
    setEnd(this, null);
  }

  /** The newest instant shown, or null when following the clock. */
  getEnd(): number | null {
    return this.o.end;
  }

  scaleAmplitude(f: number): void {
    this.amp *= f;
    this.schedule(true);
  }

  resetAmplitude(): void {
    this.amp = 1;
    this.schedule(true);
  }

  /** A record from the live feed. Only the shown stream's records are used. */
  appendLive(r: { sid: string; startMs: number; rate: number; samples: ArrayLike<number> }): void {
    if (!this.stream || r.sid !== this.stream.sid || r.samples.length === 0) return;
    const key = heliKey(this);
    if (!key) return;
    void this.opts.client.appendLive(key, r.startMs, r.rate, r.samples, this.bucket, this.o.filter ?? undefined).then(() => {
      // Redraw at most twice a second for live data.
      const now = performance.now();
      if (now - this.lastLive > 500) {
        this.lastLive = now;
        this.schedule(true);
      } else if (!this.liveThrottle) {
        this.liveThrottle = setTimeout(() => {
          this.liveThrottle = undefined;
          this.lastLive = performance.now();
          this.schedule(true);
        }, 500);
      }
    });
  }

  resize(): void {
    this.zr.resize();
    refreshRows(this);
  }

  dispose(): void {
    this.disposed = true;
    clearInterval(this.timer);
    clearTimeout(this.liveThrottle);
    cancelAnimationFrame(this.raf);
    this.gate.dispose();
    this.unsubTheme();
    this.unbind?.();
    this.events.clear();
    this.zr.dispose();
  }

  // ---- rows and data -------------------------------------------------------------------------------------

  bucket = 1000;

  /** Rows (by state key) already looked up in the persistent cache. */
  cacheChecked = new Set<string>();

  /** Requests made so far; the first is small so the newest rows appear first. */
  requests = 0;

  marked = new Set<string>();

  // ---- drawing -------------------------------------------------------------------------------------------

  tracesDirty = false;

  schedule(data = false): void {
    if (data) {
      this.needData = true;
      this.tracesDirty = true;
    }
    if (this.raf || this.disposed) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      frame(this);
    });
  }

  // ---- input ---------------------------------------------------------------------------------------------

  unbind?: () => void;

}

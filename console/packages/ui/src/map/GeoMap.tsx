import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { clsx } from "clsx";
import { Maximize2, Minus, Plus } from "lucide-react";
import { format, formatNumber } from "@openkaldera/i18n";
import { uiMessages } from "../messages";
import { FlowLine, type LinkFlow } from "./FlowLine";
import { fitProjection, metresPerPixel, type LonLat } from "./projection";
import { freshnessLabel, type Freshness } from "../freshness";
import { buttonClass } from "../primitives";
import { bearingDeg, compass8, distanceM, edgePoint, inside, MAX_ZOOM, overlapsAny, placeLabels, type Rect, splitDistant, toScreen, zoomAt, type View, type XY } from "./layout";

/** station: a field station; office and post: staffed places; volcano: the summit. */
export type MapKind = "station" | "office" | "post" | "volcano";
/** Telemetry state of a station; "facility" for staffed places (offices, posts), which have no telemetry status. */
export type MapStatus = "online" | "offline" | "never_seen" | "planned" | "facility";

export type MapPoint = LonLat & {
  id: string;
  name: string;
  kind: MapKind;
  status: MapStatus;
  /** Data state. When set, it decides the mark's colour and shape instead of `status`. */
  freshness?: Freshness;
  /** Extra words for the point's name ("3 secs behind"). */
  detail?: string;
  /** Context drawn faintly behind the subject (the volcano, a nearby post, the hub). */
  faint?: boolean;
};

/** Colour and mark per data state, for points that carry `freshness` instead of a telemetry status. */
const FRESH_STYLE: Record<Freshness, { fill: string; stroke: string; dash?: string }> = {
  ok: { fill: "var(--c-ok)", stroke: "var(--c-ok)" },
  late: { fill: "var(--c-warn-soft)", stroke: "var(--c-warn)" },
  stopped: { fill: "var(--c-bad)", stroke: "var(--c-bad)" },
  unknown: { fill: "var(--c-surface)", stroke: "var(--c-fg-muted)", dash: "3 2" },
};

/**
 * Drawing on top of the map in screen space: `project` places a WGS 84 position on the current view (zoom and pan
 * included) and `unit` is viewBox units per CSS pixel, so marks keep a constant on-screen size.
 */
export type MapOverlay = (view: { project: (p: LonLat) => XY; unit: number }) => ReactNode;

export type MapLink = {
  id: string;
  fromId: string;
  toId: string;
  planned?: boolean;
  kind: string;
  /** Probe result: ok when the far end answers, stopped when not, unknown when no gateway can tell. Unset: not probed. */
  status?: Freshness;
  /** Whether data moves over the link, towards `toId`. When set, it decides how the link is drawn instead of `status`. */
  flow?: LinkFlow;
  /** Extra words for the link's tooltip ("Up · 12 ms · 0% loss"). */
  detail?: string;
};

/** Stroke per probe result; a link that is not probed keeps the neutral stroke. */
const LINK_STYLE: Record<Freshness, { stroke: string; width: number; dash?: [number, number] }> = {
  ok: { stroke: "var(--c-ok)", width: 3 },
  late: { stroke: "var(--c-warn)", width: 3 },
  stopped: { stroke: "var(--c-bad)", width: 3.5 },
  unknown: { stroke: "var(--c-fg-muted)", width: 2, dash: [8, 4] },
};

const W = 960;

const STATUS_CLASS: Record<MapStatus, { fill: string; stroke: string; key: "statusOnline" | "statusOffline" | "statusNeverSeen" | "statusPlanned" | "statusFacility" }> = {
  facility: { fill: "fill-accent-soft", stroke: "stroke-accent", key: "statusFacility" },
  online: { fill: "fill-ok", stroke: "stroke-ok", key: "statusOnline" },
  offline: { fill: "fill-bad", stroke: "stroke-bad", key: "statusOffline" },
  never_seen: { fill: "fill-surface", stroke: "stroke-fg-muted", key: "statusNeverSeen" },
  planned: { fill: "fill-surface", stroke: "stroke-info", key: "statusPlanned" },
};
const KIND_KEY: Record<MapKind, "kindStation" | "kindPost" | "kindOffice" | "kindVolcano"> = {
  station: "kindStation",
  post: "kindPost",
  office: "kindOffice",
  volcano: "kindVolcano",
};

/** Round to a "nice" step for graticule lines, so there are about four to six per axis. */
function niceStep(span: number): number {
  const raw = span / 5;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / pow;
  return (n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10) * pow;
}

/** The largest 1, 2 or 5 × 10ⁿ not above `m`, for a scale bar with a round length. */
function niceFloor(m: number): number {
  const pow = Math.pow(10, Math.floor(Math.log10(m)));
  const n = m / pow;
  return (n >= 5 ? 5 : n >= 2 ? 2 : 1) * pow;
}

const EDGE_INSET = 30;
const PAN_STEP = 80;
const ZOOM_STEP = 1.5;
const COMPASS_KEY = { N: "compassN", NE: "compassNE", E: "compassE", SE: "compassSE", S: "compassS", SW: "compassSW", W: "compassW", NW: "compassNW" } as const;
const COMPASS_SHORT_KEY = { N: "compassShortN", NE: "compassShortNE", E: "compassShortE", SE: "compassShortSE", S: "compassShortS", SW: "compassShortSW", W: "compassShortW", NW: "compassShortNW" } as const;
/** Label priority: the selected place, then the summit, staffed places, stations with a problem, the rest. */
const RANK: Record<MapKind, number> = { volcano: 0, post: 1, office: 2, station: 3 };

/**
 * Offline geographic plot of WGS 84 positions, without a basemap (an approved offline vector basemap would plug in
 * behind the graticule). The view fits the monitoring network; a far place, such as the city office, is drawn at
 * the edge in its direction with its distance. Labels that do not fit are hidden, but every point keeps its
 * accessible name. Zoom and pan are immediate; only links that carry data move.
 */
export function GeoMap({
  label,
  points,
  links,
  hiddenCount,
  selectedId,
  onSelect,
  overlay,
  underlay,
  extent,
  reach = 0,
  onPick,
  height,
  still = false,
}: {
  label: string;
  points: MapPoint[];
  links: MapLink[];
  hiddenCount: number;
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  /** Drawn above the points (vectors, symbols); decorative unless the caller gives its marks names. */
  overlay?: MapOverlay;
  /** Drawn under the points (areas, error ellipses). */
  underlay?: MapOverlay;
  /** More positions the view fits, such as overlay marks; the caller then names what they are. */
  extent?: LonLat[];
  /** How far overlay marks reach from their point, in CSS pixels: the fitted view leaves that much room at its edges. */
  reach?: number;
  /** Clicking the map gives the position under the pointer. Offer coordinate fields too: this has no keyboard equivalent. */
  onPick?: (at: LonLat) => void;
  /** Height in CSS pixels, to fill a box; the map keeps its own proportions when left out. */
  height?: number;
  /** Stops the data flow animation. */
  still?: boolean;
}) {
  const helpId = useId();
  const svgRef = useRef<SVGSVGElement>(null);
  const [zoom, setZoom] = useState<View>({ k: 1, tx: 0, ty: 0 });
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  // ViewBox units per CSS pixel: marks, labels and furniture keep a constant on-screen size at any width.
  const [px, setPx] = useState(W);
  useEffect(() => {
    const el = svgRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((e) => {
      const w = e[0]?.contentRect.width ?? 0;
      if (w > 100) setPx(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const u = Math.max(0.6, Math.min(3, W / px));
  // Narrow screens get a taller map, so the network is not squeezed into a strip.
  const H = height ? Math.max(240, Math.round((W * height) / px)) : px < 560 ? 860 : 560;

  const base = useMemo(() => {
    const extra = extent ?? [];
    if (points.length === 0 && extra.length === 0) return null;
    const { core, distant } = splitDistant(points);
    const fit = [...core, ...extra];
    const proj = fitProjection(fit, { width: W, height: H, padding: Math.min(H / 3, Math.max(64, (reach + 8) * u)) });
    const centre = { lon: fit.reduce((s, p) => s + p.lon, 0) / fit.length, lat: fit.reduce((s, p) => s + p.lat, 0) / fit.length };
    const distantIds = new Set(distant.map((p) => p.id));
    const pts = points.map((p) => {
      const far = distantIds.has(p.id);
      return {
        ...p,
        base: proj.project(p),
        far: far ? { metres: distanceM(centre, p), dir: compass8(bearingDeg(centre, p)) } : null,
      };
    });
    return { proj, pts, centreLat: centre.lat, fitKey: core.map((p) => p.id).sort().join(",") + `+${extra.length}` };
  }, [points, extent, H, reach, u]);

  // A different network (another site, another filter) starts from the fitted view again.
  const fitKey = base?.fitKey ?? "";
  const [lastFit, setLastFit] = useState(fitKey);
  if (lastFit !== fitKey) {
    setLastFit(fitKey);
    setZoom({ k: 1, tx: 0, ty: 0 });
  }

  const view = useMemo(() => {
    if (!base) return null;
    const { proj } = base;
    const scr = (p: XY) => toScreen(p, zoom, W, H);
    const unscr = (p: XY) => ({ x: (p.x - W / 2 - zoom.tx) / zoom.k + W / 2, y: (p.y - H / 2 - zoom.ty) / zoom.k + H / 2 });
    // Graticule over the visible area, with steps that refine as the map zooms in.
    const nw = proj.invert(unscr({ x: 0, y: 0 }));
    const se = proj.invert(unscr({ x: W, y: H }));
    const lonStep = niceStep(Math.max(1e-5, se.lon - nw.lon));
    const latStep = niceStep(Math.max(1e-5, nw.lat - se.lat));
    const lon0 = Math.floor(nw.lon / lonStep) * lonStep;
    const lat0 = Math.floor(se.lat / latStep) * latStep;
    const lonTicks: { lon: number; x: number }[] = [];
    for (let lon = lon0; lon <= se.lon + lonStep; lon += lonStep) lonTicks.push({ lon, x: scr(proj.project({ lon, lat: se.lat })).x });
    const latTicks: { lat: number; y: number }[] = [];
    for (let lat = lat0; lat <= nw.lat + latStep; lat += latStep) latTicks.push({ lat, y: scr(proj.project({ lon: nw.lon, lat })).y });

    const centre = { x: W / 2, y: H / 2 };
    const pts = new Map(
      base.pts.map((p) => {
        const s = scr(p.base);
        const edge = p.far && !inside(s, W, H, EDGE_INSET * u) ? edgePoint(centre, s, W, H, EDGE_INSET * u) : null;
        return [p.id, { ...p, x: edge?.x ?? s.x, y: edge?.y ?? s.y, edge: edge ? Math.atan2(s.y - centre.y, s.x - centre.x) : null }];
      }),
    );

    // Labels in screen space, at a constant size, in priority order.
    const order = [...pts.values()].sort(
      (a, b) =>
        Number(b.id === selectedId) - Number(a.id === selectedId) ||
        Number(Boolean(a.faint)) - Number(Boolean(b.faint)) ||
        RANK[a.kind] - RANK[b.kind] ||
        Number(b.freshness === "stopped" || b.status === "offline") - Number(a.freshness === "stopped" || a.status === "offline") ||
        a.name.localeCompare(b.name),
    );
    const labelText = (p: (typeof order)[number]) =>
      p.edge !== null && p.far ? `${p.name} · ${format(uiMessages, "mapDistant", { distance: formatMetres(p.far.metres), direction: format(uiMessages, COMPASS_SHORT_KEY[p.far.dir]) })}` : p.name;
    // Scale bar with a round length of at most 140 CSS px.
    const mpp = metresPerPixel(proj.scale, base.centreLat) / zoom.k;
    const metres = niceFloor(mpp * (px < 560 ? 90 : 140) * u);
    const barPx = metres / mpp;

    const visible = order.filter((p) => inside(p, W, H, 4));
    const labels = placeLabels(
      visible.map((p) => ({ id: p.id, x: p.x, y: p.y, text: labelText(p) })),
      W,
      H,
      {
        scale: u,
        obstacles: [
          { x: 0, y: 0, w: 150 * u, h: 56 * u }, // zoom buttons
          { x: W - 60 * u, y: 0, w: 60 * u, h: 66 * u }, // north arrow
          { x: W - 28 * u - barPx, y: H - 56 * u, w: barPx + 28 * u, h: 56 * u }, // scale bar
        ],
      },
    );

    // Tick labels are furniture: a tick label under a place label or a mark is dropped, since the place matters more.
    const taken: Rect[] = [
      ...[...labels.values()].flatMap((l) => (l ? [l.box] : [])),
      ...visible.map((p) => ({ x: p.x - 12 * u, y: p.y - 12 * u, w: 24 * u, h: 24 * u })),
    ];
    const tickW = (text: string) => text.length * 6.6 * u;
    const lonDp = lonDigits(lonTicks);
    const latDp = latDigits(latTicks);
    const lonLabels = lonTicks
      .filter((t, i) => t.x > 70 * u && t.x < W - 70 * u - barPx && i % Math.max(1, Math.ceil(lonTicks.length / 5)) === 0)
      .map((t) => ({ key: `lon-${t.lon.toFixed(6)}`, x: t.x, y: H - 8 * u, text: formatCoord(t.lon, "W", "E", lonDp), anchor: "middle" as const }))
      .filter((l) => !overlapsAny({ x: l.x - tickW(l.text) / 2, y: l.y - 12 * u, w: tickW(l.text), h: 14 * u }, taken));
    const latLabels = latTicks
      .filter((t) => t.y > 64 * u && t.y < H - 30 * u)
      .map((t) => ({ key: `lat-${t.lat.toFixed(6)}`, x: 8 * u, y: t.y - 4 * u, text: formatCoord(t.lat, "S", "N", latDp), anchor: "start" as const }))
      .filter((l) => !overlapsAny({ x: l.x, y: l.y - 12 * u, w: tickW(l.text), h: 14 * u }, taken));
    const project = (p: LonLat) => scr(proj.project(p));
    return { pts, labels, labelText, lonTicks, latTicks, tickLabels: [...lonLabels, ...latLabels], scale: { metres, px: barPx }, project };
  }, [base, zoom, selectedId, u, H, px]);

  const count = (k: MapKind) => points.filter((p) => p.kind === k).length;
  const summary = points.length === 0 && extent?.length ? "" : format(uiMessages, "mapSummary", { total: points.length, stations: count("station"), posts: count("post"), offices: count("office"), volcanoes: count("volcano") });

  const zoomBy = useCallback((factor: number, at: XY = { x: W / 2, y: H / 2 }) => setZoom((v) => zoomAt(v, factor, at, W, H)), [H]);
  const panBy = (dx: number, dy: number) => setZoom((v) => (v.k === 1 ? v : { ...v, tx: v.tx + dx, ty: v.ty + dy }));
  const reset = () => setZoom({ k: 1, tx: 0, ty: 0 });

  const toViewBox = (clientX: number, clientY: number): XY => {
    const r = svgRef.current?.getBoundingClientRect();
    if (!r || r.width === 0) return { x: W / 2, y: H / 2 };
    return { x: ((clientX - r.left) * W) / r.width, y: ((clientY - r.top) * H) / r.height };
  };

  // Ctrl or ⌘ with the wheel (and a trackpad pinch, which arrives as one) zooms; a plain wheel scrolls the page.
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const r = svg.getBoundingClientRect();
      const at = { x: ((e.clientX - r.left) * W) / r.width, y: ((e.clientY - r.top) * H) / r.height };
      zoomBy(Math.exp(-e.deltaY / 200), at);
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  }, [zoomBy]);

  const onMapKey = (e: KeyboardEvent<SVGSVGElement>) => {
    const k = e.key;
    if (k === "+" || k === "=") zoomBy(ZOOM_STEP);
    else if (k === "-" || k === "_") zoomBy(1 / ZOOM_STEP);
    else if (k === "0") reset();
    else if (zoom.k > 1 && k === "ArrowLeft") panBy(PAN_STEP, 0);
    else if (zoom.k > 1 && k === "ArrowRight") panBy(-PAN_STEP, 0);
    else if (zoom.k > 1 && k === "ArrowUp") panBy(0, PAN_STEP);
    else if (zoom.k > 1 && k === "ArrowDown") panBy(0, -PAN_STEP);
    else return;
    e.preventDefault();
  };

  const onPointerDown = (e: PointerEvent<SVGSVGElement>) => {
    if (zoom.k === 1 || e.button !== 0) return;
    drag.current = { id: e.pointerId, ...toViewBox(e.clientX, e.clientY), moved: false };
  };
  const onPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const p = toViewBox(e.clientX, e.clientY);
    if (!d.moved && Math.hypot(p.x - d.x, p.y - d.y) < 4) return;
    if (!d.moved) svgRef.current?.setPointerCapture?.(e.pointerId);
    d.moved = true;
    const dx = p.x - d.x;
    const dy = p.y - d.y;
    setZoom((v) => ({ ...v, tx: v.tx + dx, ty: v.ty + dy }));
    d.x = p.x;
    d.y = p.y;
  };
  const onPointerUp = (e: PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    // A drag is not a click on the point it ended over.
    if (d.moved) {
      const stop = (ev: globalThis.MouseEvent) => {
        ev.stopPropagation();
        ev.preventDefault();
      };
      window.addEventListener("click", stop, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", stop, { capture: true }), 0);
    }
  };

  const pick = (e: MouseEvent<SVGSVGElement>) => {
    if (!onPick || !base) return;
    const p = toViewBox(e.clientX, e.clientY);
    onPick(base.proj.invert({ x: (p.x - W / 2 - zoom.tx) / zoom.k + W / 2, y: (p.y - H / 2 - zoom.ty) / zoom.k + H / 2 }));
  };

  const keyDown = (id: string) => (e: KeyboardEvent<SVGGElement>) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      e.stopPropagation();
      onSelect?.(id);
    }
  };
  // Tabbing to a place outside the zoomed view brings it into view.
  const reveal = (x: number, y: number) => {
    if (inside({ x, y }, W, H, EDGE_INSET * u)) return;
    setZoom((v) => ({ ...v, tx: v.tx + W / 2 - x, ty: v.ty + H / 2 - y }));
  };

  const linkTitle = (l: MapLink) => [format(uiMessages, "mapLink", { kind: l.kind, planned: String(Boolean(l.planned)) }), l.detail ?? null].filter(Boolean).join(" · ");
  const controlBtn = clsx(buttonClass("ghost", "sm", true), "text-fg hover:bg-surface-2");

  return (
    <figure className="relative">
      <svg
        ref={svgRef}
        role="group"
        aria-label={[`${label}.`, summary, hiddenCount > 0 ? format(uiMessages, "mapHidden", { count: hiddenCount }) : ""].filter(Boolean).join(" ")}
        aria-describedby={helpId}
        tabIndex={0}
        viewBox={`0 0 ${W} ${H}`}
        onKeyDown={onMapKey}
        onClick={onPick ? pick : undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => (drag.current = null)}
        className={clsx("block h-auto w-full select-none rounded-md bg-surface-2", onPick ? "cursor-crosshair" : zoom.k > 1 && "cursor-grab active:cursor-grabbing", zoom.k > 1 && "touch-none")}
      >
        {view && (
          <g aria-hidden>
            {view.lonTicks.map((t) => (
              <line key={`gx${t.lon.toFixed(6)}`} x1={t.x} y1={0} x2={t.x} y2={H} className="stroke-line" strokeWidth={1} />
            ))}
            {view.latTicks.map((t) => (
              <line key={`gy${t.lat.toFixed(6)}`} x1={0} y1={t.y} x2={W} y2={t.y} className="stroke-line" strokeWidth={1} />
            ))}
            {view.tickLabels.map((l) => (
              <text key={l.key} x={l.x} y={l.y} textAnchor={l.anchor} className="fill-fg-subtle tabular-nums" style={{ fontSize: 12 * u }}>
                {l.text}
              </text>
            ))}
          </g>
        )}

        {view && underlay && <g>{underlay({ project: view.project, unit: u })}</g>}

        {view &&
          links.map((l) => {
            const a = view.pts.get(l.fromId);
            const b = view.pts.get(l.toId);
            if (!a || !b) return null;
            if (l.flow && !l.planned)
              return (
                <g key={l.id}>
                  <FlowLine d={`M${a.x},${a.y} L${b.x},${b.y}`} mid={{ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }} flow={l.flow} unit={u} still={still} />
                  <title>{linkTitle(l)}</title>
                </g>
              );
            const probed = !l.planned && l.status ? LINK_STYLE[l.status] : null;
            const offEdge = a.edge !== null || b.edge !== null;
            const dash = l.planned
              ? `${6 * u} ${5 * u}`
              : probed
                ? probed.dash && `${probed.dash[0] * u} ${probed.dash[1] * u}` // a probed link stays solid off the edge: its colour is the news
                : offEdge
                  ? `${2 * u} ${4 * u}`
                  : undefined;
            return (
              <line
                key={l.id}
                data-link-status={probed ? l.status : undefined}
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
                className={probed ? undefined : l.planned ? "stroke-info" : "stroke-fg-muted"}
                style={probed ? { stroke: probed.stroke } : undefined}
                strokeWidth={(probed?.width ?? 2) * u}
                strokeDasharray={dash}
                strokeLinecap="round"
              >
                <title>{linkTitle(l)}</title>
              </line>
            );
          })}

        {view &&
          [...view.pts.values()].map((p) => {
            const selected = selectedId === p.id;
            const cls = { ...STATUS_CLASS[p.status], text: p.freshness ? freshnessLabel(p.freshness) : format(uiMessages, STATUS_CLASS[p.status].key) };
            const fs = p.freshness ? FRESH_STYLE[p.freshness] : null;
            const paint = fs ? { className: "", style: { fill: fs.fill, stroke: fs.stroke }, strokeDasharray: fs.dash } : { className: `${cls.fill} ${cls.stroke}` };
            const shape =
              p.kind === "office" ? (
                <rect x={-9} y={-9} width={18} height={18} rx={3} {...paint} strokeWidth={2.5} />
              ) : p.kind === "post" ? (
                <polygon points="0,-11 11,0 0,11 -11,0" {...paint} strokeWidth={2.5} strokeLinejoin="round" />
              ) : p.kind === "volcano" ? (
                <polygon points="0,-12 11,8 -11,8" {...paint} strokeWidth={2.5} strokeLinejoin="round" />
              ) : (
                <circle r={8} {...paint} strokeWidth={2.5} />
              );
            const status = p.detail ? `${cls.text}, ${p.detail}` : cls.text;
            const kind = format(uiMessages, KIND_KEY[p.kind]);
            const name =
              p.edge !== null && p.far
                ? format(uiMessages, "mapPointDistant", { name: p.name, kind, status, distance: formatMetres(p.far.metres), direction: format(uiMessages, COMPASS_KEY[p.far.dir]) })
                : format(uiMessages, "mapPoint", { name: p.name, kind, status });
            return (
              <g
                key={p.id}
                data-point
                transform={`translate(${p.x} ${p.y}) scale(${u})`}
                opacity={p.faint ? 0.5 : undefined}
                role={onSelect ? "button" : "img"}
                tabIndex={onSelect ? 0 : undefined}
                aria-label={name}
                aria-pressed={onSelect ? selected : undefined}
                onClick={onSelect ? () => onSelect(p.id) : undefined}
                onKeyDown={onSelect ? keyDown(p.id) : undefined}
                onFocus={onSelect && p.edge === null ? () => reveal(p.x, p.y) : undefined}
                className={onSelect ? "cursor-pointer focus:outline-none [&:focus-visible>.focus-ring]:opacity-100" : undefined}
              >
                {p.edge !== null && (
                  // An arrow pointing off the map, towards the place.
                  <path d="M14,-6 L24,0 L14,6 Z" transform={`rotate(${(p.edge * 180) / Math.PI})`} className="fill-fg-muted" />
                )}
                {selected && <circle r={18} className="fill-none stroke-accent" strokeWidth={3} />}
                <circle r={22} className="focus-ring fill-none stroke-accent opacity-0" strokeWidth={2} />
                {shape}
                {p.freshness === "stopped" && <path d="M-4,-4 L4,4 M4,-4 L-4,4" stroke="var(--c-surface)" strokeWidth={2.2} strokeLinecap="round" />}
                {p.freshness === "late" && <path d="M-5,5 L5,-5" stroke="var(--c-warn)" strokeWidth={2.2} strokeLinecap="round" />}
                <title>{name}</title>
              </g>
            );
          })}

        {view && overlay && <g>{overlay({ project: view.project, unit: u })}</g>}

        {view && (
          <g aria-hidden className="pointer-events-none">
            {[...view.labels].map(([id, at]) => {
              const p = view.pts.get(id);
              if (!p || !at) return null;
              return (
                <g key={id} opacity={p.faint ? 0.6 : undefined}>
                  {at.leader && <line x1={p.x} y1={p.y} x2={at.x} y2={at.y - 4 * u} className="stroke-fg-subtle" strokeWidth={u} />}
                  <text x={at.x} y={at.y} textAnchor={at.anchor} className="fill-fg font-medium" style={{ fontSize: 13 * u }} paintOrder="stroke" stroke="var(--c-surface-2)" strokeWidth={4 * u} strokeLinejoin="round">
                    {view.labelText(p)}
                  </text>
                </g>
              );
            })}
          </g>
        )}

        {view && (
          <g transform={`translate(${W - 16 * u - view.scale.px} ${H - 20 * u})`} aria-hidden>
            <line x1={0} y1={0} x2={view.scale.px} y2={0} className="stroke-fg" strokeWidth={2 * u} />
            <line x1={0} y1={-5 * u} x2={0} y2={5 * u} className="stroke-fg" strokeWidth={2 * u} />
            <line x1={view.scale.px} y1={-5 * u} x2={view.scale.px} y2={5 * u} className="stroke-fg" strokeWidth={2 * u} />
            <text x={0} y={-8 * u} className="fill-fg tabular-nums" style={{ fontSize: 12 * u }} paintOrder="stroke" stroke="var(--c-surface-2)" strokeWidth={4 * u}>
              {formatMetres(view.scale.metres)}
            </text>
          </g>
        )}
        <g transform={`translate(${W - 28 * u} ${30 * u}) scale(${u})`} aria-hidden>
          <path d="M0,-16 L7,6 L0,2 L-7,6 Z" className="fill-fg" />
          <text x={0} y={22} textAnchor="middle" className="fill-fg font-semibold" style={{ fontSize: 12 }}>N</text>
        </g>
      </svg>
      {view && (
        <div role="group" aria-label={format(uiMessages, "mapControls")} className="absolute left-2 top-2 flex overflow-hidden rounded-lg border border-line bg-surface shadow-card">
          <button type="button" className={controlBtn} aria-label={format(uiMessages, "mapZoomIn")} title={format(uiMessages, "mapZoomIn")} disabled={zoom.k >= MAX_ZOOM} onClick={() => zoomBy(ZOOM_STEP)}>
            <Plus className="size-4" aria-hidden />
          </button>
          <button type="button" className={controlBtn} aria-label={format(uiMessages, "mapZoomOut")} title={format(uiMessages, "mapZoomOut")} disabled={zoom.k <= 1} onClick={() => zoomBy(1 / ZOOM_STEP)}>
            <Minus className="size-4" aria-hidden />
          </button>
          <button type="button" className={controlBtn} aria-label={format(uiMessages, "mapZoomReset")} title={format(uiMessages, "mapZoomReset")} disabled={zoom.k === 1} onClick={reset}>
            <Maximize2 className="size-4" aria-hidden />
          </button>
        </div>
      )}
      {view && zoom.k > 1 && (
        <p className="pointer-events-none absolute left-2 top-14 rounded-md bg-surface/90 px-2 py-0.5 text-xs tabular-nums text-fg-muted" aria-live="polite">
          {format(uiMessages, "mapZoomLevel", { k: Math.round(zoom.k * 10) / 10 })}
        </p>
      )}
      <p id={helpId} className="sr-only">
        {format(uiMessages, "mapHelp")}
      </p>
      {summary && <figcaption className="sr-only">{summary}</figcaption>}
    </figure>
  );
}

function lonDigits(t: { lon: number }[]): number {
  const step = t.length > 1 ? Math.abs(t[1]!.lon - t[0]!.lon) : 0.01;
  return Math.max(2, Math.min(5, Math.ceil(-Math.log10(step) + 0.01)));
}
function latDigits(t: { lat: number }[]): number {
  const step = t.length > 1 ? Math.abs(t[1]!.lat - t[0]!.lat) : 0.01;
  return Math.max(2, Math.min(5, Math.ceil(-Math.log10(step) + 0.01)));
}

function formatCoord(v: number, neg: string, pos: string, digits = 2): string {
  return `${Math.abs(v).toFixed(digits)}°${v < 0 ? neg : pos}`;
}

function formatMetres(m: number): string {
  if (m >= 1000) return formatNumber(m / 1000, { style: "unit", unit: "kilometer", unitDisplay: "short", maximumFractionDigits: m >= 10000 ? 0 : 1 });
  return formatNumber(Math.round(m), { style: "unit", unit: "meter", unitDisplay: "short" });
}

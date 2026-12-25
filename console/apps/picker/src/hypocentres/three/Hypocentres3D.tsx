/**
 * The hypocentres in space: under the ground from the twin's elevation model, through time, with a slicing plane and
 * the chosen event's uncertainty. Loaded on demand, since it brings three.js. The table under the page lists the same
 * events for readers who do not use the drawing.
 */
import { Pause, Play, RotateCcw, X, ZoomIn, ZoomOut } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Link } from "react-router";
import { formatNumber, useT } from "@openkaldera/app-sdk";
import { Button, Checkbox, IconButton, SegmentedControl, Select, useThemeTick } from "@openkaldera/ui";
import { useEvent, type StationPosition } from "../../api";
import { pickerMessages } from "../../messages";
import { formatMagnitude, localTime } from "../../shared/util";
import { markerRadius, toKm } from "../geometry";
import type { Placed } from "../marks";
import { useTerrain } from "./api";
import { ellipsoidOf, gridOf, inSlice, ramp, SCALE, timeWindow, type Rgb, type Slice, type Uncertain } from "./maths";
import { gridStep, Stage, type Preset, type StageMark, type StageTheme } from "./Stage";

export const COLOURS = ["type", "depth", "time"] as const;
export type ColourBy = (typeof COLOURS)[number];
const PRESETS: Preset[] = ["perspective", "top", "south", "east"];
/** A whole pass through the range while playing. */
const PASS_MS = 20_000;
const DAY = 86_400_000;
const TRAILS = [1, 1 / 5, 1 / 20] as const;

function themeNow(): StageTheme {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return { surface: v("--c-surface", "#ffffff"), fg: v("--c-fg", "#16191f"), muted: v("--c-fg-muted", "#555e6b"), line: v("--c-line", "#dde1e7"), accent: v("--c-accent", "#0b5cad") };
}

/** A CSS colour (#rrggbb) in 0 to 1; grey when it is written another way. */
const rgbOf = (color: string): Rgb => (/^#[0-9a-f]{6}$/i.test(color) ? ramp([color, color], 0) : [0.5, 0.5, 0.5]);

const slowMotion = () => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export type Hypocentres3DProps = {
  volcano: string;
  placed: Placed[];
  links: [Placed, Placed][];
  compare: boolean;
  stations: (StationPosition & { x: number; y: number })[];
  summit: { latitude: number; longitude: number; elevation_m: number };
  half: number;
  depth: [number, number];
  start: number;
  end: number;
  tz: string;
  hover: string | null;
  setHover: (id: string | null) => void;
  selected: string | null;
  setSelected: (id: string | null) => void;
  colour: ColourBy;
  setColour: (c: ColourBy) => void;
  /** Leaves for the map and sections. */
  onLeave: () => void;
  height: number;
  label: string;
};

export default function Hypocentres3D(p: Hypocentres3DProps) {
  const t = useT(pickerMessages);
  const id = useId();
  const canvas = useRef<HTMLCanvasElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState<Stage | null>(null);
  const [broken, setBroken] = useState<"none" | "lost" | null>(null);
  const [attempt, setAttempt] = useState(0);
  const themeTick = useThemeTick();
  const [exaggeration, setExaggeration] = useState(1);
  const [opacity, setOpacity] = useState(0.55);
  const [relief, setRelief] = useState(true);
  const [lines, setLines] = useState(true);
  const [allEllipsoids, setAllEllipsoids] = useState(false);
  const [slicing, setSlicing] = useState(false);
  const [azimuth, setAzimuth] = useState(90);
  const [offset, setOffset] = useState(0);
  const [thickness, setThickness] = useState(1);
  const [at, setAt] = useState(1);
  const [trail, setTrail] = useState<number>(1);
  const [playing, setPlaying] = useState(false);
  const [tip, setTip] = useState<{ key: string; x: number; y: number } | null>(null);

  const half = Math.ceil(p.half);
  const terrain = useTerrain(p.volcano, half);
  const { latitude, longitude } = p.summit;
  const grid = useMemo(() => {
    const d = terrain.data;
    return d?.terrain ? gridOf(d.terrain, toKm({ latitude: d.origin.lat, longitude: d.origin.lon }, { latitude, longitude })) : null;
  }, [terrain.data, latitude, longitude]);
  const summitUp = p.summit.elevation_m / 1000;
  const byKey = useMemo(() => new Map(p.placed.map((m) => [m.key, m])), [p.placed]);

  // ---- the drawing -----------------------------------------------------------------------------------------------

  const { setHover, setSelected } = p;
  const latest = useRef({ byKey, setHover, setSelected });
  latest.current = { byKey, setHover, setSelected };
  // The words themselves, not `t`, which is new at every render: the drawing is rebuilt only when the language changes.
  const [north, summitLevel, kmUnit] = [t("north"), t("summitLevel3d"), t("km", { n: "" }).trim()];
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    let s: Stage;
    try {
      s = new Stage(el, themeNow(), { north, summitLevel, km: kmUnit }, {
        hover: (key, x, y) => {
          setTip(key ? { key, x, y } : null);
          latest.current.setHover(key ? (latest.current.byKey.get(key)?.id ?? null) : null);
        },
        select: (key) => latest.current.setSelected(key ? (latest.current.byKey.get(key)?.id ?? null) : null),
        lost: () => {
          setPlaying(false);
          setBroken("lost");
        },
      });
    } catch {
      setBroken("none");
      return;
    }
    setStage(s);
    return () => {
      s.dispose();
      setStage(null);
    };
  }, [attempt, north, summitLevel, kmUnit]);

  useLayoutEffect(() => {
    const el = frame.current;
    if (!stage || !el) return;
    const fit = () => stage.resize(el.clientWidth, el.clientHeight);
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [stage]);

  const [dTop, dBottom] = p.depth;
  // Set before the first size, so the first view fits the box.
  useLayoutEffect(() => {
    if (!stage) return;
    stage.setBox({ half, top: Math.max(-dTop, summitUp), bottom: -dBottom });
    stage.view("perspective");
  }, [stage, half, dTop, dBottom, summitUp]);
  const drawnTheme = useRef(themeTick);
  useEffect(() => {
    if (!stage || drawnTheme.current === themeTick) return;
    drawnTheme.current = themeTick;
    stage.setTheme(themeNow());
  }, [stage, themeTick]);
  useEffect(() => stage?.setGround(grid, summitUp), [stage, grid, summitUp]);
  useEffect(() => stage?.setLook({ opacity, relief, contours: lines }), [stage, opacity, relief, lines]);
  useEffect(() => stage?.setStations(p.stations.map((s) => ({ code: s.code, x: s.x, y: s.y, up: s.elevation_m / 1000 }))), [stage, p.stations]);
  useEffect(() => stage?.setExaggeration(exaggeration), [stage, exaggeration]);
  useEffect(() => stage?.setEllipsoids(allEllipsoids), [stage, allEllipsoids]);

  const depths = useMemo(() => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const m of p.placed) {
      lo = Math.min(lo, m.depth_km);
      hi = Math.max(hi, m.depth_km);
    }
    return hi >= lo ? ([lo, hi] as const) : ([0, 1] as const);
  }, [p.placed]);
  const { start, end, colour, compare } = p;
  const share = useCallback((time: number) => Math.max(0, Math.min(1, (time - start) / Math.max(1, end - start))), [start, end]);
  useEffect(() => {
    if (!stage) return;
    const mark = (m: Placed): StageMark => ({
      key: m.key,
      id: m.id,
      x: m.x,
      y: m.y,
      up: -m.depth_km,
      at: share(m.t),
      radius: markerRadius(m.magnitude),
      ring: compare && m.kind !== "relocated",
      color: colour === "type" ? rgbOf(m.color) : ramp(SCALE, colour === "time" ? share(m.t) : (m.depth_km - depths[0]) / Math.max(0.01, depths[1] - depths[0])),
    });
    stage.setMarks(p.placed.map(mark), p.links.map(([a, b]) => [mark(a), mark(b)]), new Map<string, Uncertain>(p.placed.map((m) => [m.key, m])));
  }, [stage, p.placed, p.links, compare, colour, depths, share]);

  const slice = useMemo<Slice | null>(() => (slicing ? { azimuth, offset, thickness } : null), [slicing, azimuth, offset, thickness]);
  const shown = useMemo(() => timeWindow(at, trail), [at, trail]);
  // While the time moves, older events pale; over the whole range every event keeps its type's colour.
  const fade = colour === "type" && (at < 1 || trail < 1);
  useEffect(() => stage?.setFilter(shown, slice, fade), [stage, shown, slice, fade]);

  // A relocated origin comes after its absolute one, and is the one chosen.
  const lastKey = useMemo(() => new Map(p.placed.map((m) => [m.id, m.key])), [p.placed]);
  const keyOf = (eventId: string | null) => (eventId === null ? null : (lastKey.get(eventId) ?? null));
  const selectedKey = keyOf(p.selected);
  const hoverKey = tip && byKey.get(tip.key)?.id === p.hover ? tip.key : keyOf(p.hover);
  useEffect(() => stage?.setFocus(hoverKey, selectedKey), [stage, hoverKey, selectedKey, p.placed]);
  const chosen = selectedKey ? byKey.get(selectedKey)! : null;

  // The event itself has the whole ellipse; the list has only its longer axis.
  const detail = useEvent(chosen ? chosen.id : null).data;
  const origin = detail?.origins?.find((o) => o.method === chosen?.method) ?? (detail?.origin?.method === chosen?.method ? detail?.origin : null);
  useEffect(() => {
    if (stage && selectedKey && origin) stage.setUncertain(selectedKey, origin);
  }, [stage, selectedKey, origin, p.placed]);

  // ---- time ------------------------------------------------------------------------------------------------------

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const calm = slowMotion();
    const step = (now: number) => {
      // With reduced motion the time moves once a second, in steps, instead of flowing.
      if (!calm || now - last >= 1000) {
        const d = (now - last) / PASS_MS;
        last = now;
        setAt((a) => Math.min(1, a + d));
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing]);
  useEffect(() => {
    if (playing && at >= 1) setPlaying(false);
  }, [playing, at]);
  const play = () => {
    if (!playing && at >= 1) setAt(0);
    setPlaying(!playing);
  };

  const inView = useMemo(() => p.placed.filter((m) => (!slice || inSlice(m.x, m.y, slice)) && share(m.t) >= shown[0] - 1e-6 && share(m.t) <= shown[1] + 1e-6).length, [p.placed, slice, shown, share]);
  const until = localTime(start + at * (end - start), p.tz).slice(0, 16);
  const span = (f: number) => {
    const days = (f * (end - start)) / DAY;
    return days >= 1 ? t("days3d", { n: formatNumber(days, { maximumFractionDigits: 1 }) }) : t("hours3d", { n: formatNumber(days * 24, { maximumFractionDigits: 1 }) });
  };

  // ---- keys ------------------------------------------------------------------------------------------------------

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || !stage) return;
    const act: Record<string, () => void> = {
      ArrowLeft: () => stage.orbit(-6, 0),
      ArrowRight: () => stage.orbit(6, 0),
      ArrowUp: () => stage.orbit(0, 6),
      ArrowDown: () => stage.orbit(0, -6),
      "+": () => stage.zoom(0.85),
      "=": () => stage.zoom(0.85),
      "-": () => stage.zoom(1 / 0.85),
      "0": () => stage.view("perspective"),
      Home: () => stage.view("perspective"),
      Escape: () => setSelected(null),
    };
    const fn = act[e.key];
    if (!fn) return;
    e.preventDefault();
    e.stopPropagation();
    fn();
  };

  if (broken) {
    return (
      <div role="alert" className="flex flex-col items-start gap-3 rounded-lg border border-line bg-surface-2 p-4 text-sm text-fg" style={{ maxWidth: "44rem" }}>
        <p className="font-semibold">{t(broken === "none" ? "noWebgl" : "lostWebgl")}</p>
        <p className="text-fg-muted">{t(broken === "none" ? "noWebglBody" : "lostWebglBody")}</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="primary" onClick={p.onLeave}>{t("toMap3d")}</Button>
          <Button
            size="sm"
            onClick={() => {
              setBroken(null);
              setAttempt((n) => n + 1);
            }}
          >
            {t("tryAgain3d")}
          </Button>
        </div>
      </div>
    );
  }

  const km = (v: number, digits = 1) => t("km", { n: formatNumber(v, { maximumFractionDigits: digits }) });
  const reach = Math.round(half * 1.4 * 10) / 10;
  const hovered = tip && byKey.get(tip.key);
  const flat = terrain.isSuccess && !grid;
  const noModel = terrain.isError || flat;
  return (
    <div className="flex min-w-0 flex-col gap-[var(--d-gap)] lg:h-full lg:flex-row" style={{ "--h3d": `${p.height}px` } as React.CSSProperties}>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 lg:min-h-0">
        <div
          ref={frame}
          role="group"
          tabIndex={0}
          aria-label={t("view3dLabel")}
          aria-describedby={`${id}-help ${id}-sum`}
          onKeyDown={onKeyDown}
          className="relative h-[26rem] min-w-0 overflow-hidden rounded-md focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent lg:h-auto lg:min-h-0 lg:flex-1"
        >
          <canvas key={attempt} ref={canvas} role="img" aria-label={p.label} className="block size-full touch-none" />
          <div className="pointer-events-none absolute start-2 top-2 flex max-w-[70%] flex-col items-start gap-1.5">
            {chosen && <EventCard event={chosen} origin={origin ?? chosen} tz={p.tz} onClose={() => setSelected(null)} />}
            {noModel && <p className="rounded-md border border-line bg-surface/90 px-2 py-1 text-xs text-fg-muted">{t(flat ? "noTerrain" : "terrainFailed")}</p>}
          </div>
          <div data-figure-skip className="absolute end-2 top-2 flex flex-col rounded-md border border-line bg-surface/90">
            <IconButton size="xs" icon={ZoomIn} label={t("zoomIn")} shortcut="+" onClick={() => stage?.zoom(0.8)} />
            <IconButton size="xs" icon={ZoomOut} label={t("zoomOut")} shortcut="−" onClick={() => stage?.zoom(1.25)} />
            <IconButton size="xs" icon={RotateCcw} label={t("resetView3d")} shortcut="0" onClick={() => stage?.view("perspective")} />
          </div>
          {hovered && tip && (
            <div className="pointer-events-none absolute z-10 whitespace-nowrap rounded-md border border-line bg-surface px-2 py-1 text-xs text-fg shadow-card" style={{ left: tip.x, top: tip.y, transform: `translate(${tip.x > (frame.current?.clientWidth ?? 0) / 2 ? "calc(-100% - 12px)" : "12px"}, 12px)` }}>
              <span className="font-mono tabular-nums">{localTime(hovered.t, p.tz)}</span> · {hovered.type}
              <br />
              {t("depth3d", { depth: km(hovered.depth_km, 2) })}
              {hovered.magnitude !== null && ` · M ${formatMagnitude(hovered.magnitude)}`}
            </div>
          )}
          <div className="pointer-events-none absolute bottom-1 start-2 flex flex-wrap items-center gap-x-3 text-xs text-fg-muted">
            <span>{t("gridSquare", { n: km(gridStep(half)) })}</span>
            <span>{exaggeration === 1 ? t("trueScale") : t("stretched", { n: formatNumber(exaggeration) })}</span>
            {p.colour !== "type" && (
              <span className="inline-flex items-center gap-1.5">
                {p.colour === "depth" ? km(depths[0]) : localTime(start, p.tz).slice(0, 10)}
                <span aria-hidden className="inline-block h-2 w-24 rounded-sm" style={{ backgroundImage: `linear-gradient(to right, ${SCALE.join(", ")})` }} />
                {p.colour === "depth" ? t("depth3d", { depth: km(depths[1]) }) : localTime(end, p.tz).slice(0, 10)}
              </span>
            )}
          </div>
        </div>
        <p id={`${id}-help`} className="sr-only">{t("view3dHelp")}</p>
        <p id={`${id}-sum`} className="sr-only">{t("view3dSummary", { n: inView, top: km(depths[0]), bottom: km(depths[1]) })}</p>
        <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          <IconButton size="sm" variant="secondary" icon={playing ? Pause : Play} label={t(playing ? "pause3d" : "play3d")} onClick={play} />
          <input
            type="range"
            min={0}
            max={1000}
            value={Math.round(at * 1000)}
            aria-label={t("until3d")}
            aria-valuetext={until}
            onChange={(e) => {
              setPlaying(false);
              setAt(Number(e.target.value) / 1000);
            }}
            className="h-6 min-w-32 flex-1 accent-accent"
          />
          <span className="font-mono tabular-nums text-fg">{until}</span>
          <Select fieldSize="xs" width="auto" aria-label={t("trail3d")} value={String(trail)} onChange={(e) => setTrail(Number(e.target.value))} options={TRAILS.map((f) => ({ value: String(f), label: f === 1 ? t("trailAll") : t("trailLast", { span: span(f) }) }))} />
          <span className="text-fg-muted">{t("inView3d", { n: inView, total: p.placed.length })}</span>
        </div>
      </div>

      <div data-figure-skip role="group" aria-label={t("controls3d")} className="flex shrink-0 flex-col gap-3 text-xs sm:grid sm:grid-cols-2 lg:flex lg:w-60 lg:overflow-y-auto lg:border-s lg:border-line lg:ps-[var(--d-gap)]">
        <Block title={t("viewFrom")}>
          <div className="grid grid-cols-2 gap-1.5">
            {PRESETS.map((v) => <Button key={v} size="xs" onClick={() => stage?.view(v)}>{t(`from_${v}`)}</Button>)}
          </div>
          <Slider label={t("exaggeration")} value={exaggeration} min={1} max={5} step={0.5} text={t("times3d", { n: formatNumber(exaggeration) })} onChange={setExaggeration} />
        </Block>
        <Block title={t("colourBy")}>
          <SegmentedControl<ColourBy> size="xs" label={t("colourBy")} value={p.colour} options={COLOURS.map((c) => ({ value: c, label: t(`colour_${c}`) }))} onChange={p.setColour} />
          <Checkbox size="xs" checked={allEllipsoids} onChange={setAllEllipsoids}>{t("allEllipsoids")}</Checkbox>
        </Block>
        {!noModel && (
          <Block title={t("ground3d")}>
            <Slider label={t("opacity3d")} value={opacity} min={0} max={1} step={0.05} text={`${Math.round(opacity * 100)} %`} onChange={setOpacity} />
            <Checkbox size="xs" checked={relief} onChange={setRelief}>{t("reliefColours")}</Checkbox>
            <Checkbox size="xs" checked={lines} onChange={setLines}>{t("contourLines")}</Checkbox>
          </Block>
        )}
        <Block title={t("slice3d")}>
          <Checkbox size="xs" checked={slicing} onChange={setSlicing}>{t("sliceOn")}</Checkbox>
          {slicing && (
            <>
              <Slider label={t("sliceAzimuth")} value={azimuth} min={0} max={175} step={5} text={`N${String(azimuth).padStart(3, "0")}°E`} onChange={setAzimuth} />
              <Slider label={t("sliceOffset")} value={offset} min={-reach} max={reach} step={0.1} text={km(offset)} onChange={setOffset} />
              <Slider label={t("sliceThickness")} value={thickness} min={0.2} max={2 * half} step={0.2} text={km(thickness)} onChange={setThickness} />
            </>
          )}
        </Block>
      </div>
    </div>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-1.5">
      <h3 id={id} className="font-semibold text-fg">{title}</h3>
      {children}
    </section>
  );
}

function Slider({ label, value, min, max, step, text, onChange }: { label: string; value: number; min: number; max: number; step: number; text: string; onChange: (v: number) => void }) {
  return (
    <label className="flex flex-col text-fg-muted">
      <span className="flex justify-between gap-2">
        {label}
        <span className="tabular-nums text-fg">{text}</span>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} aria-valuetext={text} onChange={(e) => onChange(Number(e.target.value))} className="h-6 w-full accent-accent" />
    </label>
  );
}

/** The chosen event: when, how deep and how certain, and the way to its page. */
function EventCard({ event: e, origin, tz, onClose }: { event: Placed; origin: Uncertain; tz: string; onClose: () => void }) {
  const t = useT(pickerMessages);
  const km = (v: number) => t("km", { n: formatNumber(v, { maximumFractionDigits: 2 }) });
  const u = ellipsoidOf(origin);
  return (
    <section aria-label={t("chosen3d")} className="pointer-events-auto rounded-md border border-line bg-surface/95 px-2.5 py-2 text-xs text-fg shadow-card">
      <div className="flex items-start justify-between gap-2">
        <h3 className="flex items-center gap-1.5 font-semibold">
          <span aria-hidden className="size-2 rounded-full" style={{ backgroundColor: e.color }} />
          {e.type}
          {e.magnitude !== null && ` · M ${formatMagnitude(e.magnitude)}`}
        </h3>
        <span data-figure-skip className="-me-1 -mt-1"><IconButton size="xs" icon={X} label={t("unselect3d")} onClick={onClose} /></span>
      </div>
      <p className="font-mono tabular-nums">{localTime(e.t, tz)}</p>
      <p>
        {t("depth3d", { depth: km(e.depth_km) })}
        {origin.depth_uncertainty_km !== null && ` ± ${km(origin.depth_uncertainty_km)}`}
      </p>
      <p className="text-fg-muted">{u ? t(u.major === u.minor ? "ellipsoidRound" : "ellipsoidAxes", { major: km(u.major), minor: km(u.minor), azimuth: Math.round(u.azimuth), vertical: km(u.vertical) }) : t("noEllipsoid")}</p>
      <Link data-figure-skip className="text-link hover:underline" to={`../events/${e.id}`}>{t("openEvent3d")}</Link>
    </section>
  );
}

import { useId, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { clsx } from "clsx";
import { MapPin, Waves } from "lucide-react";
import { displayZone, zoneLabel } from "@openkaldera/app-sdk";
import { usePlatformPermissions } from "@openkaldera/sdk";
import { Badge, ErrorState, Loading, MultiSelect } from "@openkaldera/ui";
import { useDr, useGrid, useLocations, usePosts, useRivers, useSummary, useSurface, type Dr, type Grid, type Location, type Post, type River, type Volcano } from "./api";
import { Legend, lineSwatch, SurfaceMap, TimeLines, type Line } from "./charts";
import { AslPage, clock, num, Panel, Tile } from "./frame";
import { useAT } from "./messages";
import { extent, fromSummit, local, nearestIndex, nearestRiver } from "./model";
import { SourceMap } from "./SourceMap";

const RANGES = [
  { id: "1h", seconds: 3600 },
  { id: "6h", seconds: 6 * 3600 },
  { id: "24h", seconds: 86400 },
  { id: "7d", seconds: 7 * 86400 },
] as const;

const chip = (on: boolean) =>
  clsx("inline-flex h-8 items-center rounded-lg border px-2.5 text-sm font-medium transition-colors", on ? "border-accent bg-accent-soft text-fg" : "border-line text-fg-muted hover:bg-surface-2 hover:text-fg");

export function SourcesPage() {
  const t = useAT();
  const [params, setParams] = useSearchParams();
  const range = RANGES.find((r) => r.id === params.get("range")) ?? RANGES[1];
  const edge = params.get("edge") === "1";
  const set = (k: string, v: string | null) => {
    const p = new URLSearchParams(params);
    if (v === null) p.delete(k);
    else p.set(k, v);
    setParams(p, { replace: true });
  };
  const groupId = useId();
  return (
    <AslPage
      title={t("sourcesTitle")}
      description={t("sourcesDescription")}
      actions={
        <>
          <div role="group" aria-labelledby={groupId} className="flex items-center gap-1">
            <span id={groupId} className="me-1 text-xs text-fg-muted">
              {t("range")}
            </span>
            {RANGES.map((r) => (
              <button key={r.id} type="button" aria-pressed={r.id === range.id} className={chip(r.id === range.id)} onClick={() => set("range", r.id)}>
                {t(`range_${r.id}`)}
              </button>
            ))}
          </div>
          <button type="button" aria-pressed={edge} className={chip(edge)} onClick={() => set("edge", edge ? null : "1")}>
            {t("showEdge")}
          </button>
        </>
      }
    >
      {(v) => <Sources key={v.id} volcano={v} seconds={range.seconds} edge={edge} />}
    </AslPage>
  );
}

function Sources({ volcano, seconds, edge }: { volcano: Volcano; seconds: number; edge: boolean }) {
  const t = useAT();
  const [now] = useState(() => Math.floor(Date.now() / 60_000) * 60);
  const start = now - seconds;
  const iso = (s: number) => new Date(s * 1000).toISOString().replace(".000Z", "Z");
  const perms = usePlatformPermissions(["lahar.status.read", "obslog.log.read"]);
  const grid = useGrid(volcano.id);
  const summary = useSummary(volcano.id);
  const locs = useLocations(volcano.id, iso(start), iso(now), edge);
  const dr = useDr(volcano.id, iso(start), iso(now));
  const rivers = useRivers(volcano.id, perms.can("lahar.status.read"));
  const posts = usePosts(volcano.id, perms.can("obslog.log.read"));
  const locations = useMemo(() => locs.data?.locations ?? [], [locs.data]);
  const [picked, setPicked] = useState<number | null>(null);
  const selected = picked !== null && picked < locations.length ? picked : locations.length - 1;
  const sel = locations[selected] ?? null;
  const a0 = useMemo(() => extent(locations.map((l) => l.a0)), [locations]);

  return (
    <div className="grid gap-[var(--d-gap-s)]">
      {summary.data && <Tiles summary={summary.data} />}
      <div className="grid gap-[var(--d-gap-s)] xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Panel id="asl-map" title={t("mapTitle")} actions={locs.data && <span className="text-xs text-fg-muted">{t("windowsShown", { shown: locations.length, total: locs.data.total })}</span>}>
          {grid.error ? (
            <ErrorState error={grid.error} onRetry={() => grid.refetch()} />
          ) : !grid.data || locs.isPending ? (
            <Loading label={t("loading")} />
          ) : locs.error ? (
            <ErrorState error={locs.error} onRetry={() => locs.refetch()} />
          ) : (
            <>
              <SourceMap grid={grid.data} locations={locations} selected={selected} rivers={rivers.data ?? []} posts={posts.data ?? []} start={start} end={now} a0={a0} fmtTime={clock} />
              {locations.length === 0 ? (
                <p className="mt-2 text-sm text-fg-muted">{t("noLocations")}</p>
              ) : (
                <WindowSlider locations={locations} selected={selected} onChange={setPicked} />
              )}
              {sel && <Nearby volcano={volcano.id} sel={sel} rivers={rivers.data ?? []} posts={posts.data ?? []} />}
            </>
          )}
        </Panel>
        <div className="grid min-w-0 content-start gap-[var(--d-gap-s)]">
          {grid.data && sel && <Window grid={grid.data} volcano={volcano.id} sel={sel} />}
          <Panel id="asl-track" title={t("trackTitle")}>
            {locations.length ? <TrackCharts locations={locations} start={start} end={now} marker={sel ? Date.parse(sel.time) / 1000 : null} onPick={(s) => setPicked(nearestIndex(locations, s * 1000))} /> : <p className="text-sm text-fg-muted">{t("noLocations")}</p>}
          </Panel>
        </div>
      </div>
      <Panel id="asl-dr" title={t("drTitle")} actions={<span className="text-xs text-fg-muted">{t("drNote")}</span>}>
        {dr.error ? <ErrorState error={dr.error} onRetry={() => dr.refetch()} /> : !dr.data ? <Loading label={t("loading")} /> : <DrCharts dr={dr.data} start={start} end={now} alarm={volcano.settings.dr.alarm_cm2} marker={sel ? Date.parse(sel.time) / 1000 : null} />}
      </Panel>
    </div>
  );
}

function Tiles({ summary }: { summary: NonNullable<ReturnType<typeof useSummary>["data"]> }) {
  const t = useAT();
  const l = summary.latest;
  const where = l ? fromSummit(l) : null;
  const net = summary.dr.map((d) => d.surface_cm2).filter((v): v is number => v !== null).sort((a, b) => a - b);
  const netMedian = net.length ? net[Math.floor((net.length - 1) / 2)]! : null;
  const alarm = summary.alarms[0];
  return (
    <div className="grid grid-cols-2 gap-[var(--d-gap-s)] md:grid-cols-3 xl:grid-cols-6">
      <Tile label={t("tileLatest")} value={where ? t("fromSummit", { km: num(where.metres / 1000, 1), dir: t(`dir_${where.dir}`) }) : "—"} detail={l ? t("latestDetail", { time: clock(Date.parse(l.time) / 1000), zone: zoneLabel(displayZone(), Date.parse(l.time)), elevation: num(l.elevation_m) }) : t("noLatest")} />
      <Tile label={t("tileA0")} value={l ? t("a0Value", { value: num(l.a0, 1) }) : "—"} detail={t("a0Detail")} />
      <Tile label={t("tileMisfit")} value={l ? num(l.misfit, 3) : "—"} detail={l ? t("ellipseDetail", { major: num(l.semi_major_m), minor: num(l.semi_minor_m) }) : undefined} />
      <Tile label={t("tileHour")} value={t("hourValue", { inside: summary.hour.inside, windows: summary.hour.windows })} detail={t("hourDetail", { misfit: num(summary.hour.median_misfit, 3) })} />
      <Tile label={t("tileDr")} value={netMedian === null ? "—" : t("cm2", { value: num(netMedian, 2) })} detail={t("drTileDetail", { n: net.length })} />
      <Tile
        label={t("tileAlarm")}
        tone={alarm ? "warn" : undefined}
        value={alarm ? <Badge tone="warn">{t("alarmOn")}</Badge> : t("alarmOff")}
        detail={alarm ? t("alarmDetail", { value: num(alarm.value, 2), threshold: num(alarm.threshold, 2), minutes: alarm.minutes }) : undefined}
      />
    </div>
  );
}

function WindowSlider({ locations, selected, onChange }: { locations: Location[]; selected: number; onChange: (i: number) => void }) {
  const t = useAT();
  const sel = locations[selected]!;
  const text = clock(Date.parse(sel.time) / 1000);
  return (
    <label className="mt-2 flex items-center gap-[var(--d-gap-s)] text-sm text-fg">
      <span className="shrink-0 text-xs text-fg-muted">{t("window")}</span>
      <input type="range" min={0} max={locations.length - 1} value={selected} onChange={(e) => onChange(Number(e.target.value))} aria-valuetext={text} className="min-w-0 flex-1 accent-[var(--c-accent)]" />
      <span className="shrink-0 tabular-nums">{text}</span>
    </label>
  );
}

/** The rivers and posts nearest the chosen window's source, linked to their applications. */
function Nearby({ volcano, sel, rivers, posts }: { volcano: string; sel: Location; rivers: River[]; posts: Post[] }) {
  const t = useAT();
  const river = nearestRiver(rivers, sel);
  const near = posts
    .filter((p) => p.active)
    .map((p) => {
      const d = local(sel, p);
      return { p, metres: Math.hypot(d.e, d.n) };
    })
    .sort((a, b) => a.metres - b.metres)
    .slice(0, 2);
  if (!river && !near.length) return null;
  const v = encodeURIComponent(volcano);
  return (
    <ul className="mt-2 flex flex-wrap gap-x-[min(1.25rem,var(--d-gap-l))] gap-y-1 text-sm">
      {river && (
        <li className="flex items-center gap-1.5">
          <Waves aria-hidden className="size-4 text-info" />
          <Link to={`/lahar/flow?volcano=${v}&river=${encodeURIComponent(river.river.id)}`} className="text-link hover:underline">
            {t("nearRiver", { river: river.river.display_name, km: num(river.metres / 1000, 1) })}
          </Link>
        </li>
      )}
      {near.map(({ p, metres }) => (
        <li key={p.id} className="flex items-center gap-1.5">
          <MapPin aria-hidden className="size-4 text-accent" />
          <Link to={`/obslog/log/new?volcano=${v}&post=${encodeURIComponent(p.id)}`} className="text-link hover:underline">
            {t("nearPost", { post: p.display_name, km: num(metres / 1000, 1) })}
          </Link>
        </li>
      ))}
    </ul>
  );
}

function Window({ grid, volcano, sel }: { grid: Grid; volcano: string; sel: Location }) {
  const t = useAT();
  const surface = useSurface(volcano, sel.time);
  const where = fromSummit(sel);
  return (
    <Panel id="asl-window" title={t("windowTitle", { time: clock(Date.parse(sel.time) / 1000), zone: zoneLabel(displayZone(), Date.parse(sel.time)) })}>
      <div className="grid gap-[var(--d-gap-s)] sm:grid-cols-[auto_minmax(0,1fr)]">
        {surface.error ? (
          <ErrorState error={surface.error} onRetry={() => surface.refetch()} />
        ) : !surface.data ? (
          <Loading label={t("loading")} />
        ) : (
          <div>
            <SurfaceMap
              label={t("surfaceLabel")}
              summary={t("surfaceSummary", { side: surface.data.side, spacing: num(surface.data.spacing_m) })}
              side={surface.data.side}
              misfit={surface.data.misfit}
              best={surface.data.best}
              stations={grid.stations}
              halfWidth={grid.half_width_m}
              size={220}
            />
            <p className="mt-1 text-xs text-fg-muted">{t("surfaceLegend")}</p>
          </div>
        )}
        <dl className="grid grid-cols-2 content-start gap-x-[var(--d-gap-s)] gap-y-1.5 text-sm">
          <dt className="text-fg-muted">{t("position")}</dt>
          <dd className="tabular-nums">{t("fromSummit", { km: num(where.metres / 1000, 2), dir: t(`dir_${where.dir}`) })}</dd>
          <dt className="text-fg-muted">{t("elevation")}</dt>
          <dd className="tabular-nums">{t("metres", { value: num(sel.elevation_m) })}</dd>
          <dt className="text-fg-muted">{t("a0")}</dt>
          <dd className="tabular-nums">{t("a0Value", { value: num(sel.a0, 1) })}</dd>
          <dt className="text-fg-muted">{t("misfit")}</dt>
          <dd className="tabular-nums">{num(sel.misfit, 3)}</dd>
          <dt className="text-fg-muted">{t("ellipse")}</dt>
          <dd className="tabular-nums">{t("ellipseValue", { major: num(sel.semi_major_m), minor: num(sel.semi_minor_m), az: num(sel.azimuth_deg) })}</dd>
          <dt className="text-fg-muted">{t("stationsUsed")}</dt>
          <dd className="tabular-nums">{sel.stations}</dd>
          <dt className="text-fg-muted">{t("model")}</dt>
          <dd>{t("modelValue", { wave: t(`wave_${grid.model.wave === "body" ? "body" : "surface"}`), q: num(grid.model.q), f: num(grid.model.frequency_hz, 1), speed: num(grid.model.speed_km_s, 1) })}</dd>
          <dt className="text-fg-muted">{t("terrain")}</dt>
          <dd>{t(grid.terrain === "dem" ? "terrainDem" : "terrainCone")}</dd>
        </dl>
      </div>
      {sel.at_edge && <p className="mt-2 text-sm text-warn">{t("atEdge")}</p>}
    </Panel>
  );
}

function TrackCharts({ locations, start, end, marker, onPick }: { locations: Location[]; start: number; end: number; marker: number | null; onPick: (sec: number) => void }) {
  const t = useAT();
  const ts = locations.map((l) => Date.parse(l.time) / 1000);
  const dist = locations.map((l) => fromSummit(l).metres / 1000);
  const a0 = locations.map((l) => l.a0);
  const mis = locations.map((l) => l.misfit);
  const sum = (v: (number | null)[], d: number) => {
    const e = extent(v);
    return e ? t("rangeSummary", { lo: num(e.lo, d), hi: num(e.hi, d) }) : t("noLocations");
  };
  const one = (id: string, v: (number | null)[]): Line[] => [{ id, label: id, color: "var(--c-fg-muted)", t: ts, v, width: 1, dots: true }];
  return (
    <div className="grid gap-1">
      <h3 className="text-xs font-medium text-fg-muted">{t("chartA0")}</h3>
      <TimeLines label={t("chartA0")} summary={sum(a0, 1)} lines={one("a0", a0)} start={start} end={end} log height={100} marker={marker} onPick={onPick} />
      <h3 className="text-xs font-medium text-fg-muted">{t("chartDistance")}</h3>
      <TimeLines label={t("chartDistance")} summary={sum(dist, 2)} lines={one("d", dist)} start={start} end={end} height={100} marker={marker} onPick={onPick} />
      <h3 className="text-xs font-medium text-fg-muted">{t("chartMisfit")}</h3>
      <TimeLines label={t("chartMisfit")} summary={sum(mis, 3)} lines={one("m", mis)} start={start} end={end} height={90} marker={marker} onPick={onPick} />
    </div>
  );
}

const STATION_COLOURS = ["var(--c-accent)", "var(--c-teal)", "var(--c-warn)", "var(--c-info)", "var(--c-ok)", "var(--c-bad)", "var(--c-fg-subtle)"];

function DrCharts({ dr, start, end, alarm, marker }: { dr: Dr; start: number; end: number; alarm: number; marker: number | null }) {
  const t = useAT();
  const [wave, setWave] = useState<"surface" | "body">(dr.wave);
  const key = wave === "surface" ? "surface_cm2" : "body_cm2";
  const sec = (iso: string[]) => iso.map((s) => Date.parse(s) / 1000);
  const [chosen, setChosen] = useState<string[] | null>(null);
  const many = dr.stations.length > STATION_COLOURS.length;
  const peak = (s: Dr["stations"][number]) => extent(s[key])?.hi ?? 0;
  const named = !many ? dr.stations.map((s) => s.station) : (chosen ?? [...dr.stations].sort((a, b) => peak(b) - peak(a)).slice(0, 4).map((s) => s.station));
  const colourOf = (station: string) => STATION_COLOURS[named.indexOf(station)];
  const lines: Line[] = [
    ...[...dr.stations].sort((a, b) => Number(named.includes(a.station)) - Number(named.includes(b.station))).map((s): Line => ({ id: s.station, label: s.station, color: colourOf(s.station) ?? "var(--c-line)", t: sec(s.t), v: s[key], width: 1 })),
    { id: "network", label: t("drNetwork"), color: "var(--c-fg)", t: sec(dr.network.t), v: dr.network[key], width: 2.5 },
  ];
  const net = extent(dr.network[key]);
  const groupId = useId();
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-[var(--d-gap-s)]">
        <div role="group" aria-labelledby={groupId} className="flex items-center gap-1">
          <span id={groupId} className="me-1 text-xs text-fg-muted">
            {t("drWave")}
          </span>
          {(["surface", "body"] as const).map((w) => (
            <button key={w} type="button" aria-pressed={wave === w} className={clsx(chip(wave === w), "h-7 text-xs")} onClick={() => setWave(w)}>
              {t(`wave_${w}`)}
            </button>
          ))}
        </div>
        {many && <MultiSelect label={t("drStations")} fieldSize="xs" width="auto" options={dr.stations.map((s) => ({ value: s.station, label: s.station, color: colourOf(s.station) }))} value={named} onChange={setChosen} max={STATION_COLOURS.length} />}
        <Legend
          items={[
            ...lines.filter((l) => l.id === "network" || named.includes(l.id)).map((l) => ({ label: l.label, swatch: lineSwatch(l.color, l.width) })),
            ...(many ? [{ label: t("drOthers", { count: dr.stations.length - named.length }), swatch: lineSwatch("var(--c-line)", 1) }] : []),
          ]}
        />
      </div>
      <TimeLines
        label={t("drChart", { wave: t(`wave_${wave}`) })}
        summary={net ? t("rangeSummary", { lo: num(net.lo, 2), hi: num(net.hi, 2) }) : t("noDr")}
        lines={lines}
        start={start}
        end={end}
        log
        height={200}
        unit={t("cm2Unit")}
        marker={marker}
        threshold={alarm > 0 && wave === dr.wave ? { value: alarm, label: t("drThreshold", { value: num(alarm, 2) }) } : null}
      />
    </div>
  );
}

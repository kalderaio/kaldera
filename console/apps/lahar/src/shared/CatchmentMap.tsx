import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { hazardUnderlay, zoneAt, type HazardMap } from "@openkaldera/registry";
import { fitProjection } from "@openkaldera/ui";
import { sideLabels } from "./labels";
import type { Alarm, Detector, DetectorStatus, DownstreamPoint, FlowEvent, Gauge, GaugeStatus, River } from "../api/schemas";
import { along, type Coord } from "../model/geo";
import { frontNowKm } from "../model/flow";
import { rainClass } from "../model/rain";
import { useLT, type Volcano } from "./frame";
import { alarmLabel, alarmStyle, mm, pointKindLabel, rainFill } from "./ui";

const W = 960;

export type MapData = {
  volcano: Volcano;
  rivers: River[];
  alarms: Alarm[];
  points: DownstreamPoint[];
  gauges: Gauge[];
  gaugeStatus: GaugeStatus[];
  detectors: Detector[];
  detectorStatus: DetectorStatus[];
  events: FlowEvent[];
};

const DET_FILL = { quiet: "var(--c-ok)", elevated: "var(--c-warn)", flow: "var(--c-bad)", offline: "var(--c-surface)" } as const;

type Hover = { kind: "river" | "gauge" | "detector" | "point"; id: string } | null;

/**
 * The volcano's river catchments: sector polygons outlined by their alarm state, drainage lines, rain gauges filled
 * by current intensity, flow detectors by state, the places downstream, and an active flow's front on its river, over the
 * hazard zones.
 */
export function CatchmentMap({ data, hazards, selected, onSelect, now }: { data: MapData; hazards: HazardMap[]; selected: string | null; onSelect: (river: string) => void; now: number }) {
  const t = useLT();
  const ref = useRef<SVGSVGElement>(null);
  const [px, setPx] = useState(W);
  const [hover, setHover] = useState<Hover>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((e) => {
      const w = e[0]?.contentRect.width ?? 0;
      if (w > 100) setPx(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const u = Math.max(0.8, Math.min(3, W / px));
  const H = px < 560 ? 900 : 600;
  // River names sit in margins either side of the map, joined to their catchments by leader lines.
  const margin = Math.min(240, 84 * u);

  const proj = useMemo(() => {
    const pts = [
      { lon: data.volcano.lon, lat: data.volcano.lat },
      ...data.rivers.flatMap((r) => [...r.catchment, ...r.channel.slice(0, 24)].map(([lon, lat]) => ({ lon, lat }))),
      ...data.gauges.map((g) => ({ lon: g.lon, lat: g.lat })),
      ...data.points.map((p) => ({ lon: p.lon, lat: p.lat })),
    ];
    const inner = fitProjection(pts, { width: W - 2 * margin, height: H, padding: 36 });
    return { project: (p: { lon: number; lat: number }) => ({ x: inner.project(p).x + margin, y: inner.project(p).y }) };
  }, [data, H, margin]);
  const P = (c: Coord | { lon: number; lat: number }) => proj.project(Array.isArray(c) ? { lon: c[0], lat: c[1] } : c);
  const path = (cs: Coord[], close = false) => cs.map((c, i) => `${i ? "L" : "M"}${P(c).x.toFixed(1)},${P(c).y.toFixed(1)}`).join("") + (close ? "Z" : "");
  const underlay = hazardUnderlay(hazards);
  const inZone = (p: { lon: number; lat: number }) => hazards.map((m) => zoneAt(m, p)?.name).find(Boolean);
  const withZone = (text: string, p: { lon: number; lat: number }) => [text, inZone(p)].filter(Boolean).join(" · ");
  const alarmOf = (id: string) => data.alarms.find((a) => a.river_id === id);
  const gStatus = new Map(data.gaugeStatus.map((g) => [g.gauge_id, g]));
  const dStatus = new Map(data.detectorStatus.map((d) => [d.detector_id, d]));
  const summit = P(data.volcano);
  const labels = sideLabels(
    data.rivers.map((r) => {
      const ring = r.catchment.map(P);
      return { id: r.id, ax: ring.reduce((a, p) => a + p.x, 0) / ring.length, ay: ring.reduce((a, p) => a + p.y, 0) / ring.length };
    }),
    { centreX: summit.x, leftX: margin - 6 * u, rightX: W - margin + 6 * u, gap: 22 * u, top: 16 * u, bottom: H - 12 * u },
  );

  const key = (id: string) => (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onSelect(id);
    }
  };

  const info = (() => {
    if (!hover) return null;
    if (hover.kind === "river") {
      const r = data.rivers.find((x) => x.id === hover.id);
      const a = alarmOf(hover.id);
      return r && a ? `${r.display_name} · ${alarmLabel(t, a.state)}` : null;
    }
    if (hover.kind === "gauge") {
      const g = data.gauges.find((x) => x.id === hover.id);
      const s = gStatus.get(hover.id);
      return g ? withZone(`${g.display_name} · ${s ? t("mapGaugeInfo", { now: mm(s.intensity_mm_h), h1: mm(s.r1h), state: t(`gauge_${s.state}`) }) : ""}`, g) : null;
    }
    if (hover.kind === "detector") {
      const d = data.detectors.find((x) => x.id === hover.id);
      const s = dStatus.get(hover.id);
      return d ? withZone(`${d.display_name} · ${s ? t(`detector_${s.state}`) : ""}`, d) : null;
    }
    const p = data.points.find((x) => x.id === hover.id);
    return p ? withZone(`${p.display_name} · ${pointKindLabel(t, p.kind)} · ${t("kmFromSummit", { km: p.distance_km })}`, p) : null;
  })();

  const fronts = data.events
    .filter((e) => e.status !== "rejected" && now - Date.parse(e.detected_at) < 3 * 3_600_000)
    .flatMap((e) => {
      const r = data.rivers.find((x) => x.id === e.river_id);
      if (!r) return [];
      const sightings = e.stations.flatMap((s) => {
        const d = data.detectors.find((x) => x.id === s.detector_id);
        return d ? [{ distance_km: d.distance_km, onset: s.onset }] : [];
      });
      const to = frontNowKm(sightings, e.front_speed_ms, now);
      const from = Math.min(...sightings.map((s) => s.distance_km));
      if (to === null || !Number.isFinite(from)) return [];
      const line: Coord[] = [];
      for (let k = from; k <= to; k += 0.25) {
        const p = along(r.channel, k);
        line.push([p.lon, p.lat]);
      }
      const head = along(r.channel, to);
      line.push([head.lon, head.lat]);
      return [{ id: e.id, line, head }];
    });

  return (
    <figure className="relative min-w-0">
      <svg ref={ref} viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full select-none rounded-lg bg-surface-2/40" role="group" aria-label={t("mapLabel", { volcano: data.volcano.name })}>
        {underlay?.({ project: proj.project, unit: u })}
        {data.rivers.map((r) => {
          const a = alarmOf(r.id);
          const st = alarmStyle(a?.state ?? "normal");
          const on = r.id === selected;
          const label = labels.get(r.id)!;
          return (
            <g
              key={r.id}
              role="button"
              tabIndex={0}
              aria-pressed={on}
              aria-label={t("mapRiver", { river: r.display_name, state: alarmLabel(t, a?.state ?? "normal") })}
              onClick={() => onSelect(r.id)}
              onKeyDown={key(r.id)}
              onPointerEnter={() => setHover({ kind: "river", id: r.id })}
              onPointerLeave={() => setHover(null)}
              onFocus={() => setHover({ kind: "river", id: r.id })}
              onBlur={() => setHover(null)}
              className="cursor-pointer outline-none [&:focus-visible>path:first-child]:stroke-[var(--c-accent)]"
            >
              <path d={path(r.catchment, true)} fill={a && a.state !== "normal" ? st.fill : "var(--lh-catchment)"} fillOpacity={a && a.state !== "normal" ? 0.14 : underlay ? 0 : 1} stroke={a && a.state !== "normal" ? st.fill : "var(--c-control)"} strokeWidth={(on ? 3 : 1.5) * u} strokeDasharray={a?.state === "watch" ? `${6 * u} ${4 * u}` : undefined} />
              <line x1={label.ax} y1={label.ay} x2={label.anchor === "end" ? label.x + 4 * u : label.x - 4 * u} y2={label.y - 4 * u} stroke="var(--c-fg-muted)" strokeWidth={u} />
              <circle cx={label.ax} cy={label.ay} r={2.5 * u} fill="var(--c-fg)" />
              <text x={label.x} y={label.y} textAnchor={label.anchor} fontSize={13 * u} fontWeight={on ? 700 : 600} fill="var(--c-fg)" stroke="var(--c-surface)" strokeWidth={3 * u} paintOrder="stroke">
                {r.display_name}
              </text>
            </g>
          );
        })}
        <g aria-hidden>
          {data.rivers.map((r) => (
            <path key={r.id} d={path(r.channel)} fill="none" stroke="var(--lh-river)" strokeWidth={(r.id === selected ? 3 : 2) * u} strokeLinejoin="round" strokeLinecap="round" />
          ))}
          {fronts.map((f) => (
            <g key={f.id}>
              <path d={path(f.line)} fill="none" stroke="var(--c-bad)" strokeWidth={6 * u} strokeLinecap="round" strokeOpacity={0.85} />
              <circle cx={P(f.head).x} cy={P(f.head).y} r={7 * u} fill="var(--c-bad)" stroke="var(--c-surface)" strokeWidth={2 * u} />
            </g>
          ))}
          <path d={`M${summit.x},${summit.y - 10 * u}L${summit.x + 9 * u},${summit.y + 6 * u}L${summit.x - 9 * u},${summit.y + 6 * u}Z`} fill="var(--c-fg)" />
          <text x={summit.x} y={summit.y - 15 * u} textAnchor="middle" fontSize={13 * u} fontWeight={700} fill="var(--c-fg)" stroke="var(--c-surface)" strokeWidth={3 * u} paintOrder="stroke">
            {data.volcano.name}
          </text>
        </g>
        {data.points.map((p) => {
          const at = P(p);
          const s = 5 * u;
          return (
            <g key={p.id} role="img" aria-label={[p.display_name, pointKindLabel(t, p.kind), inZone(p)].filter(Boolean).join(", ")} onPointerEnter={() => setHover({ kind: "point", id: p.id })} onPointerLeave={() => setHover(null)}>
              {p.kind === "village" ? (
                <rect x={at.x - s} y={at.y - s} width={2 * s} height={2 * s} rx={1.5 * u} fill="var(--c-fg-muted)" stroke="var(--c-surface)" strokeWidth={1.5 * u} />
              ) : (
                <path d={`M${at.x},${at.y - s}L${at.x + s},${at.y}L${at.x},${at.y + s}L${at.x - s},${at.y}Z`} fill="var(--c-surface)" stroke="var(--c-fg-muted)" strokeWidth={1.5 * u} />
              )}
              {p.kind === "village" && (
                <text x={at.x + 9 * u} y={at.y + 4 * u} fontSize={12 * u} fill="var(--c-fg-muted)" stroke="var(--c-surface)" strokeWidth={3 * u} paintOrder="stroke">
                  {p.display_name}
                </text>
              )}
            </g>
          );
        })}
        {data.detectors.map((d) => {
          const s = dStatus.get(d.id);
          const at = P(d);
          const r = 8 * u;
          const state = s?.state ?? "offline";
          return (
            <path
              key={d.id}
              role="img"
              aria-label={t("mapDetector", { name: d.display_name, state: t(`detector_${state}`) })}
              onPointerEnter={() => setHover({ kind: "detector", id: d.id })}
              onPointerLeave={() => setHover(null)}
              d={`M${at.x},${at.y - r}L${at.x + r},${at.y + r * 0.75}L${at.x - r},${at.y + r * 0.75}Z`}
              fill={DET_FILL[state]}
              stroke={state === "offline" ? "var(--c-fg-muted)" : "var(--c-surface)"}
              strokeDasharray={state === "offline" ? `${3 * u} ${2 * u}` : undefined}
              strokeWidth={2 * u}
            />
          );
        })}
        {data.gauges.map((g) => {
          const s = gStatus.get(g.id);
          const at = P(g);
          const cls = s && s.state !== "stopped" ? rainClass(s.intensity_mm_h) : 0;
          const dead = !s || s.state !== "reporting";
          return (
            <circle
              key={g.id}
              role="img"
              aria-label={t("mapGauge", { name: g.display_name, now: mm(s?.intensity_mm_h ?? null), state: s ? t(`gauge_${s.state}`) : "" })}
              onPointerEnter={() => setHover({ kind: "gauge", id: g.id })}
              onPointerLeave={() => setHover(null)}
              cx={at.x}
              cy={at.y}
              r={(6 + cls * 1.6) * u}
              fill={rainFill(cls)}
              stroke={dead ? "var(--c-warn)" : "var(--c-fg)"}
              strokeDasharray={dead ? `${3 * u} ${2 * u}` : undefined}
              strokeWidth={2 * u}
            />
          );
        })}
      </svg>
      {info && (
        <div role="status" className="pointer-events-none absolute start-2 top-2 max-w-[80%] rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs text-fg shadow-card">
          {info}
        </div>
      )}
    </figure>
  );
}

/** The map's key, in HTML below it. */
export function MapLegend() {
  const t = useLT();
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-fg-muted" aria-label={t("legend")} role="group">
      <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-1">
        <span className="font-medium text-fg">{t("legendRain")}</span>
        {([1, 2, 3, 4, 5] as const).map((c) => (
          <span key={c} className="inline-flex items-center gap-1 whitespace-nowrap">
            <svg className="shrink-0" width="12" height="12" aria-hidden><circle cx="6" cy="6" r="5" fill={rainFill(c)} stroke="var(--c-fg)" strokeWidth="1" /></svg>
            {t(`rainClass${c}`)}
          </span>
        ))}
      </span>
      <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-1">
        <span className="font-medium text-fg">{t("legendDetector")}</span>
        {(["quiet", "elevated", "flow", "offline"] as const).map((s) => (
          <span key={s} className="inline-flex items-center gap-1 whitespace-nowrap">
            <svg className="shrink-0" width="12" height="12" aria-hidden><path d="M6,1L11,10L1,10Z" fill={DET_FILL[s]} stroke="var(--c-fg-muted)" strokeWidth="1" strokeDasharray={s === "offline" ? "2 1.5" : undefined} /></svg>
            {t(`detector_${s}`)}
          </span>
        ))}
      </span>
      <span className="inline-flex items-center gap-1 whitespace-nowrap">
        <svg className="shrink-0" width="12" height="12" aria-hidden><rect x="1" y="1" width="10" height="10" rx="2" fill="var(--c-fg-muted)" /></svg>
        {t("point_village")}
      </span>
      <span className="inline-flex items-center gap-1 whitespace-nowrap">
        <svg className="shrink-0" width="12" height="12" aria-hidden><path d="M6,1L11,6L6,11L1,6Z" fill="var(--c-surface)" stroke="var(--c-fg-muted)" strokeWidth="1.5" /></svg>
        {t("legendCrossing")}
      </span>
      <span className="inline-flex items-center gap-1 whitespace-nowrap">
        <svg className="shrink-0" width="18" height="12" aria-hidden><path d="M1,6L17,6" stroke="var(--c-bad)" strokeWidth="4" strokeLinecap="round" /></svg>
        {t("legendFront")}
      </span>
    </div>
  );
}

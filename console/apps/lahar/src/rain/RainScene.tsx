import { useMemo, useState } from "react";
import { clsx } from "clsx";
import { hazardUnderlay, HazardFailed, HazardLegend, HazardToggle, useHazardMaps } from "@openkaldera/registry";
import { fitProjection } from "@openkaldera/ui";
import type { AlarmState, GaugeStatus, RainTotals, Thresholds } from "../api/schemas";
import type { Coord } from "../model/geo";
import { useWidth } from "../shared/charts";
import { useLT } from "../shared/frame";
import { sideLabels } from "../shared/labels";
import { mm, rainFill } from "../shared/ui";
import type { LaharData } from "../shared/useLaharData";

export const TOTALS = ["storm", "r1h", "r3h", "r24h"] as const;
export type Total = (typeof TOTALS)[number];

/** Class limits (mm) for each accumulation: the five steps of the rain ramp. */
const BINS: Record<Total, number[]> = { r1h: [1, 5, 10, 20, 40], r3h: [2, 10, 25, 45, 70], r24h: [5, 20, 50, 80, 120], storm: [5, 20, 40, 60, 100] };
const binOf = (total: Total, v: number) => BINS[total].reduce((c, lim, i) => (v >= lim ? i + 1 : c), 0);

export const totalOf = (r: RainTotals, k: Total) => (k === "storm" ? r.event_mm : r[k]);
export const thresholdOf = (th: Thresholds, k: Total) => (k === "storm" ? th.event_total_mm : k === "r1h" ? th.rain_1h_mm : k === "r3h" ? th.rain_3h_mm : th.rain_24h_mm);

const W = 640;
const H = 420;

/**
 * Rain as it lies on the volcano: each catchment shaded by the rain accumulated over it, and each gauge as a
 * cylinder filled to its total against the watch and warning marks of the rivers it serves.
 */
export function RainScene({ d, total, onTotal, selected, onRiver, onGauge }: { d: LaharData; total: Total; onTotal: (t: Total) => void; selected: string; onRiver: (id: string) => void; onGauge: (id: string) => void }) {
  const t = useLT();
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-fg">{t("sceneTitle")}</h2>
        <div role="radiogroup" aria-label={t("totalPick")} className="flex flex-wrap gap-1">
          {TOTALS.map((k) => (
            <button key={k} type="button" role="radio" aria-checked={total === k} onClick={() => onTotal(k)} className={clsx("rounded-md px-2 py-1 text-xs", total === k ? "bg-accent-soft font-semibold text-accent" : "text-fg-muted hover:bg-surface-2")}>
              {t(`total_${k}`)}
            </button>
          ))}
        </div>
      </div>
      <div className="grid gap-4 sm:max-lg:grid-cols-2">
        <CatchmentRain d={d} total={total} selected={selected} onRiver={onRiver} />
        <div className="flex min-w-0 flex-col gap-3">
          <Cylinders d={d} total={total} selected={selected} onGauge={onGauge} />
          <SceneKey />
        </div>
      </div>
    </div>
  );
}

function CatchmentRain({ d, total, selected, onRiver }: { d: LaharData; total: Total; selected: string; onRiver: (id: string) => void }) {
  const t = useLT();
  const [ref, width] = useWidth<HTMLDivElement>();
  const hazards = useHazardMaps([d.volcano.id]);
  const [zones, setZones] = useState(false);
  const shown = zones ? hazards.maps : [];
  // Text is sized in screen pixels, whatever the drawing is scaled to.
  const k = width > 0 ? W / width : 1;
  // Catchment labels sit in margins either side of the map, joined to their catchments by leader lines.
  const margin = Math.min(150, 64 * k);
  const proj = useMemo(() => {
    const inner = fitProjection(
      [{ lon: d.volcano.lon, lat: d.volcano.lat }, ...d.rivers.flatMap((r) => r.catchment.map(([lon, lat]) => ({ lon, lat }))), ...d.gauges.map((g) => ({ lon: g.lon, lat: g.lat }))],
      { width: W - 2 * margin, height: H, padding: 24 },
    );
    return { project: (p: { lon: number; lat: number }) => ({ x: inner.project(p).x + margin, y: inner.project(p).y }) };
  }, [d.volcano, d.rivers, d.gauges, margin]);
  const P = (c: Coord) => proj.project({ lon: c[0], lat: c[1] });
  const path = (cs: Coord[], close = false) => cs.map((c, i) => `${i ? "L" : "M"}${P(c).x.toFixed(1)},${P(c).y.toFixed(1)}`).join("") + (close ? "Z" : "");
  const summit = proj.project({ lon: d.volcano.lon, lat: d.volcano.lat });
  const labels = sideLabels(
    d.rivers.map((r) => {
      const ring = r.catchment.map(P);
      return { id: r.id, ax: ring.reduce((a, p) => a + p.x, 0) / ring.length, ay: ring.reduce((a, p) => a + p.y, 0) / ring.length };
    }),
    { centreX: summit.x, leftX: margin - 6 * k, rightX: W - margin + 6 * k, gap: 34 * k, top: 18 * k, bottom: H - 22 * k },
  );
  return (
    <figure ref={ref} className="min-w-0">
      <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full rounded-lg bg-surface-2/40" role="group" aria-label={t("sceneMapLabel", { total: t(`total_${total}`) })}>
        {d.rivers.map((r) => {
          const s = d.overview.rivers.find((x) => x.river_id === r.id);
          const v = s ? totalOf(s.rain, total) : 0;
          const l = labels.get(r.id)!;
          const on = selected === `river:${r.id}`;
          const cls = binOf(total, v);
          return (
            <g
              key={r.id}
              role="button"
              tabIndex={0}
              aria-pressed={on}
              aria-label={t("sceneCatchment", { river: r.display_name, v: mm(v), total: t(`total_${total}`) })}
              onClick={() => onRiver(r.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onRiver(r.id);
                }
              }}
              className="cursor-pointer outline-none [&:focus-visible>path]:stroke-[var(--c-accent)]"
            >
              <path d={path(r.catchment, true)} fill={rainFill(cls)} fillOpacity={cls ? 0.85 : 1} stroke={on ? "var(--c-accent)" : "var(--c-surface)"} strokeWidth={on ? 3 : 1.5} />
              <path d={path(r.channel.slice(0, 18))} fill="none" stroke="var(--lh-river)" strokeWidth={2} opacity={0.7} />
              <line x1={l.ax} y1={l.ay} x2={l.anchor === "end" ? l.x + 4 * k : l.x - 4 * k} y2={l.y} stroke="var(--c-fg-muted)" strokeWidth={k} />
              <circle cx={l.ax} cy={l.ay} r={2.5 * k} fill="var(--c-fg)" />
              <text x={l.x} y={l.y - 3 * k} textAnchor={l.anchor} fontSize={13 * k} fontWeight={600} fill="var(--c-fg)" stroke="var(--c-surface)" strokeWidth={3 * k} paintOrder="stroke">{r.display_name}</text>
              <text x={l.x} y={l.y + 12 * k} textAnchor={l.anchor} fontSize={12 * k} fill="var(--c-fg)" stroke="var(--c-surface)" strokeWidth={3 * k} paintOrder="stroke">{t("valueMm", { v: mm(v) })}</text>
            </g>
          );
        })}
        <g pointerEvents="none">{hazardUnderlay(shown, true)?.({ project: proj.project, unit: k })}</g>
        <path d={`M${summit.x},${summit.y - 11}L${summit.x + 10},${summit.y + 7}L${summit.x - 10},${summit.y + 7}Z`} fill="var(--c-fg)" stroke="var(--c-surface)" strokeWidth={2} />
        {d.gauges.map((g) => {
          const p = proj.project({ lon: g.lon, lat: g.lat });
          return <circle key={g.id} cx={p.x} cy={p.y} r={4.5} fill="var(--c-surface)" stroke="var(--c-fg)" strokeWidth={1.5}><title>{g.display_name}</title></circle>;
        })}
      </svg>
      <figcaption className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
        <span>{t(`total_${total}`)}</span>
        {[0, ...BINS[total]].map((lim, i) => (
          <span key={lim} className="inline-flex items-center gap-1">
            <span aria-hidden className="inline-block size-3 rounded-sm border border-line" style={{ background: rainFill(i) }} />
            {i === 0 ? t("rainBelow", { v: BINS[total][0] }) : t("rainAtLeast", { v: lim })}
          </span>
        ))}
        {hazards.maps.length > 0 && <span className="ms-auto"><HazardToggle on={zones} onChange={setZones} /></span>}
      </figcaption>
      <div className="mt-2 empty:hidden">
        {hazards.failed && <HazardFailed />}
        <HazardLegend maps={shown} compact />
      </div>
    </figure>
  );
}

function stateOf(v: number, p: { watch: number; warning: number } | null): AlarmState {
  if (!p) return "normal";
  return v >= p.warning ? "warning" : v >= p.watch ? "watch" : "normal";
}

function Cylinders({ d, total, selected, onGauge }: { d: LaharData; total: Total; selected: string; onGauge: (id: string) => void }) {
  const t = useLT();
  const gauges = [...d.gauges].sort((a, b) => (b.elevation_m ?? 0) - (a.elevation_m ?? 0));
  const largest = Math.max(1, ...d.overview.gauges.map((x) => totalOf(x, total)));
  return (
    <ul aria-label={t("cylindersLabel")} className="grid max-h-[36rem] grid-cols-4 content-start gap-x-2 gap-y-3 overflow-y-auto">
      {gauges.map((g) => {
        const s = d.overview.gauges.find((x) => x.gauge_id === g.id);
        const rivers = d.rivers.filter((r) => g.river_ids.includes(r.id));
        const marks = rivers.length
          ? { watch: Math.min(...rivers.map((r) => thresholdOf(r.thresholds, total).watch)), warning: Math.min(...rivers.map((r) => thresholdOf(r.thresholds, total).warning)) }
          : null;
        return (
          <li key={g.id} className="min-w-0">
            <Cylinder name={g.display_name} status={s} value={s ? totalOf(s, total) : 0} marks={marks} largest={largest} on={selected === `gauge:${g.id}`} onClick={() => onGauge(g.id)} />
          </li>
        );
      })}
    </ul>
  );
}

const STATE_FILL: Record<AlarmState, string> = { normal: "var(--lh-rain-3)", watch: "var(--c-warn)", warning: "var(--c-bad)", flow: "var(--c-bad)" };

/** A rain gauge as its cylinder: the water stands at the total, against tick marks at the watch and warning levels. */
function Cylinder({ name, status, value, marks, largest, on, onClick }: { name: string; status?: GaugeStatus; value: number; marks: { watch: number; warning: number } | null; largest: number; on: boolean; onClick: () => void }) {
  const t = useLT();
  // Without thresholds the scale is the wettest gauge's, with headroom, so the cylinder never reads as full.
  const cap = marks ? Math.max(marks.warning * 1.25, value * 1.08, 1) : Math.max(largest, value) * 1.25;
  const w = 64;
  const h = 132;
  const bx = 16;
  const bw = 32;
  const top = 12;
  const bottom = h - 8;
  const yOf = (v: number) => bottom - (Math.min(v, cap) / cap) * (bottom - top);
  const silent = !status || status.state !== "reporting";
  const state = stateOf(value, marks);
  const level = yOf(value);
  const id = name.replace(/\W+/g, "");
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      aria-label={t("cylinderLabel", { name, v: mm(value), state: marks ? t(`alarm_${state}`) : t("noThresholds"), gauge: status ? t(`gauge_${status.state}`) : t("gauge_stopped") })}
      className={clsx("flex w-full flex-col items-center rounded-lg px-0.5 py-1 hover:bg-surface-2", on && "bg-accent-soft ring-2 ring-accent")}
    >
      <svg width={w} height={h} aria-hidden className="block">
        <defs>
          <pattern id={`lh-cy-${id}`} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="5" stroke="var(--c-fg-muted)" strokeWidth="1" opacity={0.5} />
          </pattern>
        </defs>
        <rect x={bx} y={top} width={bw} height={bottom - top} rx={4} fill="var(--c-surface-2)" stroke="var(--c-fg-muted)" strokeWidth={1.5} strokeDasharray={silent ? "3 2" : undefined} />
        {silent ? (
          <rect x={bx} y={top} width={bw} height={bottom - top} rx={4} fill={`url(#lh-cy-${id})`} />
        ) : (
          value > 0 && (
            <>
              <rect x={bx + 2} y={level} width={bw - 4} height={bottom - level - 2} rx={2} fill={STATE_FILL[state]} />
              <ellipse cx={bx + bw / 2} cy={level} rx={(bw - 4) / 2} ry={2.5} fill="var(--c-surface)" opacity={0.45} />
            </>
          )
        )}
        <ellipse cx={bx + bw / 2} cy={top} rx={bw / 2} ry={4} fill="var(--c-surface)" stroke="var(--c-fg-muted)" strokeWidth={1.5} />
        {marks && (
          <>
            <line x1={bx - 5} x2={bx + bw + 5} y1={yOf(marks.watch)} y2={yOf(marks.watch)} stroke="var(--c-warn)" strokeWidth={2} />
            <line x1={bx - 5} x2={bx + bw + 5} y1={yOf(marks.warning)} y2={yOf(marks.warning)} stroke="var(--c-bad)" strokeWidth={2} strokeDasharray="5 2" />
          </>
        )}
      </svg>
      <span className={clsx("text-sm font-semibold tabular-nums", state === "normal" ? "text-fg" : state === "watch" ? "text-warn" : "text-bad")}>{t("valueMm", { v: mm(value) })}</span>
      <span className="w-full truncate text-center text-xs text-fg">{name}</span>
      <span className="text-xs text-fg-muted">{silent && status ? t(`gauge_${status.state}`) : marks ? t(`alarm_${state}`) : t("noThresholds")}</span>
    </button>
  );
}

function SceneKey() {
  const t = useLT();
  return (
    <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-fg-muted">
      <span className="inline-flex items-center gap-1"><span aria-hidden className="inline-block h-0.5 w-4 bg-warn" />{t("markWatch")}</span>
      <span className="inline-flex items-center gap-1"><span aria-hidden className="inline-block h-0.5 w-4 border-t-2 border-dashed border-bad" />{t("markWarning")}</span>
      <span>{t("cylinderKey")}</span>
    </p>
  );
}

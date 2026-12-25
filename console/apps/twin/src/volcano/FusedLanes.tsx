import type { ReactNode } from "react";
import { formatDateTime, formatNumber } from "@openkaldera/app-sdk";
import type { PartStatus, VolcanoState } from "./api";
import { LEVEL_COLOR, levelText, partText, SERIES_COLORS } from "./words";
import { useTT } from "../shared/condition";

const VW = 1000;
const OTHERS = "var(--c-line)";

/** The strongest take the colours and the rest are drawn in grey under them, so that many stations stay readable. */
function ranked<T>(rows: T[], valuesOf: (r: T) => (number | null)[]): { row: T; color: string }[] {
  const peak = (r: T) => valuesOf(r).reduce<number>((m, v) => (v !== null && Math.abs(v) > m ? Math.abs(v) : m), -1);
  const n = SERIES_COLORS.length;
  const order = rows.length > n ? [...rows].sort((a, b) => peak(b) - peak(a)) : rows;
  return order.map((row, i) => ({ row, color: i < n ? SERIES_COLORS[i]! : OTHERS })).reverse();
}

/**
 * Every measure of the volcano on one time axis, one lane each, with the time shown marked across all of them. A
 * lane whose source the reader may not read, or which comes later, says so instead of drawing.
 */
export function FusedLanes({ state, index, onIndex }: { state: VolcanoState; index: number; onIndex: (i: number) => void }) {
  const t = useTT();
  const n = state.times.length;
  const x = (i: number) => (i / Math.max(1, n)) * VW;
  const bw = VW / Math.max(1, n);
  const tx = (time: string) => ((Date.parse(time) - Date.parse(state.from)) / (Date.parse(state.to) - Date.parse(state.from))) * VW;
  const cursor = x(index) + bw / 2;
  const step = state.step === "hour" ? t("vPerHour") : t("vPerDay");

  const line = (vals: (number | null)[], lo: number, hi: number, h: number) => {
    let d = "";
    let pen = false;
    // Readings arrive sparsely (a few buckets an hour), so the line joins them across empty bins.
    vals.forEach((v, i) => {
      if (v === null || v === undefined) return;
      const yy = h - 4 - ((v - lo) / Math.max(1e-9, hi - lo)) * (h - 8);
      d += `${pen ? "L" : "M"}${x(i) + bw / 2},${yy}`;
      pen = true;
    });
    return d;
  };
  const range = (rows: (number | null)[][]) => {
    const all = rows.flat().filter((v): v is number => v !== null && Number.isFinite(v));
    if (all.length === 0) return null;
    const lo = Math.min(...all);
    const hi = Math.max(...all);
    return { lo: lo === hi ? lo - 1 : lo, hi: lo === hi ? hi + 1 : hi };
  };
  const last = (vals: (number | null)[]) => [...vals].reverse().find((v) => v !== null) ?? null;

  const legendOf = <T,>(rows: { row: T; color: string }[], nameOf: (r: T) => string) => {
    const named = rows.filter((r) => r.color !== OTHERS).reverse().map((r) => ({ label: nameOf(r.row), color: r.color }));
    return rows.length > named.length ? [...named, { label: t("vOthers", { count: rows.length - named.length }), color: OTHERS }] : named;
  };
  const s = state.seismicity;
  const maxCount = Math.max(1, ...s.total);
  const types = s.types.slice(0, SERIES_COLORS.length);
  const rsam = ranked(state.rsam.stations, (r) => r.level);
  const fi = ranked(state.spectral.stations, (r) => r.level);
  const rsamRange = range(state.rsam.stations.map((r) => r.level));
  const fiRange = range(state.spectral.stations.map((r) => r.level));
  const rate = state.deformation.radial_rate_mm_yr;
  const rateRange = range([rate, [0]]);
  const ups = state.deformation.stations;
  const upLines = ranked(ups, (u) => u.up_mm);
  const upRange = range(ups.map((u) => u.up_mm));
  const bs = state.b_value.series;
  const rois = state.thermal.cameras.flatMap((c) => c.rois.map((r) => ({ ...r, key: `${c.sid}/${r.id}`, name: `${c.station || c.label} ${r.label || r.id}` })));
  const roiLines = ranked(rois, (r) => r.peak_c);
  const thRange = range([...rois.map((r) => r.peak_c), ...rois.map((r) => (r.threshold_c !== null ? [r.threshold_c] : []))]);
  const hottest = rois.reduce<number | null>((m, r) => {
    const v = r.peak_c[index] ?? null;
    return v !== null && (m === null || v > m) ? v : m;
  }, null);
  const vrp = state.thermal.hotspots.vrp_mw;
  const maxVrp = Math.max(0, ...vrp.filter((v): v is number => v !== null));

  return (
    <div role="group" aria-label={t("vLanesLabel")} className="flex flex-col divide-y divide-line">
      <Lane title={t("vLaneAlert")} value={state.alert.current ? levelText(t, state.alert.current) : t("vLevelNone")} status={state.alert.status} cursor={cursor} onPick={(f) => onIndex(Math.min(n - 1, Math.floor(f * n)))} h={22}>
        {state.alert.levels.map((l, i) => (l ? <rect key={i} x={x(i)} y={3} width={bw + 0.5} height={16} fill={LEVEL_COLOR[l] ?? "var(--c-fg-muted)"} opacity={0.85} /> : null))}
      </Lane>
      <Lane title={t("vLaneEvents", { step })} value={formatNumber(s.total[index] ?? 0)} status={s.status} cursor={cursor} onPick={(f) => onIndex(Math.min(n - 1, Math.floor(f * n)))} h={56}
        legend={types.map((ty, i) => ({ label: ty, color: SERIES_COLORS[i]! }))}>
        {s.total.map((_, i) => {
          let y0 = 56;
          return types.map((ty, j) => {
            const c = s.counts[ty]?.[i] ?? 0;
            if (!c) return null;
            const hh = (c / maxCount) * 50;
            y0 -= hh;
            return <rect key={`${i}-${ty}`} x={x(i) + bw * 0.1} y={y0} width={Math.max(0.6, bw * 0.8)} height={hh} fill={SERIES_COLORS[j]} />;
          });
        })}
      </Lane>
      <Lane
        title={t("vLaneB")}
        value={state.b_value.b !== null ? formatNumber(state.b_value.b, { maximumFractionDigits: 2 }) : t("vBNone")}
        note={state.b_value.b === null && state.b_value.status === "ok" ? state.b_value.reason : undefined}
        status={state.b_value.status}
        cursor={cursor}
        onPick={(f) => onIndex(Math.min(n - 1, Math.floor(f * n)))}
        h={44}
      >
        {bs.map((b, i) => {
          const yy = (v: number) => 40 - ((Math.min(2, Math.max(0.4, v)) - 0.4) / 1.6) * 36;
          return (
            <g key={i}>
              <line x1={tx(b.t)} x2={tx(b.t)} y1={yy(b.b - b.b_uncertainty)} y2={yy(b.b + b.b_uncertainty)} stroke="var(--c-accent)" opacity={0.5} vectorEffect="non-scaling-stroke" />
              <circle cx={tx(b.t)} cy={yy(b.b)} r={2.5} fill="var(--c-accent)" />
            </g>
          );
        })}
      </Lane>
      <Lane title={t("vLaneRsam")} value={rsamRange ? formatNumber(last(rsam.at(-1)?.row.level ?? []) ?? 0, { maximumFractionDigits: 0 }) : "—"} status={state.rsam.status} cursor={cursor} onPick={(f) => onIndex(Math.min(n - 1, Math.floor(f * n)))} h={56}
        legend={legendOf(rsam, (r) => r.station)} empty={!rsamRange}>
        {rsamRange && rsam.map(({ row: r, color }) => <path key={r.station} d={line(r.level, rsamRange.lo, rsamRange.hi, 56)} fill="none" stroke={color} strokeWidth={1.6} vectorEffect="non-scaling-stroke" />)}
      </Lane>
      <Lane title={t("vLaneFi")} value={fiRange ? formatNumber(last(fi.at(-1)?.row.level ?? []) ?? 0, { maximumFractionDigits: 2 }) : "—"} status={state.spectral.status} cursor={cursor} onPick={(f) => onIndex(Math.min(n - 1, Math.floor(f * n)))} h={44} empty={!fiRange}>
        {fiRange && fi.map(({ row: r, color }) => <path key={r.station} d={line(r.level, fiRange.lo, fiRange.hi, 44)} fill="none" stroke={color} strokeWidth={1.4} vectorEffect="non-scaling-stroke" opacity={0.85} />)}
      </Lane>
      <Lane title={t("vLaneRadial")} value={last(rate) !== null ? t("vMmYr", { v: formatNumber(last(rate)!, { maximumFractionDigits: 1 }) }) : "—"} status={state.deformation.status} cursor={cursor} onPick={(f) => onIndex(Math.min(n - 1, Math.floor(f * n)))} h={48} empty={!rateRange || rate.every((v) => v === null)}>
        {rateRange && (
          <>
            <line x1={0} x2={VW} y1={44 - ((0 - rateRange.lo) / (rateRange.hi - rateRange.lo)) * 40} y2={44 - ((0 - rateRange.lo) / (rateRange.hi - rateRange.lo)) * 40} stroke="var(--c-line)" vectorEffect="non-scaling-stroke" />
            <path d={line(rate, rateRange.lo, rateRange.hi, 48)} fill="none" stroke="var(--c-bad)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
          </>
        )}
        {state.deformation.models.map((m) => (tx(m.created_at) >= 0 && tx(m.created_at) <= VW ? <line key={m.id} x1={tx(m.created_at)} x2={tx(m.created_at)} y1={0} y2={48} stroke="var(--c-bad)" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" /> : null))}
      </Lane>
      <Lane title={t("vLaneUp")} value={upLines.length ? t("vMm", { v: formatNumber(last(upLines.at(-1)!.row.up_mm) ?? 0, { maximumFractionDigits: 1 }) }) : "—"} status={state.deformation.status} cursor={cursor} onPick={(f) => onIndex(Math.min(n - 1, Math.floor(f * n)))} h={48}
        legend={legendOf(upLines, (u) => u.station)} empty={!upRange}>
        {upRange && upLines.map(({ row: u, color }) => {
          const pts = u.up_mm.map((v, j) => (v === null ? null : `${x(j) + bw / 2},${44 - ((v - upRange.lo) / (upRange.hi - upRange.lo)) * 40}`)).filter(Boolean);
          return <polyline key={u.station} points={pts.join(" ")} fill="none" stroke={color} strokeWidth={1.4} vectorEffect="non-scaling-stroke" />;
        })}
      </Lane>
      <Lane title={t("vLaneGas")} value="" status={state.gas.status} cursor={cursor} h={22} />
      <Lane title={t("vLaneThermal")} value={hottest !== null ? t("vC", { v: formatNumber(hottest, { maximumFractionDigits: 1 }) }) : "—"} status={state.thermal.status} cursor={cursor} onPick={(f) => onIndex(Math.min(n - 1, Math.floor(f * n)))} h={56}
        legend={legendOf(roiLines, (r) => r.name)} empty={!thRange || rois.every((r) => r.peak_c.every((v) => v === null))}>
        {thRange && roiLines.map(({ row: r, color }) => {
          const yy = (v: number) => 52 - ((v - thRange.lo) / (thRange.hi - thRange.lo)) * 48;
          return (
            <g key={r.key}>
              {r.threshold_c !== null && <line x1={0} x2={VW} y1={yy(r.threshold_c)} y2={yy(r.threshold_c)} stroke={color} strokeDasharray="4 3" opacity={0.6} vectorEffect="non-scaling-stroke" />}
              <path d={line(r.peak_c, thRange.lo, thRange.hi, 56)} fill="none" stroke={color} strokeWidth={1.6} vectorEffect="non-scaling-stroke" />
              {r.anomalies.map((a, j) => (a > 0 ? <rect key={j} x={x(j)} y={0} width={Math.max(0.8, bw)} height={3} fill="var(--c-bad)" /> : null))}
            </g>
          );
        })}
      </Lane>
      <Lane title={t("vLaneHotspots")} value={latestOf(vrp, index) !== null ? t("vMW", { v: formatNumber(latestOf(vrp, index)!, { maximumFractionDigits: 1 }) }) : "—"} status={state.thermal.status} cursor={cursor} onPick={(f) => onIndex(Math.min(n - 1, Math.floor(f * n)))} h={36} empty={maxVrp <= 0}>
        {vrp.map((v, i) => (v ? <rect key={i} x={x(i) + bw * 0.1} y={34 - (v / maxVrp) * 30} width={Math.max(1, bw * 0.8)} height={(v / maxVrp) * 30} fill="#d97706" /> : null))}
      </Lane>
      <div className="flex justify-between gap-2 py-1.5 ps-[9.5rem] text-xs text-fg-muted max-sm:ps-0">
        <span>{formatDateTime(state.from, { dateStyle: "medium" })}</span>
        <span>{formatDateTime(state.to, { dateStyle: "medium", timeStyle: "short" })}</span>
      </div>
    </div>
  );
}

function latestOf(xs: (number | null)[], index: number): number | null {
  for (let i = Math.min(index, xs.length - 1); i >= 0; i--) if (xs[i] !== null && xs[i] !== undefined) return xs[i]!;
  return null;
}

function Lane({ title, value, note, status, cursor, onPick, h, legend, empty, children }: {
  title: string;
  value: string;
  note?: string;
  status: PartStatus;
  cursor: number;
  onPick?: (fraction: number) => void;
  h: number;
  legend?: { label: string; color: string }[];
  empty?: boolean;
  children?: ReactNode;
}) {
  const t = useTT();
  const drawn = status === "ok" && !empty && children;
  return (
    <div className="grid grid-cols-[9rem_minmax(0,1fr)] items-center gap-2 py-1.5 max-sm:grid-cols-1">
      <div className="min-w-0">
        <div className="truncate text-xs font-medium text-fg-muted">{title}</div>
        <div className="truncate text-sm font-semibold tabular-nums text-fg">{status === "ok" ? value : partText(t, status)}</div>
      </div>
      <div className="min-w-0">
        {drawn ? (
          <svg
            viewBox={`0 0 ${VW} ${h}`}
            preserveAspectRatio="none"
            aria-hidden
            className="block w-full cursor-crosshair rounded bg-surface-2/60"
            style={{ height: h }}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              onPick?.((e.clientX - r.left) / r.width);
            }}
          >
            {children}
            <line x1={cursor} x2={cursor} y1={0} y2={h} stroke="var(--c-accent)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
          </svg>
        ) : (
          <div className="flex items-center rounded border border-dashed border-line px-3 text-xs text-fg-muted" style={{ height: Math.max(22, h) }}>
            {status === "ok" ? note || t("vNoData") : partText(t, status)}
          </div>
        )}
        {drawn && legend && legend.length > 1 && (
          <div className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-fg-muted">
            {legend.map((l) => (
              <span key={l.label} className="inline-flex items-center gap-1">
                <span aria-hidden className="inline-block size-2 rounded-full" style={{ background: l.color }} />
                {l.label}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import { formatDateTime, formatNumber } from "@openkaldera/app-sdk";
import type { Forecast } from "../api/schemas";
import { useTT, type TT } from "./condition";

const METRIC_KEY = { battery_v: "metricBattery", mass_position: "metricMass", storage_pct: "metricStorage", loss_pct: "metricLoss" } as const;
export const metricText = (t: TT, f: Pick<Forecast, "metric" | "component">) => (f.metric === "mass_position" ? t("metricMassComponent", { component: f.component }) : t(METRIC_KEY[f.metric]));

const day = (iso: string) => formatDateTime(iso, { day: "numeric", month: "short" });

export function forecastSummary(t: TT, f: Forecast, where: string): string {
  const v = (x: number) => formatNumber(x, { maximumFractionDigits: 2 });
  const parts = [t("fcSummaryTrend", { metric: metricText(t, f), where, slope: formatNumber(f.slope_per_day, { maximumFractionDigits: 3, signDisplay: "exceptZero" }), unit: f.unit })];
  parts.push(f.crosses_warning_at ? t("fcSummaryWarning", { level: v(f.warning), unit: f.unit, at: day(f.crosses_warning_at) }) : t("fcSummaryNoWarning", { level: v(f.warning), unit: f.unit }));
  if (f.crosses_fault_at) parts.push(t("fcSummaryFault", { level: v(f.fault), unit: f.unit, at: day(f.crosses_fault_at) }));
  parts.push(t("fcSummaryConfidence", { pct: Math.round(f.confidence * 100) }));
  return parts.join(" ");
}

/** A condition's recent days, its trend ahead with the band it may fall in, its limits and where it crosses them. */
export function ForecastChart({ forecast: f, where, height = 200 }: { forecast: Forecast; where: string; height?: number }) {
  const t = useTT();
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(560);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((e) => {
      const w = Math.floor(e[0]?.contentRect.width ?? 0);
      if (w > 160) setW(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const H = height;
  const L = 44;
  const R = 10;
  const T = 10;
  const B = 24;
  const hist = f.history.map((p) => ({ t: Date.parse(p.t), v: p.v }));
  const proj = f.projection.map((p) => ({ t: Date.parse(p.t), v: p.v, lo: p.lo, hi: p.hi }));
  if (hist.length === 0 && proj.length === 0) return null;
  const t0 = hist[0]?.t ?? proj[0]!.t;
  const t1 = proj[proj.length - 1]?.t ?? hist[hist.length - 1]!.t;
  const now = proj[0]?.t ?? hist[hist.length - 1]!.t;
  const values = [...hist.map((p) => p.v), ...proj.flatMap((p) => [p.lo, p.hi]), f.warning, f.fault];
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  const pad = (hi - lo) * 0.08 || 1;
  lo -= pad;
  hi += pad;
  const x = (tt: number) => L + ((tt - t0) / Math.max(1, t1 - t0)) * (W - L - R);
  const y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const line = (pts: { t: number; v: number }[]) => pts.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join("");
  const band = proj.length ? `${proj.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.hi).toFixed(1)}`).join("")}${[...proj].reverse().map((p) => `L${x(p.t).toFixed(1)},${y(p.lo).toFixed(1)}`).join("")}Z` : "";
  const ticksY = [0, 0.5, 1].map((k) => lo + pad + k * (hi - lo - 2 * pad));
  const fmt = (v: number) => formatNumber(v, { maximumFractionDigits: f.unit === "V" ? 1 : 0 });
  const cross = (iso: string | null, level: number, color: string) => {
    if (!iso) return null;
    const ct = Date.parse(iso);
    if (ct > t1) return null;
    return <circle cx={x(ct)} cy={y(level)} r={4.5} fill="var(--c-surface)" stroke={color} strokeWidth={2} />;
  };
  return (
    <div ref={box} className="min-w-0">
      <svg role="img" aria-label={forecastSummary(t, f, where)} viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full">
        {ticksY.map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="var(--c-line)" strokeWidth={1} />
            <text x={L - 6} y={y(v) + 4} textAnchor="end" className="fill-fg-muted text-xs tabular-nums">{fmt(v)}</text>
          </g>
        ))}
        <path d={band} fill="var(--c-accent)" opacity={0.12} />
        <line x1={L} x2={W - R} y1={y(f.warning)} y2={y(f.warning)} stroke="var(--c-warn)" strokeWidth={1.5} strokeDasharray="6 4" />
        <line x1={L} x2={W - R} y1={y(f.fault)} y2={y(f.fault)} stroke="var(--c-bad)" strokeWidth={1.5} />
        <text x={W - R - 4} y={y(f.warning) - 4} textAnchor="end" className="fill-warn text-xs">{t("fcWarningLine", { v: fmt(f.warning), unit: f.unit })}</text>
        <text x={W - R - 4} y={y(f.fault) + 13} textAnchor="end" className="fill-bad text-xs">{t("fcFaultLine", { v: fmt(f.fault), unit: f.unit })}</text>
        <line x1={x(now)} x2={x(now)} y1={T} y2={H - B} stroke="var(--c-fg-subtle)" strokeDasharray="2 3" />
        <text x={x(now)} y={H - 8} textAnchor="middle" className="fill-fg-muted text-xs">{t("fcNow")}</text>
        <text x={L} y={H - 8} className="fill-fg-muted text-xs">{day(new Date(t0).toISOString())}</text>
        <text x={W - R} y={H - 8} textAnchor="end" className="fill-fg-muted text-xs">{day(new Date(t1).toISOString())}</text>
        <path d={line(hist)} fill="none" stroke="var(--c-accent)" strokeWidth={1.75} strokeLinejoin="round" />
        <path d={line(proj)} fill="none" stroke="var(--c-accent)" strokeWidth={1.75} strokeDasharray="5 4" />
        {cross(f.crosses_warning_at, f.warning, "var(--c-warn)")}
        {cross(f.crosses_fault_at, f.fault, "var(--c-bad)")}
      </svg>
    </div>
  );
}

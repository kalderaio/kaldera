import { useId } from "react";
import type { Metric, Sample } from "../api/schemas";
import { useTT } from "../shared/frame";
import { clock, dayText, degC, metricOf, niceTicks, timeTicks, useWidth } from "../shared/ui";

/**
 * One region's temperature over time: the measured value, its rolling baseline, the alarm threshold, and anomalous
 * frames marked. A click picks the nearest frame.
 */
export function TempChart({ samples, metric, threshold, from, to, label, height = 150, picked, onPick, z = 4 }: {
  samples: Sample[];
  metric: Metric;
  threshold: number | null;
  from: string;
  to: string;
  label: string;
  height?: number;
  picked?: string | null;
  onPick?: (s: Sample) => void;
  /** Deviations above the baseline that make a frame anomalous. */
  z?: number;
}) {
  const t = useTT();
  const clip = useId().replace(/:/g, "");
  const [ref, cw] = useWidth<HTMLDivElement>();
  const W = Math.max(260, cw || 520);
  const H = height;
  const L = 44, R = 8, T = 8, B = 20;
  const t0 = Date.parse(from), t1 = Date.parse(to);
  const vals = samples.map((s) => metricOf(s, metric));
  const base = samples.flatMap((s) => (s.baseline_c === null ? [] : [s.baseline_c]));
  const all = [...vals, ...base, ...(threshold !== null ? [threshold] : [])];
  const lo0 = all.length ? Math.min(...all) : 0, hi0 = all.length ? Math.max(...all) : 100;
  const pad = Math.max(2, (hi0 - lo0) * 0.08);
  const ticks = niceTicks(lo0 - pad, hi0 + pad, H < 120 ? 2 : 4);
  const lo = Math.min(lo0 - pad, ticks[0] ?? lo0), hi = Math.max(hi0 + pad, ticks[ticks.length - 1] ?? hi0);
  const x = (ms: number) => L + ((ms - t0) / Math.max(1, t1 - t0)) * (W - L - R);
  const y = (v: number) => T + (1 - (v - lo) / Math.max(1e-9, hi - lo)) * (H - T - B);
  const path = (pts: [number, number | null][]) => {
    let d = "", pen = false;
    for (const [ms, v] of pts) {
      if (v === null) { pen = false; continue; }
      d += `${pen ? "L" : "M"}${x(ms).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    }
    return d;
  };
  const ms = samples.map((s) => Date.parse(s.at));
  const anomalies = samples.filter((s) => s.anomalous).length;
  const last = samples[samples.length - 1];
  const summary = last
    ? t("chartLabel", { region: label, n: samples.length, latest: degC(metricOf(last, metric), 1), min: degC(Math.min(...vals), 1), max: degC(Math.max(...vals), 1), anomalies })
    : t("chartEmpty", { region: label });
  const xt = timeTicks(t0, t1, W < 400 ? 3 : 6);
  const multiDay = t1 - t0 > 36 * 3_600_000;
  const pick = (clientX: number, box: DOMRect) => {
    if (!onPick || samples.length === 0) return;
    const at = t0 + ((clientX - box.left) * (W / box.width) - L) / (W - L - R) * (t1 - t0);
    let best = 0;
    ms.forEach((m, i) => { if (Math.abs(m - at) < Math.abs(ms[best]! - at)) best = i; });
    onPick(samples[best]!);
  };
  const p = picked ? samples.find((s) => s.frame_sha256 === picked) : null;
  return (
    <div ref={ref} className="min-w-0">
      <svg role="img" aria-label={summary} viewBox={`0 0 ${W} ${H}`} width="100%" height={H} className={onPick ? "cursor-pointer" : undefined}
        onClick={(e) => pick(e.clientX, e.currentTarget.getBoundingClientRect())}>
        <defs><clipPath id={clip}><rect x={L} y={T} width={W - L - R} height={H - T - B} /></clipPath></defs>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="var(--c-line)" strokeWidth={1} />
            <text x={L - 6} y={y(v) + 4} textAnchor="end" fontSize={12} fill="var(--c-fg-muted)">{v}°</text>
          </g>
        ))}
        {xt.map((m) => (
          <text key={m} x={x(m)} y={H - 4} textAnchor="middle" fontSize={12} fill="var(--c-fg-muted)">{multiDay ? dayText(new Date(m).toISOString()) : clock(new Date(m).toISOString())}</text>
        ))}
        <g clipPath={`url(#${clip})`}>
          <path d={path(samples.map((s, i) => [ms[i]!, s.baseline_c !== null && s.spread_c !== null ? s.baseline_c + z * s.spread_c : null]))} fill="none" stroke="var(--c-fg-subtle)" strokeWidth={1} strokeDasharray="2 3" />
          <path d={path(samples.map((s, i) => [ms[i]!, s.baseline_c]))} fill="none" stroke="var(--c-fg-muted)" strokeWidth={1.5} strokeDasharray="6 4" />
          {threshold !== null && <line x1={L} x2={W - R} y1={y(threshold)} y2={y(threshold)} stroke="var(--c-bad)" strokeWidth={1.5} strokeDasharray="8 4" />}
          <path d={path(samples.map((s, i) => [ms[i]!, metricOf(s, metric)]))} fill="none" stroke="var(--th-ramp-3)" strokeWidth={2} strokeLinejoin="round" />
          {samples.map((s, i) => s.anomalous && <circle key={s.at} cx={x(ms[i]!)} cy={y(metricOf(s, metric))} r={3} fill="var(--c-warn)" stroke="var(--c-surface)" strokeWidth={1} />)}
          {p && <line x1={x(Date.parse(p.at))} x2={x(Date.parse(p.at))} y1={T} y2={H - B} stroke="var(--c-accent)" strokeWidth={1.5} />}
        </g>
        {threshold !== null && <text x={W - R - 2} y={y(threshold) - 4} textAnchor="end" fontSize={12} fill="var(--c-bad)">{t("thresholdShort", { v: degC(threshold) })}</text>}
      </svg>
    </div>
  );
}

export function ChartKey({ z = 4 }: { z?: number }) {
  const t = useTT();
  const item = (el: React.ReactNode, text: string) => <span className="inline-flex items-center gap-1.5">{el}{text}</span>;
  return (
    <p className="flex flex-wrap gap-x-[var(--d-gap)] gap-y-1 text-xs text-fg-muted">
      {item(<svg aria-hidden width="18" height="6"><line x1="0" x2="18" y1="3" y2="3" stroke="var(--th-ramp-3)" strokeWidth="2" /></svg>, t("keyMeasured"))}
      {item(<svg aria-hidden width="18" height="6"><line x1="0" x2="18" y1="3" y2="3" stroke="var(--c-fg-muted)" strokeWidth="1.5" strokeDasharray="6 4" /></svg>, t("keyBaseline"))}
      {item(<svg aria-hidden width="18" height="6"><line x1="0" x2="18" y1="3" y2="3" stroke="var(--c-fg-subtle)" strokeDasharray="2 3" /></svg>, t("keyBand", { z }))}
      {item(<svg aria-hidden width="18" height="6"><line x1="0" x2="18" y1="3" y2="3" stroke="var(--c-bad)" strokeWidth="1.5" strokeDasharray="8 4" /></svg>, t("keyThreshold"))}
      {item(<svg aria-hidden width="8" height="8"><circle cx="4" cy="4" r="3" fill="var(--c-warn)" /></svg>, t("keyAnomaly"))}
    </p>
  );
}

import { formatDateTime, formatNumber } from "@openkaldera/i18n";
import { useRecT } from "../recordings/messages";
import { fmt } from "../text";
import { chartScale, type Projection } from "./projection";

const W = 600;
const share = (f: number) => formatNumber(f, { style: "percent", maximumFractionDigits: f < 0.1 ? 1 : 0 });
const day = (t: number) => formatDateTime(t, { day: "numeric", month: "short", year: "numeric" });

/**
 * Projected use against the store's capacity: other files below, cameras stacked on them, capacity dashed. When use
 * stays far below the capacity, the axis fits the use and the capacity is a marker above the chart with the peak's
 * share of it: a linear scale keeps the stacked shares honest, which a log scale would not.
 */
export function ProjectionChart({ p, capacity, verdict, height = 140 }: { p: Projection; capacity: number; verdict: string; height?: number }) {
  const t = useRecT();
  const pts = p.points;
  const t0 = pts[0]!.t;
  const t1 = pts[pts.length - 1]!.t;
  const peak = Math.max(...pts.map((x) => x.used));
  const { top, capacityInScale, peakShare } = chartScale(peak, capacity);
  const x = (v: number) => ((v - t0) / (t1 - t0 || 1)) * W;
  const y = (v: number) => height - (Math.min(v, top) / top) * (height - 2);
  const line = (f: (q: (typeof pts)[number]) => number) => pts.map((q, i) => `${i ? "L" : "M"}${x(q.t).toFixed(1)},${y(f(q)).toFixed(1)}`).join("");
  const other = (q: (typeof pts)[number]) => Math.max(0, q.used - q.camera);
  const area = (upper: (q: (typeof pts)[number]) => number, lower: (q: (typeof pts)[number]) => number) =>
    `${line(upper)}${[...pts].reverse().map((q) => `L${x(q.t).toFixed(1)},${y(lower(q)).toFixed(1)}`).join("")}Z`;
  const ticks = [t0, (t0 + t1) / 2, t1];
  return (
    <figure className="w-full">
      <div className="mb-1 flex items-baseline justify-between gap-2 text-xs text-fg-muted">
        <span className="tabular-nums">{fmt.bytes(top)}</span>
        {capacity > 0 && !capacityInScale && peakShare !== null && (
          <span className="inline-flex items-center gap-1.5 text-fg">
            <span aria-hidden className="inline-block h-0 w-5 border-t-2 border-dashed border-bad" />
            {t("capacityAbove", { capacity: fmt.bytes(capacity), share: share(peakShare) })}
          </span>
        )}
      </div>
      <svg role="img" aria-label={t("projChart", { capacity: capacity > 0 ? fmt.bytes(capacity) : "–", verdict })} viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none" className="block w-full" style={{ height }}>
        <path d={area(other, () => 0)} fill="var(--c-fg-muted)" opacity={0.25} />
        <path d={area((q) => q.used, other)} fill="var(--c-accent)" opacity={0.6} />
        <path d={line((q) => q.used)} fill="none" stroke="var(--c-accent)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
        {capacity > 0 && capacityInScale && <line x1={0} x2={W} y1={y(capacity)} y2={y(capacity)} stroke="var(--c-bad)" strokeDasharray="6 4" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />}
        {p.fullAt !== null && <line x1={x(p.fullAt)} x2={x(p.fullAt)} y1={0} y2={height} stroke="var(--c-bad)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />}
        <line x1={0} x2={W} y1={height - 0.5} y2={height - 0.5} stroke="var(--c-line)" />
      </svg>
      <figcaption aria-hidden className="mt-1 flex justify-between text-xs text-fg-muted">
        {ticks.map((v) => (
          <span key={v}>{day(v)}</span>
        ))}
      </figcaption>
      <p aria-hidden className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted">
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-0 w-5 border-t-2 border-dashed border-bad" />
          {t("legendCapacity")}
          {capacity > 0 && ` ${fmt.bytes(capacity)}`}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-3 w-5 rounded-[2px] bg-accent/60" />
          {t("legendCameras")}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-3 w-5 rounded-[2px] bg-fg-muted/25" />
          {t("legendUsed")}
        </span>
      </p>
    </figure>
  );
}

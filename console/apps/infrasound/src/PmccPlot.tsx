import { formatDateTime, formatNumber } from "@openkaldera/i18n";
import { useT } from "@openkaldera/app-sdk";
import type { Detection } from "./api";
import { infrasoundMessages } from "./messages";
import { COMPASS, CORR_STOPS, corrColour, type WindowPoint } from "./model";
import { useWidth } from "./useWidth";

const M = { l: 56, r: 12, t: 26, b: 28 };

/** Back-azimuth against time, each window a dot coloured (and sized) by its correlation, with the vent's bearing and
 * the tolerance band; detections are marked above the plot (a triangle for an explosion, a bar for degassing). */
export function PmccPlot({
  points,
  from,
  to,
  vent,
  tolerance,
  detections,
  height = 320,
}: {
  points: WindowPoint[];
  from: number;
  to: number;
  vent: number | null;
  tolerance: number;
  detections: Detection[];
  height?: number;
}) {
  const t = useT(infrasoundMessages);
  const [ref, w] = useWidth<HTMLDivElement>(720);
  const pw = Math.max(10, w - M.l - M.r);
  const ph = height - M.t - M.b;
  const x = (ms: number) => M.l + ((ms - from) / (to - from)) * pw;
  const y = (baz: number) => M.t + (1 - baz / 360) * ph;
  const hours = (to - from) / 3600_000;
  const tickStep = hours <= 1 ? 10 * 60_000 : hours <= 6 ? 3600_000 : hours <= 24 ? 4 * 3600_000 : 24 * 3600_000;
  const ticks: number[] = [];
  for (let v = Math.ceil(from / tickStep) * tickStep; v <= to; v += tickStep) ticks.push(v);
  const every = Math.max(1, Math.ceil((ticks.length * 70) / pw));
  const fmt = (ms: number) => formatDateTime(ms, hours > 24 ? { day: "numeric", month: "short" } : { hour: "2-digit", minute: "2-digit" });
  const coherent = points.filter((p) => p.corr >= 0.6).length;
  const band = (lo: number, hi: number) => {
    const parts: [number, number][] = [];
    if (lo < 0) parts.push([lo + 360, 360], [0, hi]);
    else if (hi > 360) parts.push([lo, 360], [0, hi - 360]);
    else parts.push([lo, hi]);
    return parts;
  };
  const summary = t("pmccSummary", { n: points.length, coherent, detections: detections.length });
  return (
    <div ref={ref} className="w-full">
      {w > 0 && (
        <svg width={w} height={height} role="img" aria-label={summary} className="block">
          {vent !== null &&
            band(vent - tolerance, vent + tolerance).map(([a, b], i) => <rect key={i} x={M.l} width={pw} y={y(b)} height={y(a) - y(b)} className="fill-bad-soft" opacity={0.7} />)}
          {[0, 90, 180, 270, 360].map((b) => (
            <g key={b}>
              <line x1={M.l} x2={M.l + pw} y1={y(b)} y2={y(b)} className="stroke-line" />
              <text x={M.l - 6} y={y(b) + 4} textAnchor="end" fontSize={12} className="fill-fg-muted">
                {t(COMPASS[(b / 45) % 8]!)} {b}°
              </text>
            </g>
          ))}
          {vent !== null && <line x1={M.l} x2={M.l + pw} y1={y(vent)} y2={y(vent)} className="stroke-bad" strokeDasharray="6 4" strokeWidth={1.5} />}
          {ticks.map((v, i) =>
            i % every ? null : (
              <g key={v}>
                <line x1={x(v)} x2={x(v)} y1={M.t} y2={M.t + ph} className="stroke-line" strokeDasharray="2 4" />
                <text x={x(v)} y={height - 8} textAnchor="middle" fontSize={12} className="fill-fg-muted">
                  {fmt(v)}
                </text>
              </g>
            ),
          )}
          <g>
            {points.map((p, i) => (
              <circle key={i} cx={x(p.t)} cy={y(p.baz)} r={1.5 + 2.5 * Math.max(0, p.corr)} fill={corrColour(p.corr)} fillOpacity={0.35 + 0.6 * Math.max(0, p.corr)} />
            ))}
          </g>
          {detections.map((d) => {
            const at = Date.parse(d.onset);
            if (at < from || at > to) return null;
            const label = t(d.kind === "explosion" ? "markExplosion" : "markDegassing", { time: formatDateTime(at, { hour: "2-digit", minute: "2-digit" }), pa: formatNumber(d.reduced_pa, { maximumFractionDigits: 1 }) });
            return d.kind === "explosion" ? (
              <path key={d.id} d={`M${x(at) - 5} ${M.t - 14} L${x(at) + 5} ${M.t - 14} L${x(at)} ${M.t - 4} Z`} className="fill-bad">
                <title>{label}</title>
              </path>
            ) : (
              <rect key={d.id} x={x(at)} y={M.t - 12} width={Math.max(3, x(at + d.duration_s * 1000) - x(at))} height={6} className="fill-warn">
                <title>{label}</title>
              </rect>
            );
          })}
          <rect x={M.l} y={M.t} width={pw} height={ph} fill="none" className="stroke-line" />
        </svg>
      )}
    </div>
  );
}

/** What the colours and marks mean, for under the plot. */
export function CorrLegend() {
  const t = useT(infrasoundMessages);
  const grad = `linear-gradient(to right, ${CORR_STOPS.map(([v, c]) => `${c} ${v * 100}%`).join(", ")})`;
  return (
    <div className="flex flex-wrap items-center gap-x-[var(--d-gap)] gap-y-1">
      <span className="flex items-center gap-2">
        {t("legendCorrelation")}
        <span>0</span>
        <span aria-hidden className="inline-block h-2.5 w-28 rounded-sm" style={{ background: grad }} />
        <span>1</span>
      </span>
      <span className="flex items-center gap-1.5">
        <span aria-hidden className="inline-block h-0 w-5 border-t-2 border-dashed border-bad" />
        {t("legendVent")}
      </span>
      <span className="flex items-center gap-1.5">
        <svg aria-hidden width={10} height={10}>
          <path d="M0 0 L10 0 L5 10 Z" className="fill-bad" />
        </svg>
        {t("kind_explosion")}
      </span>
      <span className="flex items-center gap-1.5">
        <span aria-hidden className="inline-block h-1.5 w-5 bg-warn" />
        {t("kind_degassing")}
      </span>
    </div>
  );
}

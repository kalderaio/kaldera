/** Size statistics as SVG: the frequency–magnitude distribution, the b-value over time, and cumulative release by type. */
import { formatNumber } from "@openkaldera/app-sdk";
import { localParts } from "../shared/time";
import { niceMax, useWidth } from "./charts";
import { logTicks, magnitudeTicks, type FmdData, type TypeLine } from "./statsData";

const pad2 = (n: number) => String(n).padStart(2, "0");
const compact = (v: number) => formatNumber(v, { notation: "compact", maximumFractionDigits: 1 });

function timeTicks(t0: number, t1: number, tz: string, width: number): { t: number; label: string }[] {
  const n = Math.max(2, Math.min(8, Math.floor(width / 90)));
  const long = t1 - t0 > 2 * 86_400_000;
  return Array.from({ length: n }, (_, i) => {
    const t = t0 + ((t1 - t0) * i) / (n - 1);
    const p = localParts(t, tz);
    return { t, label: long ? `${pad2(p.d)}/${pad2(p.mo)}` : `${pad2(p.h)}:${pad2(p.mi)}` };
  });
}

export function FmdChart({ label, data, colors, mcLabel, xLabel, yLabel, height = 260 }: { label: string; data: FmdData; colors: { bar: string; point: string; fit: string; mc: string }; mcLabel: string; xLabel: string; yLabel: string; height?: number }) {
  const [ref, W] = useWidth();
  const left = 48;
  const right = 12;
  const top = 22;
  const bottom = 34;
  const w = W - left - right;
  const h = height - top - bottom;
  const span = Math.max(0.1, data.xMax - data.xMin);
  const x = (m: number) => left + ((m - data.xMin) / span) * w;
  const logMax = Math.log10(data.yMax);
  // The axis starts just below one event, so a bin of one still shows.
  const logMin = -0.2;
  const y = (n: number) => top + h * (1 - (Math.log10(Math.max(n, 10 ** logMin)) - logMin) / (logMax - logMin));
  const bw = (0.1 / span) * w;
  const fit = data.fit.map((p, i) => `${i ? "L" : "M"}${x(p.m + 0.05).toFixed(1)},${y(p.n).toFixed(1)}`).join("");
  return (
    <div ref={ref} className="w-full">
      <svg role="img" aria-label={label} width={W} height={height} className="block overflow-visible">
        {logTicks(data.yMax).map((v) => (
          <g key={v}>
            <line x1={left} x2={W - right} y1={y(v)} y2={y(v)} className="stroke-line" strokeWidth={1} />
            <text x={left - 6} y={y(v)} textAnchor="end" dominantBaseline="middle" className="fill-fg-subtle text-xs tabular-nums">{compact(v)}</text>
          </g>
        ))}
        {data.bins.map((b) =>
          b.count > 0 ? (
            <rect key={b.m} x={x(b.m) + bw * 0.1} y={y(b.count)} width={Math.max(1, bw * 0.8)} height={Math.max(1, top + h - y(b.count))} fill={colors.bar} opacity={0.75}>
              <title>{`M ${formatNumber(b.m, { minimumFractionDigits: 1 })}: ${b.count} · ≥ ${b.cumulative}`}</title>
            </rect>
          ) : null,
        )}
        {fit && <path d={fit} fill="none" stroke={colors.fit} strokeWidth={2} strokeDasharray="6 3" />}
        {data.bins.map((b) => (b.cumulative > 0 ? <circle key={b.m} cx={x(b.m + 0.05)} cy={y(b.cumulative)} r={2.6} fill={colors.point} /> : null))}
        {data.mc != null && (
          <g>
            <line x1={x(data.mc)} x2={x(data.mc)} y1={top} y2={top + h} stroke={colors.mc} strokeWidth={1.5} strokeDasharray="3 3" />
            <text x={x(data.mc) > W - right - 60 ? x(data.mc) - 4 : x(data.mc) + 4} y={top + 10} textAnchor={x(data.mc) > W - right - 60 ? "end" : "start"} className="text-xs font-semibold" fill={colors.mc}>{mcLabel}</text>
          </g>
        )}
        {magnitudeTicks(data.xMin, data.xMax).map((m) => (
          <text key={m} x={x(m)} y={top + h + 14} textAnchor="middle" className="fill-fg-muted text-xs tabular-nums">{formatNumber(m, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}</text>
        ))}
        <text x={left + w / 2} y={height - 2} textAnchor="middle" className="fill-fg-muted text-xs">{xLabel}</text>
        <text x={4} y={10} className="fill-fg-muted text-xs">{yLabel}</text>
      </svg>
    </div>
  );
}

export type BPoint = { t: number; b: number; u: number; mc: number; n: number; title: string };

export function BValueChart({ label, points, tz, colors, height = 220 }: { label: string; points: BPoint[]; tz: string; colors: { line: string; band: string; mc: string }; height?: number }) {
  const [ref, W] = useWidth();
  const left = 40;
  const right = 40;
  const top = 10;
  const bottom = 22;
  const w = W - left - right;
  const h = height - top - bottom;
  const t0 = points[0]?.t ?? 0;
  const t1 = points[points.length - 1]?.t ?? 1;
  const x = (t: number) => left + (t1 > t0 ? ((t - t0) / (t1 - t0)) * w : w / 2);
  const lo = Math.floor(Math.min(...points.map((p) => p.b - p.u)) * 10) / 10 - 0.1;
  const hi = Math.ceil(Math.max(...points.map((p) => p.b + p.u)) * 10) / 10 + 0.1;
  const y = (v: number) => top + h * (1 - (v - lo) / Math.max(0.1, hi - lo));
  const mcLo = Math.floor(Math.min(...points.map((p) => p.mc)) * 10) / 10 - 0.1;
  const mcHi = Math.ceil(Math.max(...points.map((p) => p.mc)) * 10) / 10 + 0.1;
  const yMc = (v: number) => top + h * (1 - (v - mcLo) / Math.max(0.1, mcHi - mcLo));
  const line = points.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.b).toFixed(1)}`).join("");
  const band = [...points.map((p) => `${x(p.t).toFixed(1)},${y(p.b + p.u).toFixed(1)}`), ...[...points].reverse().map((p) => `${x(p.t).toFixed(1)},${y(p.b - p.u).toFixed(1)}`)].join(" ");
  const mcLine = points.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${yMc(p.mc).toFixed(1)}`).join("");
  const yTicks = steps(lo, hi);
  const mcTicks = steps(mcLo, mcHi);
  return (
    <div ref={ref} className="w-full">
      <svg role="img" aria-label={label} width={W} height={height} className="block overflow-visible">
        {yTicks.map((v) => (
          <g key={v}>
            <line x1={left} x2={W - right} y1={y(v)} y2={y(v)} className="stroke-line" strokeWidth={1} />
            <text x={left - 6} y={y(v)} textAnchor="end" dominantBaseline="middle" className="fill-fg-subtle text-xs tabular-nums">{formatNumber(v, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}</text>
          </g>
        ))}
        {mcTicks.map((v) => (
          <text key={v} x={W - right + 6} y={yMc(v)} dominantBaseline="middle" className="text-xs tabular-nums" fill={colors.mc}>{formatNumber(v, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}</text>
        ))}
        <polygon points={band} fill={colors.band} opacity={0.25} />
        <path d={mcLine} fill="none" stroke={colors.mc} strokeWidth={1.25} strokeDasharray="4 3" />
        <path d={line} fill="none" stroke={colors.line} strokeWidth={2} strokeLinejoin="round" />
        {points.map((p) => (
          <circle key={p.t} cx={x(p.t)} cy={y(p.b)} r={points.length > 60 ? 1.5 : 2.5} fill={colors.line}>
            <title>{p.title}</title>
          </circle>
        ))}
        {timeTicks(t0, t1, tz, w).map((k) => (
          <text key={k.t} x={x(k.t)} y={height - 4} textAnchor="middle" className="fill-fg-muted text-xs">{k.label}</text>
        ))}
      </svg>
    </div>
  );
}

export function CumulativeChart({ label, times, lines, tz, log, unit, height = 220 }: { label: string; times: number[]; lines: TypeLine[]; tz: string; log: boolean; unit: string; height?: number }) {
  const [ref, W] = useWidth();
  const left = 52;
  const right = 12;
  const top = 22;
  const bottom = 22;
  const w = W - left - right;
  const h = height - top - bottom;
  const t0 = times[0] ?? 0;
  const t1 = times[times.length - 1] ?? 1;
  const x = (t: number) => left + (t1 > t0 ? ((t - t0) / (t1 - t0)) * w : w / 2);
  const all = lines.flatMap((l) => l.values).filter((v) => v > 0);
  const max = log ? Math.max(1, ...all) : niceMax(Math.max(1, ...all));
  const lmax = Math.ceil(Math.log10(max));
  const lmin = Math.min(lmax - 1, Math.floor(Math.log10(Math.max(1e-12, Math.min(...all, max)))));
  const y = log
    ? (v: number) => top + h * (1 - (Math.log10(Math.max(v, 10 ** lmin)) - lmin) / Math.max(1, lmax - lmin))
    : (v: number) => top + h * (1 - v / max);
  const ticks = log ? Array.from({ length: lmax - lmin + 1 }, (_, i) => 10 ** (lmin + i)).filter((_, i, a) => a.length <= 6 || i % Math.ceil(a.length / 6) === 0) : [0, 0.25, 0.5, 0.75, 1].map((f) => max * f);
  return (
    <div ref={ref} className="w-full">
      <svg role="img" aria-label={label} width={W} height={height} className="block overflow-visible">
        {ticks.map((v) => (
          <g key={v}>
            <line x1={left} x2={W - right} y1={y(v)} y2={y(v)} className="stroke-line" strokeWidth={1} />
            <text x={left - 6} y={y(v)} textAnchor="end" dominantBaseline="middle" className="fill-fg-subtle text-xs tabular-nums">{log ? `10${superscript(Math.round(Math.log10(v)))}` : compact(v)}</text>
          </g>
        ))}
        <text x={4} y={10} className="fill-fg-muted text-xs">{unit}</text>
        {lines.map((l) => (
          <path
            key={l.key}
            d={l.values.map((v, i) => `${i ? "L" : "M"}${x(times[i] ?? t0).toFixed(1)},${y(v).toFixed(1)}`).join("")}
            fill="none"
            stroke={l.color}
            strokeWidth={2}
            strokeLinejoin="round"
          >
            <title>{`${l.key} · ${l.label}: ${compact(l.values[l.values.length - 1] ?? 0)} ${unit}`}</title>
          </path>
        ))}
        {timeTicks(t0, t1, tz, w).map((k) => (
          <text key={k.t} x={x(k.t)} y={height - 4} textAnchor="middle" className="fill-fg-muted text-xs">{k.label}</text>
        ))}
      </svg>
    </div>
  );
}

/** Round ticks between lo and hi: every 0.1, 0.2 or 0.5, at most six. */
function steps(lo: number, hi: number): number[] {
  const step = [0.1, 0.2, 0.5, 1].find((s) => (hi - lo) / s <= 6) ?? 1;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + 1e-9; v += step) out.push(Math.round(v * 10) / 10);
  return out;
}

const SUP = "⁰¹²³⁴⁵⁶⁷⁸⁹";
function superscript(n: number): string {
  return (n < 0 ? "⁻" : "") + String(Math.abs(n)).split("").map((d) => SUP[Number(d)]).join("");
}

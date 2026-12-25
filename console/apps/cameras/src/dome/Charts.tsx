import { formatDateTime, formatNumber } from "@openkaldera/i18n";
import { useT } from "@openkaldera/app-sdk";
import type { Counts, Profile } from "./api";
import { domeMessages } from "./messages";
import { ticks } from "./model";
import { useWidth } from "./useWidth";

const M = { l: 56, r: 10, t: 8, b: 24 };
const compact = (v: number) => formatNumber(v, { notation: "compact", maximumFractionDigits: 1 });

function timeTicks(from: number, to: number, pw: number) {
  const hours = (to - from) / 3_600_000;
  const step = hours <= 24 ? 4 * 3_600_000 : hours <= 24 * 7 ? 24 * 3_600_000 : 5 * 24 * 3_600_000;
  const out: number[] = [];
  for (let v = Math.ceil(from / step) * step; v <= to; v += step) out.push(v);
  const every = Math.max(1, Math.ceil((out.length * 72) / pw));
  const fmt = (ms: number) => formatDateTime(ms, hours > 24 ? { day: "numeric", month: "short" } : { hour: "2-digit", minute: "2-digit" });
  return out.filter((_, i) => i % every === 0).map((v) => ({ v, label: fmt(v) }));
}

/** Volume change since the range's first profile above the dome's height, on one time axis; faint points are poor profiles. */
export function VolumeChart({ profiles, from, to }: { profiles: Profile[]; from: number; to: number }) {
  const t = useT(domeMessages);
  const [ref, w] = useWidth<HTMLDivElement>(560);
  const panel = 120;
  const gap = 18;
  const height = M.t + panel + gap + panel + M.b;
  const pw = Math.max(10, w - M.l - M.r);
  const x = (ms: number) => M.l + ((ms - from) / (to - from)) * pw;
  const pts = profiles.map((p) => ({ t: Date.parse(p.time), v: p.volume_change_m3, h: p.height_m, q: p.quality }));
  const range = (vals: number[], zero: boolean) => {
    let lo = Math.min(...vals, zero ? 0 : Infinity);
    let hi = Math.max(...vals, zero ? 0 : -Infinity);
    if (!Number.isFinite(lo)) [lo, hi] = [0, 1];
    if (hi - lo < 1e-9) [lo, hi] = [lo - 1, hi + 1];
    return [lo, hi] as const;
  };
  const [vlo, vhi] = range(pts.map((p) => p.v), true);
  const [hlo, hhi] = range(pts.map((p) => p.h), false);
  const top = M.t;
  const bottom = M.t + panel + gap;
  const yv = (v: number) => top + (1 - (v - vlo) / (vhi - vlo)) * panel;
  const yh = (v: number) => bottom + (1 - (v - hlo) / (hhi - hlo)) * panel;
  const path = (y: (v: number) => number, k: "v" | "h") => pts.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p[k]).toFixed(1)}`).join("");
  const tt = timeTicks(from, to, pw);
  const axis = (y: (v: number) => number, lo: number, hi: number, unit: string) =>
    ticks(lo, hi, 3).map((v) => (
      <g key={`${unit}${v}`}>
        <line x1={M.l} x2={M.l + pw} y1={y(v)} y2={y(v)} className={v === 0 && unit === "v" ? "stroke-fg-subtle" : "stroke-line"} />
        <text x={M.l - 6} y={y(v) + 4} textAnchor="end" fontSize={12} className="fill-fg-muted">
          {compact(v)}
        </text>
      </g>
    ));
  return (
    <div ref={ref} className="w-full">
      {w > 0 && (
        <svg width={w} height={height} className="block">
          <g role="img" aria-label={t("chartVolume", { n: pts.length, lo: compact(Math.min(...pts.map((p) => p.v), 0)), hi: compact(Math.max(...pts.map((p) => p.v), 0)) })}>
            {axis(yv, vlo, vhi, "v")}
            <text x={M.l + 4} y={top + 12} fontSize={12} className="fill-fg-muted">
              {t("axisVolume")}
            </text>
            <path d={path(yv, "v")} fill="none" className="stroke-accent" strokeWidth={2} strokeLinejoin="round" />
            {pts.map((p, i) => (
              <circle key={i} cx={x(p.t)} cy={yv(p.v)} r={2.5} className="fill-accent" fillOpacity={0.25 + 0.75 * p.q} />
            ))}
          </g>
          <g role="img" aria-label={t("chartHeight", { n: pts.length, lo: compact(pts.length ? hlo : 0), hi: compact(pts.length ? hhi : 0) })}>
            {axis(yh, hlo, hhi, "h")}
            <text x={M.l + 4} y={bottom + 12} fontSize={12} className="fill-fg-muted">
              {t("axisHeight")}
            </text>
            <path d={path(yh, "h")} fill="none" className="stroke-warn" strokeWidth={2} strokeLinejoin="round" />
          </g>
          {tt.map(({ v, label }) => (
            <text key={v} x={x(v)} y={height - 6} textAnchor="middle" fontSize={12} className="fill-fg-muted">
              {label}
            </text>
          ))}
        </svg>
      )}
    </div>
  );
}

/** Hourly pairs: stills with rockfall (the part matched to an event darker) beside the catalogue's rockfall events. */
export function CountsChart({ counts, height = 180 }: { counts: Counts; height?: number }) {
  const t = useT(domeMessages);
  const [ref, w] = useWidth<HTMLDivElement>(560);
  const n = counts.t.length;
  const pw = Math.max(10, w - M.l - M.r);
  const ph = height - M.t - M.b;
  const seis = counts.seismic;
  const max = Math.max(1, ...counts.rockfall, ...(seis ?? []));
  const slot = pw / Math.max(1, n);
  const bw = Math.max(1, Math.min(10, (slot - 2) / 2));
  const y = (v: number) => M.t + (1 - v / max) * ph;
  const from = counts.t[0] ?? 0;
  const to = from + n * counts.bin_s * 1000;
  const x = (ms: number) => M.l + ((ms - from) / Math.max(1, to - from)) * pw;
  const sum = (a: number[] | null) => (a ?? []).reduce((s, v) => s + v, 0);
  return (
    <div ref={ref} className="w-full">
      {w > 0 && (
        <svg width={w} height={height} role="img" aria-label={t("countsSummary", { camera: sum(counts.rockfall), seismic: seis ? sum(seis) : "—", hours: n })} className="block">
          {ticks(0, max, 3).map((v) => (
            <g key={v}>
              <line x1={M.l} x2={M.l + pw} y1={y(v)} y2={y(v)} className="stroke-line" />
              <text x={M.l - 6} y={y(v) + 4} textAnchor="end" fontSize={12} className="fill-fg-muted">
                {formatNumber(v)}
              </text>
            </g>
          ))}
          {counts.t.map((ms, i) => {
            const cx = M.l + i * slot + slot / 2;
            const c = counts.rockfall[i] ?? 0;
            const l = counts.linked[i] ?? 0;
            const s = seis?.[i] ?? 0;
            return (
              <g key={ms}>
                {c > 0 && <rect x={cx - bw} y={y(c)} width={bw} height={y(0) - y(c)} className="fill-warn" fillOpacity={0.45} />}
                {l > 0 && <rect x={cx - bw} y={y(l)} width={bw} height={y(0) - y(l)} className="fill-warn" />}
                {s > 0 && <rect x={cx} y={y(s)} width={bw} height={y(0) - y(s)} className="fill-accent" />}
              </g>
            );
          })}
          {timeTicks(from, to, pw).map(({ v, label }) => (
            <text key={v} x={x(v)} y={height - 6} textAnchor="middle" fontSize={12} className="fill-fg-muted">
              {label}
            </text>
          ))}
        </svg>
      )}
    </div>
  );
}

export function CountsLegend({ seismic }: { seismic: boolean }) {
  const t = useT(domeMessages);
  const sw = "inline-block size-3 rounded-sm";
  return (
    <ul className="flex flex-wrap gap-x-[var(--d-gap)] gap-y-1 text-xs text-fg-muted">
      <li className="inline-flex items-center gap-1.5">
        <span aria-hidden className={`${sw} bg-warn/45`} />
        {t("countsCamera")}
      </li>
      <li className="inline-flex items-center gap-1.5">
        <span aria-hidden className={`${sw} bg-warn`} />
        {t("countsLinked")}
      </li>
      {seismic && (
        <li className="inline-flex items-center gap-1.5">
          <span aria-hidden className={`${sw} bg-accent`} />
          {t("countsSeismic")}
        </li>
      )}
    </ul>
  );
}

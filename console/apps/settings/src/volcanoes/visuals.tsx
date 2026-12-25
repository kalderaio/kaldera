/** Drawings of a volcano's physical settings: the velocity model as a depth profile, and spectral bands on a
 * frequency axis. Both draw at their container's width, so text keeps its size. */
import { useEffect, useRef, useState } from "react";
import { useT } from "@openkaldera/app-sdk";
import type { Band, Layer } from "../api/volcanoSettings";
import { settingsMessages } from "../messages";

function useWidth(initial: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(initial);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((e) => {
      const x = Math.floor(e[0]?.contentRect.width ?? 0);
      if (x > 120) setW(x);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/** Vp (solid) and Vs (dashed) against depth, layer by layer, with sea level, the summit and the deepest search. */
export function VelocityProfile({ layers, summitKm, maxDepthKm, label }: { layers: Layer[]; summitKm: number; maxDepthKm: number; label: string }) {
  const t = useT(settingsMessages);
  const [ref, W] = useWidth(320);
  const H = 300;
  const L = 44;
  const R = 12;
  const T = 10;
  const B = 28;
  const sorted = [...layers].filter((l) => Number.isFinite(l.top_km) && l.vp_km_s > 0).sort((a, b) => a.top_km - b.top_km);
  const top = Math.min(-summitKm, sorted[0]?.top_km ?? 0);
  const bottom = Math.max(maxDepthKm, (sorted.at(-1)?.top_km ?? 0) + 2);
  const vmax = Math.max(1, ...sorted.map((l) => l.vp_km_s)) * 1.12;
  const x = (v: number) => L + (v / vmax) * (W - L - R);
  const y = (d: number) => T + ((d - top) / (bottom - top)) * (H - T - B);
  const steps = (f: (l: Layer) => number) =>
    sorted
      .map((l, i) => {
        const y0 = y(Math.max(l.top_km, top));
        const y1 = y(sorted[i + 1]?.top_km ?? bottom);
        return `${i ? "L" : "M"}${x(f(l))},${y0} L${x(f(l))},${y1}`;
      })
      .join(" ");
  const ticks: number[] = [];
  const step = bottom - top > 20 ? 5 : bottom - top > 8 ? 2 : 1;
  for (let d = Math.ceil(top / step) * step; d <= bottom; d += step) ticks.push(d);
  const vticks = Array.from({ length: Math.floor(vmax) + 1 }, (_, i) => i).filter((v) => v % (vmax > 8 ? 2 : 1) === 0);
  return (
    <div ref={ref} className="min-w-0">
      <p className="mb-1 text-xs text-fg-muted">{t("profileAxes")}</p>
      <svg role="img" aria-label={label} width={W} height={H} className="block text-fg-muted">
        {sorted.map((l, i) => (
          <rect key={i} x={L} width={W - L - R} y={y(Math.max(l.top_km, top))} height={Math.max(0, y(sorted[i + 1]?.top_km ?? bottom) - y(Math.max(l.top_km, top)))} fill={i % 2 ? "var(--c-surface-2)" : "transparent"} />
        ))}
        {ticks.map((d) => (
          <g key={d}>
            <line x1={L - 4} x2={L} y1={y(d)} y2={y(d)} stroke="currentColor" />
            <text x={L - 6} y={y(d) + 4} textAnchor="end" fontSize={12} fill="currentColor">
              {d}
            </text>
          </g>
        ))}
        {vticks.map((v) => (
          <text key={v} x={x(v)} y={H - 10} textAnchor="middle" fontSize={12} fill="currentColor">
            {v}
          </text>
        ))}
        <line x1={L} x2={W - R} y1={y(0)} y2={y(0)} stroke="var(--c-info)" strokeDasharray="4 3" />
        <text x={W - R} y={y(0) - 4} textAnchor="end" fontSize={12} fill="var(--c-info)">
          {t("seaLevelLine")}
        </text>
        {maxDepthKm > 0 && (
          <>
            <line x1={L} x2={W - R} y1={y(maxDepthKm)} y2={y(maxDepthKm)} stroke="var(--c-warn)" strokeDasharray="2 3" />
            <text x={W - R} y={y(maxDepthKm) - 4} textAnchor="end" fontSize={12} fill="var(--c-warn)">
              {t("searchFloor", { depth: maxDepthKm })}
            </text>
          </>
        )}
        <path d={steps((l) => l.vp_km_s)} fill="none" stroke="var(--c-accent)" strokeWidth={2.5} />
        <path d={steps((l) => l.vp_km_s / (l.vp_vs || 1.73))} fill="none" stroke="var(--c-accent)" strokeWidth={1.5} strokeDasharray="5 3" />
        <line x1={L} x2={L} y1={T} y2={H - B} stroke="currentColor" />
      </svg>
      <div className="mt-1 flex gap-4 text-xs text-fg-muted">
        <span className="flex items-center gap-1">
          <span aria-hidden className="inline-block h-0.5 w-5 bg-accent" />
          {t("legendVp")}
        </span>
        <span className="flex items-center gap-1">
          <span aria-hidden className="inline-block w-5 border-t-2 border-dashed border-accent" />
          {t("legendVs")}
        </span>
      </div>
    </div>
  );
}

export type BandRow = { label: string; bands: { band: Band; tone: string; name: string }[] };

/** Bands on a logarithmic frequency axis, one row each (SSAM, frequency index, DSAR); a Nyquist line if known. */
export function BandAxis({ rows, label, nyquist }: { rows: BandRow[]; label: string; nyquist?: number }) {
  const [ref, W] = useWidth(600);
  const LBL = Math.min(110, Math.round(W * 0.22));
  const ROW = 26;
  const H = rows.length * ROW + 30;
  const all = rows.flatMap((r) => r.bands.flatMap((b) => b.band)).filter((v) => v > 0);
  const lo = Math.min(0.1, ...all) * 0.9;
  const hi = Math.max(50, ...all) * 1.1;
  const x = (f: number) => LBL + ((Math.log10(f) - Math.log10(lo)) / (Math.log10(hi) - Math.log10(lo))) * (W - LBL - 8);
  const ticks = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100].filter((f) => f >= lo && f <= hi);
  return (
    <div ref={ref} className="min-w-0">
      <svg role="img" aria-label={label} width={W} height={H} className="block text-fg-muted">
        {ticks.map((f) => (
          <g key={f}>
            <line x1={x(f)} x2={x(f)} y1={4} y2={H - 22} stroke="var(--c-line)" />
            <text x={x(f)} y={H - 6} textAnchor="middle" fontSize={12} fill="currentColor">
              {f}
            </text>
          </g>
        ))}
        {rows.map((r, i) => (
          <g key={r.label}>
            <text x={0} y={8 + i * ROW + 14} fontSize={12} fill="var(--c-fg)">
              {r.label}
            </text>
            {r.bands.map((b, j) => (
              <rect key={j} x={x(b.band[0])} y={8 + i * ROW + 2} width={Math.max(1, x(b.band[1]) - x(b.band[0]))} height={ROW - 8} rx={2} fill={b.tone}>
                <title>{`${b.name}: ${b.band[0].toPrecision(3)}–${b.band[1].toPrecision(3)} Hz`}</title>
              </rect>
            ))}
          </g>
        ))}
        {nyquist && nyquist < hi && <line x1={x(nyquist)} x2={x(nyquist)} y1={2} y2={H - 22} stroke="var(--c-bad)" strokeDasharray="3 2" />}
      </svg>
    </div>
  );
}

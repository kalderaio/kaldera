/** A small PSD against the noise models: the band between NLNM and NHNM shaded, the median (or the open hour) drawn. */
import type { NoiseGrid } from "@openkaldera/sdk";
import { gridPath, logX } from "./plot";

export const MINI_RANGE: [number, number] = [0.05, 100];
const DB: [number, number] = [-200, -70];

export type Tone = "ok" | "warn" | "bad" | "muted";
const STROKE: Record<Tone, string> = { ok: "var(--c-accent)", warn: "var(--c-warn)", bad: "var(--c-bad)", muted: "var(--c-fg-muted)" };

export function MiniPsd({ periods, nlnm, nhnm, curve, dashed, tone, width, height, label }: { periods: number[]; nlnm: NoiseGrid; nhnm: NoiseGrid; curve: NoiseGrid | null; dashed?: boolean; tone: Tone; width: number; height: number; label: string }) {
  const X = logX(MINI_RANGE, 1, width - 2);
  const y = (v: number) => 1 + ((DB[1] - Math.min(DB[1], Math.max(DB[0], v))) / (DB[1] - DB[0])) * (height - 2);
  const lo = gridPath(periods, nlnm, X.x, y, MINI_RANGE);
  const hi = gridPath(periods, nhnm, X.x, y, MINI_RANGE);
  // The band: along the NHNM, then back along the NLNM.
  const back = periods
    .map((p, i) => [p, nlnm[i]] as const)
    .filter(([p, v]) => v !== null && p >= MINI_RANGE[0] && p <= MINI_RANGE[1])
    .reverse()
    .map(([p, v]) => `L${X.x(p).toFixed(1)},${y(v!).toFixed(1)}`)
    .join("");
  return (
    <svg role="img" aria-label={label} width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="block h-auto w-full">
      <rect x={0.5} y={0.5} width={width - 1} height={height - 1} fill="none" stroke="var(--c-line)" />
      {[0.1, 1, 10].map((p) => (
        <line key={p} x1={X.x(p)} x2={X.x(p)} y1={1} y2={height - 1} stroke="var(--c-line)" strokeOpacity={0.6} />
      ))}
      {hi && back && <path d={`${hi}${back}Z`} fill="var(--c-fg-muted)" fillOpacity={0.12} />}
      <path d={lo} fill="none" stroke="var(--c-fg-muted)" strokeWidth={1} />
      <path d={hi} fill="none" stroke="var(--c-fg-muted)" strokeWidth={1} />
      {curve && <path d={gridPath(periods, curve, X.x, y, MINI_RANGE)} fill="none" stroke={STROKE[tone]} strokeWidth={2} strokeDasharray={dashed ? "4 2" : undefined} strokeLinejoin="round" />}
    </svg>
  );
}

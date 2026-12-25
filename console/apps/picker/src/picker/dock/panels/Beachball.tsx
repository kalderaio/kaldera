/**
 * A lower-hemisphere beachball: the compressional quadrants of the best double couple shaded, its nodal planes, the
 * planes of the acceptable set as a faint fan (the uncertainty), the first motions (filled up, open down, ringed
 * when the mechanism disagrees) and the P and T axes.
 */
import { useEffect, useRef, type RefObject } from "react";
import { nodalCurve, projectLower, radiationP, unprojectLower, type FocalResult, type Mechanism } from "@openkaldera/wavecharts";
import type { MotionRow } from "../../tools/firstMotion";

const R = 100;

const toSvg = (p: { x: number; y: number }) => `${(R + p.x * R).toFixed(1)},${(R - p.y * R).toFixed(1)}`;
const curve = (m: Mechanism) => `M${nodalCurve(m).map(toSvg).join("L")}`;

function useShading(canvas: RefObject<HTMLCanvasElement | null>, m: Mechanism | null) {
  useEffect(() => {
    const c = canvas.current;
    const g = c?.getContext?.("2d");
    if (!c || !g) return;
    const n = c.width;
    const img = g.createImageData(n, n);
    const css = getComputedStyle(c);
    const rgb = (v: string, d: [number, number, number]) => {
      const m2 = /rgb\w*\((\d+)[ ,]+(\d+)[ ,]+(\d+)/.exec(v);
      return m2 ? [Number(m2[1]), Number(m2[2]), Number(m2[3])] : d;
    };
    const fill = rgb(css.color, [37, 99, 235]);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const q = unprojectLower((2 * (i + 0.5)) / n - 1, 1 - (2 * (j + 0.5)) / n);
        if (!q || !m) continue;
        const k = 4 * (j * n + i);
        if (radiationP(m, q.azimuth, q.takeoff) > 0) {
          img.data[k] = fill[0]!;
          img.data[k + 1] = fill[1]!;
          img.data[k + 2] = fill[2]!;
          img.data[k + 3] = 150;
        }
      }
    }
    g.putImageData(img, 0, 0);
  }, [canvas, m]);
}

export function Beachball({ result, motions, label, upLabel, downLabel }: { result: FocalResult | null; motions: MotionRow[]; label: string; upLabel: string; downLabel: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useShading(canvas, result?.best ?? null);
  const wrong = new Set(result?.wrong ?? []);
  return (
    <figure className="relative mx-auto aspect-square w-full max-w-[200px]" aria-label={label} role="img">
      <canvas ref={canvas} width={200} height={200} className="absolute inset-0 size-full rounded-full text-accent" aria-hidden />
      <svg viewBox={`-6 -6 ${2 * R + 12} ${2 * R + 12}`} className="absolute inset-0 size-full overflow-visible" aria-hidden>
        <circle cx={R} cy={R} r={R} fill="none" stroke="var(--c-fg)" strokeWidth={1.5} />
        <text x={R} y={-1} fontSize={12} textAnchor="middle" fill="var(--c-fg-muted)">N</text>
        {result?.accepted.map((m, i) => (
          <g key={i} stroke="var(--c-fg)" strokeOpacity={0.07} fill="none">
            <path d={curve(m)} />
          </g>
        ))}
        {result && (
          <g stroke="var(--c-fg)" strokeWidth={1.75} fill="none">
            <path d={curve(result.best)} />
            <path d={curve(result.auxiliary)} />
          </g>
        )}
        {result &&
          ([["P", result.pAxis], ["T", result.tAxis]] as const).map(([name, ax]) => {
            const p = projectLower(ax.trend, 90 - ax.plunge);
            return (
              <text key={name} x={R + p.x * R} y={R - p.y * R + 4} fontSize={13} fontWeight={700} textAnchor="middle" fill="var(--c-fg)" stroke="var(--c-surface)" strokeWidth={3} paintOrder="stroke">
                {name}
              </text>
            );
          })}
        {motions.map((f) => {
          const p = projectLower(f.azimuth, f.takeoff);
          const cx = R + p.x * R;
          const cy = R - p.y * R;
          return (
            <g key={f.id}>
              <title>{`${f.sid.replace(/^FDSN:/, "")} ${f.polarity > 0 ? upLabel : downLabel}`}</title>
              {wrong.has(f.id) && <circle cx={cx} cy={cy} r={7.5} fill="none" stroke="var(--c-bad)" strokeWidth={2} />}
              <circle cx={cx} cy={cy} r={4.5} fill={f.polarity > 0 ? "var(--c-fg)" : "var(--c-surface)"} stroke="var(--c-fg)" strokeWidth={1.5} />
            </g>
          );
        })}
      </svg>
    </figure>
  );
}

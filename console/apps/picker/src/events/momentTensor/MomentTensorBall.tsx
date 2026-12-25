/**
 * The full moment tensor's beachball (lower hemisphere): compressional P radiation filled, so isotropic and CLVD
 * parts show as the filled area growing, shrinking or ringing; the best double couple's nodal planes are drawn over
 * it, with the P and T axes.
 */
import { useEffect, useMemo, useRef } from "react";
import { nodalCurve, projectLower } from "@openkaldera/wavecharts";
import type { MomentTensor } from "../../api";
import { radiationGrid, toNed } from "../../picker/tools/momentTensor";

const R = 100;
const N = 160;
const toSvg = (p: { x: number; y: number }) => `${(R + p.x * R).toFixed(1)},${(R - p.y * R).toFixed(1)}`;

export function MomentTensorBall({ mt, label, className }: { mt: MomentTensor; label: string; className?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const grid = useMemo(() => radiationGrid(toNed(mt.tensor), N), [mt.tensor]);
  useEffect(() => {
    const c = canvas.current;
    const g = c?.getContext?.("2d");
    if (!c || !g) return;
    const css = getComputedStyle(c);
    const m = /rgb\w*\((\d+)[ ,]+(\d+)[ ,]+(\d+)/.exec(css.color);
    const fill = m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [37, 99, 235];
    const img = g.createImageData(N, N);
    for (let k = 0; k < grid.length; k++) {
      if (grid[k]! <= 0) continue;
      img.data[4 * k] = fill[0]!;
      img.data[4 * k + 1] = fill[1]!;
      img.data[4 * k + 2] = fill[2]!;
      img.data[4 * k + 3] = 200;
    }
    g.putImageData(img, 0, 0);
  }, [grid]);
  const axes = [
    ["P", mt.p_axis],
    ["T", mt.t_axis],
  ] as const;
  return (
    <figure role="img" aria-label={label} className={className ?? "relative mx-auto aspect-square w-full max-w-[220px]"}>
      <canvas ref={canvas} width={N} height={N} aria-hidden className="absolute inset-0 size-full rounded-full text-accent" />
      <svg viewBox={`-6 -6 ${2 * R + 12} ${2 * R + 12}`} aria-hidden className="absolute inset-0 size-full overflow-visible">
        <circle cx={R} cy={R} r={R} fill="none" stroke="var(--c-fg)" strokeWidth={1.5} />
        <text x={R} y={-1} fontSize={12} textAnchor="middle" fill="var(--c-fg-muted)">N</text>
        <g stroke="var(--c-fg)" strokeWidth={1.25} strokeDasharray="5 3" fill="none">
          <path d={`M${nodalCurve(mt.nodal_plane_1).map(toSvg).join("L")}`} />
          <path d={`M${nodalCurve(mt.nodal_plane_2).map(toSvg).join("L")}`} />
        </g>
        {axes.map(([name, ax]) => {
          if (!ax) return null;
          const p = projectLower(ax.trend, 90 - ax.plunge);
          return (
            <text key={name} x={R + p.x * R} y={R - p.y * R + 4} fontSize={13} fontWeight={700} textAnchor="middle" fill="var(--c-fg)" stroke="var(--c-surface)" strokeWidth={3} paintOrder="stroke">
              {name}
            </text>
          );
        })}
      </svg>
    </figure>
  );
}

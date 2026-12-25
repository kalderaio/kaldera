/** The source type on the Hudson et al. (1989) plot: the solution, its uncertainty as a cloud, reference sources. */
import { useMemo } from "react";
import type { MomentTensor } from "../../api";
import { HUDSON_FRAME, HUDSON_POINTS, hudson, perturbed, toNed } from "../../picker/tools/momentTensor";

const W = 220;
const H = 190;
const S = 70;
const sx = (u: number) => W / 2 + u * S;
const sy = (v: number) => H / 2 - v * S;

export function SourceTypePlot({ mt, others = [], label, names }: { mt: MomentTensor; others?: MomentTensor[]; label: string; names: Record<(typeof HUDSON_POINTS)[number]["id"], string> }) {
  const at = useMemo(() => hudson(toNed(mt.tensor)), [mt.tensor]);
  const cloud = useMemo(() => {
    const sigma = mt.uncertainty?.components;
    return sigma ? perturbed(mt.tensor, sigma).map((m) => hudson(toNed(m))) : [];
  }, [mt.tensor, mt.uncertainty]);
  const rest = useMemo(() => others.filter((o) => o.id !== mt.id).map((o) => ({ id: o.id, ...hudson(toNed(o.tensor)) })), [others, mt.id]);
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${W} ${H}`} className="block w-full max-w-[280px]">
      <polygon points={HUDSON_FRAME.map(([u, v]) => `${sx(u)},${sy(v)}`).join(" ")} fill="var(--c-surface-2)" stroke="var(--c-fg-muted)" strokeWidth={1} />
      <line x1={sx(-4 / 3)} x2={sx(4 / 3)} y1={sy(0)} y2={sy(0)} stroke="var(--c-line)" strokeDasharray="2 3" />
      <line x1={sx(0)} x2={sx(0)} y1={sy(1)} y2={sy(-1)} stroke="var(--c-line)" strokeDasharray="2 3" />
      {HUDSON_POINTS.map((p) => {
        const right = p.u > 0.01;
        const centre = Math.abs(p.u) < 0.01;
        return (
          <g key={p.id}>
            <circle cx={sx(p.u)} cy={sy(p.v)} r={2} fill="var(--c-fg-muted)" />
            <text
              x={sx(p.u) + (centre ? 0 : right ? 5 : -5)}
              y={sy(p.v) + (p.v > 0.9 ? -5 : p.v < -0.9 ? 14 : centre ? -5 : 4)}
              textAnchor={centre ? "middle" : right ? "start" : "end"}
              className="fill-fg-muted text-xs"
            >
              {names[p.id]}
            </text>
          </g>
        );
      })}
      {cloud.map((c, i) => (
        <circle key={i} cx={sx(c.u)} cy={sy(c.v)} r={1.5} fill="var(--c-accent)" fillOpacity={0.25} />
      ))}
      {rest.map((o) => (
        <circle key={o.id} cx={sx(o.u)} cy={sy(o.v)} r={3.5} fill="var(--c-surface)" stroke="var(--c-fg-muted)" strokeWidth={1.5} />
      ))}
      <circle cx={sx(at.u)} cy={sy(at.v)} r={5} fill="var(--c-accent)" stroke="var(--c-surface)" strokeWidth={1.5} />
    </svg>
  );
}

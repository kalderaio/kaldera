import { useMemo } from "react";
import { formatNumber } from "@openkaldera/app-sdk";
import type { Vel } from "./api";
import { arrowScale, depthColor, ticks, type Ground } from "./geometry";
import { Compass } from "./Scene3D";
import { StationLabels } from "./StationLabels";
import { useTextScale } from "./useTextScale";
import { useTT } from "../shared/condition";

const S = 620;
const PAD = 36;

export type PlanStation = { code: string; e: number; n: number; observed: Vel | null; modelled: Vel | null };
export type PlanHypo = { id: string; e: number; n: number; elevation: number };
export type PlanSource = { e: number; n: number; dv?: number; rect?: { strike: number; length: number; width: number; dip: number } };

/**
 * The volcano from above: the ground in elevation bands (or the modelled uplift), the hypocentres, the stations with
 * their horizontal velocities (observed solid with its 1σ circle, modelled dashed) and the source's position.
 */
export function PlanView({
  ground,
  radius,
  stations,
  hypocentres = [],
  depth,
  source,
  field,
  show,
  label,
  summitName,
}: {
  ground: Ground | null;
  radius: number;
  stations: PlanStation[];
  hypocentres?: PlanHypo[];
  depth?: { top: number; bottom: number };
  source: PlanSource | null;
  field?: { e0: number; n0: number; step: number; cols: number; rows: number; up: number[] } | null;
  show: { observed: boolean; modelled: boolean; source: boolean };
  label: string;
  summitName: string;
}) {
  const t = useTT();
  const [svgRef, textStyle, textScale] = useTextScale(S);
  const R = radius;
  const s = (S - 2 * PAD) / (2 * R);
  const x = (e: number) => S / 2 + e * s;
  const y = (n: number) => S / 2 - n * s;
  const k = arrowScale(stations.flatMap((st) => [st.observed, st.modelled].filter((v): v is Vel => v !== null).map((v) => ({ ...v, vu: 0 }))), R * 0.3);

  const cells = useMemo(() => {
    const out: { e: number; n: number; size: number; fill: string; opacity: number }[] = [];
    if (field) {
      const max = Math.max(1e-6, ...field.up.map(Math.abs));
      for (let r = 0; r < field.rows; r++) {
        for (let c = 0; c < field.cols; c++) {
          const v = field.up[r * field.cols + c]!;
          out.push({ e: field.e0 + c * field.step, n: field.n0 + r * field.step, size: field.step, fill: v >= 0 ? "var(--c-bad)" : "var(--c-info)", opacity: Math.min(0.55, (Math.abs(v) / max) * 0.55) });
        }
      }
      return out;
    }
    if (!ground) return out;
    const n = 36;
    const step = (2 * R) / n;
    let lo = Infinity;
    let hi = -Infinity;
    const hs: number[] = [];
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const h = ground.height(-R + (c + 0.5) * step, -R + (r + 0.5) * step);
        hs.push(h);
        lo = Math.min(lo, h);
        hi = Math.max(hi, h);
      }
    }
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const f = (hs[r * n + c]! - lo) / Math.max(1, hi - lo);
        out.push({ e: -R + (c + 0.5) * step, n: -R + (r + 0.5) * step, size: step, fill: "var(--c-fg-muted)", opacity: 0.04 + Math.round(f * 6) * 0.035 });
      }
    }
    return out;
  }, [ground, field, R]);

  const scaleKm = ticks(0, R / 1000, 3)[1] ?? 1;
  return (
    <svg ref={svgRef} style={textStyle} viewBox={`0 0 ${S} ${S}`} role="img" aria-label={label} className="block h-auto w-full">
      <defs>
        <clipPath id="vt-plan-clip">
          <rect x={PAD} y={PAD} width={S - 2 * PAD} height={S - 2 * PAD} rx={8} />
        </clipPath>
        {(["observed", "modelled"] as const).map((kind) => (
          <marker key={kind} id={`vt-plan-head-${kind}`} viewBox="0 0 10 10" refX={8} refY={5} markerWidth={7} markerHeight={7} orient="auto-start-reverse">
            <path d="M0 0L10 5L0 10z" fill={kind === "observed" ? "var(--c-fg)" : "var(--c-accent)"} />
          </marker>
        ))}
      </defs>
      <rect x={PAD} y={PAD} width={S - 2 * PAD} height={S - 2 * PAD} rx={8} fill="var(--c-surface)" stroke="var(--c-line)" />
      <g clipPath="url(#vt-plan-clip)">
        {cells.map((c, i) => (
          <rect key={i} x={x(c.e - c.size / 2)} y={y(c.n + c.size / 2)} width={c.size * s + 0.5} height={c.size * s + 0.5} fill={c.fill} opacity={c.opacity} />
        ))}
        {[1, 2, 3, 4, 5, 6, 8, 10, 15, 20].filter((km) => km * 1000 < R).map((km) => (
          <circle key={km} cx={x(0)} cy={y(0)} r={km * 1000 * s} fill="none" stroke="var(--c-line)" strokeDasharray="2 5" />
        ))}
        {hypocentres.map((h) => (
          <circle key={h.id} cx={x(h.e)} cy={y(h.n)} r={2.6} fill={depth ? depthColor(h.elevation, depth.top, depth.bottom) : "var(--c-fg-muted)"} opacity={0.8} />
        ))}
        <circle cx={x(0)} cy={y(0)} r={Math.max(5, 260 * s)} fill="var(--c-warn-soft)" stroke="var(--c-warn)" strokeWidth={1.4} />
        {source && show.source && (source.rect ? <Rectangle src={source} x={x} y={y} /> : (
          <g>
            <circle cx={x(source.e)} cy={y(source.n)} r={9} fill="var(--c-bad)" fillOpacity={0.3} stroke="var(--c-bad)" strokeWidth={1.6} />
            <path d={`M${x(source.e) - 14},${y(source.n)}H${x(source.e) + 14}M${x(source.e)},${y(source.n) - 14}V${y(source.n) + 14}`} stroke="var(--c-bad)" strokeWidth={1.2} />
          </g>
        ))}
        {stations.map((st) => {
          const px = x(st.e);
          const py = y(st.n);
          const arrow = (v: Vel | null, kind: "observed" | "modelled") =>
            v && show[kind] ? (
              <line x1={px} y1={py} x2={px + v.ve * k * s} y2={py - v.vn * k * s} stroke={kind === "observed" ? "var(--c-fg)" : "var(--c-accent)"} strokeWidth={2.2} strokeDasharray={kind === "modelled" ? "5 3" : undefined} markerEnd={`url(#vt-plan-head-${kind})`} />
            ) : null;
          const o = st.observed;
          return (
            <g key={st.code}>
              {o && show.observed && o.se !== null && o.sn !== null && (
                <ellipse cx={px + o.ve * k * s} cy={py - o.vn * k * s} rx={Math.max(1, o.se * k * s)} ry={Math.max(1, o.sn * k * s)} fill="var(--c-fg)" fillOpacity={0.06} stroke="var(--c-fg-muted)" strokeDasharray="2 2" />
              )}
              {arrow(st.modelled, "modelled")}
              {arrow(st.observed, "observed")}
              <path d={`M${px},${py - 9}L${px + 7},${py + 4}L${px - 7},${py + 4}Z`} fill="var(--c-teal)" stroke="var(--c-surface)" strokeWidth={1.2}><title>{st.code}</title></path>
            </g>
          );
        })}
        <StationLabels at={stations.map((st) => ({ code: st.code, x: x(st.e), y: y(st.n) }))} box={{ x: 0, y: 0, w: S, h: S }} scale={textScale} />
      </g>
      <text x={x(0)} y={y(0) - Math.max(5, 260 * s) - 6} textAnchor="middle" className="fill-fg text-[length:var(--vt-fs,12px)] font-semibold">{summitName}</text>
      <g transform={`translate(${PAD + 12} ${S - PAD - 14})`}>
        <rect x={-6} y={-16} width={scaleKm * 1000 * s + 12} height={26} rx={4} fill="var(--c-surface)" opacity={0.85} />
        <line x1={0} x2={scaleKm * 1000 * s} y1={0} y2={0} stroke="var(--c-fg)" strokeWidth={2} />
        <text x={0} y={-5} className="fill-fg text-[length:var(--vt-fs,12px)] tabular-nums">{t("vKm", { km: formatNumber(scaleKm) })}</text>
      </g>
      <Compass azimuth={0} x={S - PAD - 26} y={PAD + 30} label={t("vNorth")} />
    </svg>
  );
}

function Rectangle({ src, x, y }: { src: PlanSource; x: (e: number) => number; y: (n: number) => number }) {
  const r = src.rect!;
  const st = (r.strike * Math.PI) / 180;
  const dip = (r.dip * Math.PI) / 180;
  const along = { e: Math.sin(st), n: Math.cos(st) };
  const downDip = { e: Math.cos(st), n: -Math.sin(st) };
  const hw = (r.width * Math.cos(dip)) / 2;
  const hl = r.length / 2;
  const corner = (a: number, b: number) => ({ e: src.e + along.e * a + downDip.e * b, n: src.n + along.n * a + downDip.n * b });
  const c = [corner(-hl, -hw), corner(hl, -hw), corner(hl, hw), corner(-hl, hw)];
  const top = [corner(-hl, -hw), corner(hl, -hw)];
  return (
    <g>
      <path d={`M${c.map((q) => `${x(q.e)},${y(q.n)}`).join("L")}Z`} fill="var(--c-bad)" fillOpacity={0.2} stroke="var(--c-bad)" strokeWidth={1.4} />
      <line x1={x(top[0]!.e)} y1={y(top[0]!.n)} x2={x(top[1]!.e)} y2={y(top[1]!.n)} stroke="var(--c-bad)" strokeWidth={3} />
    </g>
  );
}

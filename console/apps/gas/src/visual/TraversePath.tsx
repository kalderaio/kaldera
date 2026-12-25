import type { Traverse } from "../api/schemas";
import { useGT } from "../shared/frame";
import { bearingText, columnColor, niceTicks, num } from "../shared/ui";

/** A traverse drawn from above: the road under the plume coloured by the column measured, the summit and the plume's direction; below, the column along the way. The two share `height`. */
export function TraversePath({ traverse, summit, width, height = 448 }: { traverse: Traverse; summit: { lon: number; lat: number; name: string }; width: number; height?: number }) {
  const t = useGT();
  const pts = traverse.points ?? [];
  const k = Math.cos((summit.lat * Math.PI) / 180);
  const xy = pts.map((p) => ({ x: (p.lon - summit.lon) * 111.32 * k, y: (p.lat - summit.lat) * 110.57, c: p.column_ppmm }));
  const ext = Math.max(1, ...xy.map((p) => Math.max(Math.abs(p.x), Math.abs(p.y)))) * 1.15;
  const H = Math.max(160, Math.round((height - 8) * 0.68));
  const s = Math.min(width, H) / 2 / ext;
  const sx = (x: number) => width / 2 + x * s;
  const sy = (y: number) => H / 2 - y * s;
  const peak = Math.max(1, ...xy.map((p) => p.c));
  const a = (traverse.plume_direction_deg * Math.PI) / 180;
  const tip = { x: sx(Math.sin(a) * ext * 0.8), y: sy(Math.cos(a) * ext * 0.8) };
  const dist: number[] = [0];
  for (let i = 1; i < xy.length; i++) dist.push(dist[i - 1]! + Math.hypot(xy[i]!.x - xy[i - 1]!.x, xy[i]!.y - xy[i - 1]!.y));
  const PH = Math.max(100, height - 8 - H);
  const pad = { l: 48, r: 10, t: 10, b: 28 };
  const ticks = niceTicks(0, peak, 3);
  const top = Math.max(peak, ticks[ticks.length - 1] ?? peak) * 1.08;
  const px = (d: number) => pad.l + (d / Math.max(0.01, dist[dist.length - 1]!)) * (width - pad.l - pad.r);
  const py = (v: number) => pad.t + (1 - v / top) * (PH - pad.t - pad.b);
  return (
    <div className="flex flex-col gap-2">
      <svg viewBox={`0 0 ${width} ${H}`} role="img" className="block w-full rounded-lg bg-surface-2"
        aria-label={t("traverseLabel", { flux: num(traverse.flux_t_d), km: num(traverse.length_km, 1), dir: bearingText(traverse.plume_direction_deg) })}>
        <line x1={sx(0)} y1={sy(0)} x2={tip.x} y2={tip.y} stroke="var(--gs-plume-edge)" strokeWidth={14} opacity={0.25} strokeLinecap="round" />
        <line x1={sx(0)} y1={sy(0)} x2={tip.x} y2={tip.y} stroke="var(--gs-plume-edge)" strokeWidth={2} strokeDasharray="5 4" />
        {xy.slice(1).map((p, i) => (
          <line key={i} x1={sx(xy[i]!.x)} y1={sy(xy[i]!.y)} x2={sx(p.x)} y2={sy(p.y)} stroke={columnColor((p.c + xy[i]!.c) / 2, peak)} strokeWidth={6} strokeLinecap="round" />
        ))}
        <g transform={`translate(${sx(0)},${sy(0)})`}>
          <path d="M-12,7 L-4,-7 L4,-7 L12,7 Z" fill="var(--gs-ground)" stroke="var(--c-fg-muted)" />
          <text y={22} textAnchor="middle" fontSize={12} fill="var(--c-fg)">{summit.name}</text>
        </g>
        <text x={8} y={18} fontSize={12} fill="var(--c-fg-muted)">{t("plumeToward", { dir: bearingText(traverse.plume_direction_deg), speed: num(traverse.plume_speed_ms, 1) })}</text>
      </svg>
      <svg viewBox={`0 0 ${width} ${PH}`} role="img" className="block w-full" aria-label={t("traverseProfile", { peak: num(peak) })}>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={pad.l} x2={width - pad.r} y1={py(v)} y2={py(v)} stroke="var(--c-line)" />
            <text x={pad.l - 6} y={py(v) + 4} textAnchor="end" fontSize={12} fill="var(--c-fg-subtle)">{num(v)}</text>
          </g>
        ))}
        <path d={xy.map((p, i) => `${i ? "L" : "M"}${px(dist[i]!)},${py(p.c)}`).join(" ")} fill="none" stroke="var(--gs-so2)" strokeWidth={2} />
        <text x={pad.l} y={PH - 8} fontSize={12} fill="var(--c-fg-subtle)">{t("km", { v: 0 })}</text>
        <text x={width - pad.r} y={PH - 8} textAnchor="end" fontSize={12} fill="var(--c-fg-subtle)">{t("kmPpmm", { v: num(dist[dist.length - 1] ?? 0, 1) })}</text>
      </svg>
    </div>
  );
}

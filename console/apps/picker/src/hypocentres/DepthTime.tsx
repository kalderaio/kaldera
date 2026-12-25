/** Event depth through time: a cluster deepening or rising shows here first. */
import { extent, markerRadius, ticks } from "./geometry";
import { localTime } from "../shared/util";
import { Common, DEPTH_M as M, DEPTH_TITLE_Y, Dot, Links, useWidth } from "./marks";

export function DepthTime(c: Common & { depth: [number, number]; summitKm: number }) {
  const [ref, w] = useWidth(300);
  const h = 234;
  const iw = w - M.l - M.r;
  const ih = h - M.t - M.b;
  const [t0, t1] = extent([c.start, c.end], 0, 60_000);
  const st = (t: number) => M.l + ((t - t0) / (t1 - t0)) * iw;
  const sd = (d: number) => M.t + ((d - c.depth[0]) / (c.depth[1] - c.depth[0])) * ih;
  const dt = ticks(c.depth[0], c.depth[1], 4);
  const n = Math.max(2, Math.min(8, Math.floor(iw / 110)));
  const tt = Array.from({ length: n }, (_, i) => t0 + ((t1 - t0) * i) / (n - 1));
  const days = (t1 - t0) / 86_400_000;
  return (
    <div ref={ref} className="px-[min(1rem,var(--d-pad))] pb-[min(1rem,var(--d-pad))]">
      <svg role="img" aria-label={c.label} width={w} height={h} className="block max-w-full font-sans">
        {dt.map((d) => (
          <g key={d}>
            <line x1={M.l} x2={M.l + iw} y1={sd(d)} y2={sd(d)} stroke="var(--c-line)" strokeWidth={d === 0 ? 1.2 : 0.6} />
            <text x={M.l - 6} y={sd(d) + 4} textAnchor="end" className="fill-fg-muted text-xs tabular-nums">{d}</text>
          </g>
        ))}
        <line x1={M.l} x2={M.l + iw} y1={sd(-c.summitKm)} y2={sd(-c.summitKm)} stroke="var(--c-fg-muted)" strokeDasharray="2 4" />
        {tt.map((t, i) => (
          <text key={i} x={st(t)} y={M.t + ih + 16} textAnchor={i === 0 ? "start" : i === n - 1 ? "end" : "middle"} className="fill-fg-muted text-xs tabular-nums">
            {days > 2 ? localTime(t, c.tz).slice(5, 10) : localTime(t, c.tz).slice(11, 16)}
          </text>
        ))}
        <text x={4} y={DEPTH_TITLE_Y} className="fill-fg-muted text-xs">{c.axes.depth}</text>
        <Links c={c} at={(p) => [st(p.t), sd(p.depth_km)]} />
        {c.placed.map((p) => (
          <Dot key={p.key} p={p} cx={st(p.t)} cy={sd(p.depth_km)} r={markerRadius(p.magnitude, 0.75)} c={c} />
        ))}
      </svg>
    </div>
  );
}

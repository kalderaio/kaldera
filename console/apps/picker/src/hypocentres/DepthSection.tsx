/** A depth section through the summit (west–east or south–north), stations at their elevation. */
import { type StationPosition } from "../api";
import { markerRadius, ticks } from "./geometry";
import { Common, DEPTH_M as M, DEPTH_TITLE_Y, Dot, Links, useWidth } from "./marks";

export function Section(
  c: Common & {
    axis: "x" | "y";
    half: number;
    depth: [number, number];
    summitKm: number;
    stations: (StationPosition & { x: number; y: number })[];
    ends: [string, string];
    height?: number;
    /** The map's width, so that a kilometre has the same length on both. */
    maxWidth?: number;
  },
) {
  const [ref, room] = useWidth(260);
  const w = Math.min(room, c.maxWidth ?? room);
  const h = c.height ?? 274;
  const iw = w - M.l - M.r;
  const ih = h - M.t - M.b;
  const sx = (v: number) => M.l + ((v + c.half) / (2 * c.half)) * iw;
  const sd = (d: number) => M.t + ((d - c.depth[0]) / (c.depth[1] - c.depth[0])) * ih;
  const xt = ticks(-c.half, c.half, 6);
  const dt = ticks(c.depth[0], c.depth[1], 5);
  return (
    <div ref={ref}>
      <svg role="img" aria-label={c.label} width={w} height={h} className="block max-w-full font-sans">
        {dt.map((d) => (
          <g key={d}>
            <line x1={M.l} x2={M.l + iw} y1={sd(d)} y2={sd(d)} stroke="var(--c-line)" strokeWidth={d === 0 ? 1.2 : 0.6} />
            <text x={M.l - 6} y={sd(d) + 4} textAnchor="end" className="fill-fg-muted text-xs tabular-nums">{d}</text>
          </g>
        ))}
        {xt.map((v) => (
          <text key={v} x={sx(v)} y={M.t + ih + 16} textAnchor="middle" className="fill-fg-muted text-xs tabular-nums">{v}</text>
        ))}
        <text x={M.l} y={h - 2} className="fill-fg-muted text-xs">{c.ends[0]}</text>
        <text x={M.l + iw / 2} y={h - 2} textAnchor="middle" className="fill-fg-muted text-xs">{c.axes.distance}</text>
        <text x={M.l + iw} y={h - 2} textAnchor="end" className="fill-fg-muted text-xs">{c.ends[1]}</text>
        <text x={4} y={DEPTH_TITLE_Y} className="fill-fg-muted text-xs">{c.axes.depth}</text>
        {/* Sea level and the summit's height */}
        <text x={M.l + iw - 4} y={sd(0) - 4} textAnchor="end" className="fill-fg-subtle text-xs">0 m</text>
        <line x1={M.l} x2={M.l + iw} y1={sd(-c.summitKm)} y2={sd(-c.summitKm)} stroke="var(--c-fg-muted)" strokeDasharray="2 4" strokeWidth={1} />
        <path d={`M ${sx(0)} ${sd(-c.summitKm) - 1} l 7 11 h -14 z`} fill="var(--c-surface)" stroke="var(--c-fg)" strokeWidth={1.5}>
          <title>{c.axes.summit}</title>
        </path>
        {c.stations.map((s) => (
          <path key={`${s.network}.${s.code}`} d={`M ${sx(c.axis === "x" ? s.x : s.y)} ${sd(-s.elevation_m / 1000) - 5} l 4.5 8 h -9 z`} fill="var(--c-accent)">
            <title>{`${s.network}.${s.code}`}</title>
          </path>
        ))}
        <Links c={c} at={(p) => [sx(c.axis === "x" ? p.x : p.y), sd(p.depth_km)]} />
        {c.placed.map((p) => (
          <Dot key={p.key} p={p} cx={sx(c.axis === "x" ? p.x : p.y)} cy={sd(p.depth_km)} r={markerRadius(p.magnitude, 0.85)} c={c} />
        ))}
      </svg>
    </div>
  );
}

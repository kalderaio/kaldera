/** Hodograms of the three planes and a small map with the back-azimuth drawn from the station. */
import type { Polarization } from "../dsp/polarization";

export type Place = { code: string; latitude: number; longitude: number; kind: "station" | "summit" };

const PAIRS = [
  { x: "n", y: "z", xl: "N", yl: "Z" },
  { x: "e", y: "z", xl: "E", yl: "Z" },
  { x: "e", y: "n", xl: "E", yl: "N" },
] as const;

export function Hodograms({
  z,
  n,
  e,
  pol,
  size,
  label,
  color,
}: {
  z: Float32Array;
  n: Float32Array;
  e: Float32Array;
  pol: Polarization | null;
  size: number;
  label: (a: string, b: string) => string;
  color: string;
}) {
  const data = { z, n, e };
  let max = 0;
  for (const a of [z, n, e]) for (let i = 0; i < a.length; i++) max = Math.max(max, Math.abs(a[i]!));
  max = max || 1;
  const pad = 14;
  const r = (size - 2 * pad) / 2;
  const c = size / 2;
  const vec = pol ? { z: pol.vector[0], n: pol.vector[1], e: pol.vector[2] } : null;
  return (
    <div className="flex gap-2">
      {PAIRS.map((p) => {
        const xs = data[p.x];
        const ys = data[p.y];
        let d = "";
        for (let i = 0; i < xs.length; i++) d += `${i ? "L" : "M"}${(c + (xs[i]! / max) * r).toFixed(1)},${(c - (ys[i]! / max) * r).toFixed(1)}`;
        const ax = vec ? vec[p.x] : 0;
        const ay = vec ? vec[p.y] : 0;
        const al = Math.hypot(ax, ay) || 1;
        return (
          <figure key={`${p.x}${p.y}`} className="m-0 shrink-0">
            <svg role="img" aria-label={label(p.yl, p.xl)} width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="block rounded-md border border-line bg-surface-2/40">
              <line x1={pad} x2={size - pad} y1={c} y2={c} stroke="var(--c-line)" />
              <line x1={c} x2={c} y1={pad} y2={size - pad} stroke="var(--c-line)" />
              {vec && al > 0.05 && <line x1={c - (ax / al) * r} y1={c + (ay / al) * r} x2={c + (ax / al) * r} y2={c - (ay / al) * r} stroke="var(--c-fg-muted)" strokeDasharray="4 3" />}
              <path d={d} fill="none" stroke={color} strokeWidth={1.25} strokeLinejoin="round" strokeOpacity={0.9} />
              {xs.length > 0 && <circle cx={c + (xs[0]! / max) * r} cy={c - (ys[0]! / max) * r} r={3.5} fill="var(--c-surface)" stroke={color} strokeWidth={1.5} />}
              <text x={size - pad} y={c - 4} textAnchor="end" fontSize={12} fontWeight={600} fill="var(--c-fg-muted)">
                {p.xl}
              </text>
              <text x={c + 4} y={pad + 8} fontSize={12} fontWeight={600} fill="var(--c-fg-muted)">
                {p.yl}
              </text>
            </svg>
            <figcaption className="mt-0.5 text-center text-xs font-medium text-fg-muted">{`${p.yl}–${p.xl}`}</figcaption>
          </figure>
        );
      })}
    </div>
  );
}

/** Local east/north kilometres of a place relative to the station. */
function local(lat0: number, lon0: number, p: { latitude: number; longitude: number }): [number, number] {
  const k = 111.32;
  return [(p.longitude - lon0) * k * Math.cos((lat0 * Math.PI) / 180), (p.latitude - lat0) * k];
}

export function BazMap({
  station,
  latitude,
  longitude,
  baz,
  places,
  size,
  label,
  north,
  summitLabel,
}: {
  station: string;
  latitude: number;
  longitude: number;
  baz: number | null;
  places: Place[];
  size: number;
  label: string;
  north: string;
  summitLabel: string;
}) {
  const c = size / 2;
  const r = c - 16;
  const others = places.filter((p) => p.code !== station).map((p) => ({ p, xy: local(latitude, longitude, p) }));
  const far = Math.max(1, ...others.map((o) => Math.hypot(...o.xy)));
  const at = (xy: [number, number]): [number, number] => [c + (xy[0] / far) * r * 0.85, c - (xy[1] / far) * r * 0.85];
  const a = baz === null ? 0 : (baz * Math.PI) / 180;
  const tip: [number, number] = [c + Math.sin(a) * r, c - Math.cos(a) * r];
  return (
    <svg role="img" aria-label={label} width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="block shrink-0 rounded-md border border-line bg-surface-2/40">
      <circle cx={c} cy={c} r={r} fill="none" stroke="var(--c-line)" />
      <circle cx={c} cy={c} r={r / 2} fill="none" stroke="var(--c-line)" strokeDasharray="2 3" />
      <text x={c} y={12} textAnchor="middle" fontSize={12} fontWeight={700} fill="var(--c-fg-muted)">
        {north}
      </text>
      {others.map(({ p, xy }) => {
        const [x, y] = at(xy);
        return p.kind === "summit" ? (
          <g key={p.code}>
            <path d={`M${x},${y - 6}L${x + 6},${y + 4}L${x - 6},${y + 4}Z`} fill="var(--c-warn)" stroke="var(--c-surface)" strokeWidth={1.5} />
            <text x={x + 8} y={y + 4} fontSize={12} fill="var(--c-fg-muted)">
              {summitLabel}
            </text>
          </g>
        ) : (
          <g key={p.code}>
            <circle cx={x} cy={y} r={3} fill="var(--c-fg-subtle)" />
            <text x={x + 5} y={y + 4} fontSize={12} fill="var(--c-fg-subtle)">
              {p.code}
            </text>
          </g>
        );
      })}
      {baz !== null && (
        <g>
          <defs>
            <marker id="wb-baz-head" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0,0L10,5L0,10Z" fill="var(--c-accent)" />
            </marker>
          </defs>
          <line x1={c} y1={c} x2={tip[0]} y2={tip[1]} stroke="var(--c-accent)" strokeWidth={2.5} markerEnd="url(#wb-baz-head)" />
        </g>
      )}
      <path d={`M${c},${c - 6}L${c + 6},${c + 5}L${c - 6},${c + 5}Z`} fill="var(--c-fg)" stroke="var(--c-surface)" strokeWidth={1.5} />
      <text x={c + 8} y={c + 16} fontSize={12} fontWeight={600} fill="var(--c-fg)">
        {station}
      </text>
    </svg>
  );
}

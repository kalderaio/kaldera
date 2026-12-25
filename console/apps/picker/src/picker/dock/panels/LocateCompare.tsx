/**
 * The solutions side by side: a small epicentre map and a west–east depth section, each solution with its 1-sigma
 * ellipse (depth uncertainty in the section), stations in the view drawn and the others as ticks on the frame
 * towards them.
 */
import { formatNumber } from "@openkaldera/app-sdk";
import type { StationPosition } from "../../../api";
import { toKm } from "../../../hypocentres/geometry";
import { ellipseExtent } from "../../tools/locate";

export type Solution = {
  id: "current" | "automatic" | "trial";
  label: string;
  latitude: number;
  longitude: number;
  depthKm: number;
  major: number | null;
  minor: number | null;
  azimuth: number | null;
  depthUnc: number | null;
};

export const SOLUTION_COLOR: Record<Solution["id"], string> = { current: "var(--c-fg-muted)", automatic: "var(--c-teal)", trial: "var(--c-accent)" };

/** Any other solution (an origin of the event's history): its own colour, filled when strong, dashed when old. */
export type Mark = Omit<Solution, "id" | "label"> & { id: string; label: string; color: string; strong?: boolean; dashed?: boolean; name?: string };

const look = (s: Solution | Mark) =>
  "color" in s ? { color: s.color, strong: !!s.strong, dashed: !!s.dashed, name: s.name } : { color: SOLUTION_COLOR[s.id], strong: s.id === "trial", dashed: s.id === "current", name: undefined };

type Props = { solutions: (Solution | Mark)[]; stations: StationPosition[]; label: { map: string; section: string; km: string; depth: string } };

const W = 150;
const H = 150;
const PAD = 10;

export function LocateCompare({ solutions, stations, label }: Props) {
  if (!solutions.length) return null;
  const ref = solutions.find((s) => s.id === "trial") ?? solutions.find((s) => look(s).strong) ?? solutions[0]!;
  const origin = { latitude: ref.latitude, longitude: ref.longitude };
  const pts = solutions.map((s) => {
    const k = toKm(s, origin);
    const ext = s.major !== null && s.minor !== null ? ellipseExtent(s.major, s.minor, s.azimuth ?? 0) : { east: 0, north: 0 };
    return { s, x: k.x, y: k.y, ext };
  });
  const reach = Math.max(1, ...pts.map((p) => Math.max(Math.abs(p.x) + p.ext.east, Math.abs(p.y) + p.ext.north) * 1.3));
  const half = niceHalf(reach);
  const sx = (x: number) => W / 2 + (x / half) * (W / 2 - PAD);
  const sy = (y: number) => H / 2 - (y / half) * (H / 2 - PAD);
  const sk = (km: number) => (km / half) * (W / 2 - PAD);

  const depths = pts.flatMap((p) => [p.s.depthKm - (p.s.depthUnc ?? 0), p.s.depthKm + (p.s.depthUnc ?? 0)]);
  const dMid = (Math.min(...depths) + Math.max(...depths)) / 2;
  const dHalf = niceHalf(Math.max(1, (Math.max(...depths) - Math.min(...depths)) * 0.65));
  const sd = (d: number) => H / 2 + ((d - dMid) / dHalf) * (H / 2 - PAD);
  const sdk = (km: number) => (km / dHalf) * (H / 2 - PAD);

  const near = stations
    .map((st) => ({ st, ...toKm(st, origin) }))
    .map((s) => ({ ...s, inside: Math.abs(s.x) < half && Math.abs(s.y) < half }));

  return (
    <div className="grid grid-cols-2 gap-2">
      <figure className="m-0 min-w-0">
        <svg role="img" aria-label={label.map} viewBox={`0 0 ${W} ${H}`} className="block w-full rounded-md bg-surface-2">
          <line x1={W / 2} x2={W / 2} y1={PAD} y2={H - PAD} stroke="var(--c-line)" strokeDasharray="2 3" />
          <line y1={H / 2} y2={H / 2} x1={PAD} x2={W - PAD} stroke="var(--c-line)" strokeDasharray="2 3" />
          {near.map(({ st, x, y, inside }) => {
            if (inside) {
              return (
                <path key={`${st.network}.${st.code}`} d={`M ${sx(x)} ${sy(y) - 4} l 3.5 6 h -7 z`} fill="var(--c-fg-subtle)">
                  <title>{`${st.network}.${st.code}`}</title>
                </path>
              );
            }
            const a = Math.atan2(y, x);
            const r = W / 2 - 3;
            return <line key={`${st.network}.${st.code}`} x1={W / 2 + Math.cos(a) * r} y1={H / 2 - Math.sin(a) * r} x2={W / 2 + Math.cos(a) * (r - 6)} y2={H / 2 - Math.sin(a) * (r - 6)} stroke="var(--c-fg-subtle)" strokeWidth={2} />;
          })}
          {pts.map(({ s, x, y }) => {
            const k = look(s);
            return (
              <g key={s.id} stroke={k.color} fill="none">
                <title>{s.label}</title>
                {s.major !== null && s.minor !== null && <ellipse cx={sx(x)} cy={sy(y)} rx={Math.max(1, sk(s.major))} ry={Math.max(1, sk(s.minor))} transform={`rotate(${(s.azimuth ?? 0) - 90} ${sx(x)} ${sy(y)})`} strokeWidth={1.2} strokeDasharray={k.dashed ? "3 2" : undefined} />}
                <circle cx={sx(x)} cy={sy(y)} r={k.strong ? 3 : 2.5} fill={k.strong ? k.color : "var(--c-surface)"} strokeWidth={1.5} />
                {k.name && <text x={sx(x) + 4} y={sy(y) - 4} stroke="none" fill={k.color} className="text-xs font-semibold">{k.name}</text>}
              </g>
            );
          })}
          <ScaleBar x={PAD} y={H - 4} px={sk(scaleKm(half))} text={`${formatNumber(scaleKm(half))} ${label.km}`} />
        </svg>
      </figure>
      <figure className="m-0 min-w-0">
        <svg role="img" aria-label={label.section} viewBox={`0 0 ${W} ${H}`} className="block w-full rounded-md bg-surface-2">
          <line x1={W / 2} x2={W / 2} y1={PAD} y2={H - PAD} stroke="var(--c-line)" strokeDasharray="2 3" />
          <text x={4} y={12} className="fill-fg-muted text-xs">{label.depth}</text>
          {[dMid - dHalf / 2, dMid, dMid + dHalf / 2].map((d) => (
            <g key={d}>
              <line x1={PAD} x2={W - PAD} y1={sd(d)} y2={sd(d)} stroke="var(--c-line)" strokeWidth={0.5} />
              <text x={W - 3} y={sd(d) - 2} textAnchor="end" className="fill-fg-muted text-xs tabular-nums">{formatNumber(d, { maximumFractionDigits: 1 })}</text>
            </g>
          ))}
          {pts.map(({ s, x, ext }) => {
            const k = look(s);
            return (
              <g key={s.id} stroke={k.color} fill="none">
                <title>{s.label}</title>
                <ellipse cx={sx(x)} cy={sd(s.depthKm)} rx={Math.max(1, sk(ext.east))} ry={Math.max(1, sdk(s.depthUnc ?? 0))} strokeWidth={1.2} strokeDasharray={k.dashed ? "3 2" : undefined} />
                <circle cx={sx(x)} cy={sd(s.depthKm)} r={k.strong ? 3 : 2.5} fill={k.strong ? k.color : "var(--c-surface)"} strokeWidth={1.5} />
                {k.name && <text x={sx(x) + 4} y={sd(s.depthKm) - 4} stroke="none" fill={k.color} className="text-xs font-semibold">{k.name}</text>}
              </g>
            );
          })}
        </svg>
      </figure>
    </div>
  );
}

function ScaleBar({ x, y, px, text }: { x: number; y: number; px: number; text: string }) {
  return (
    <g>
      <line x1={x} x2={x + px} y1={y} y2={y} stroke="var(--c-fg-muted)" strokeWidth={1.5} />
      <text x={x + px + 3} y={y + 1} className="fill-fg-muted text-xs">{text}</text>
    </g>
  );
}

/** A round half-extent at or above v. */
function niceHalf(v: number): number {
  const steps = [0.25, 0.5, 1, 2, 2.5, 5, 10, 20, 25, 50];
  return steps.find((s) => s >= v) ?? Math.ceil(v / 50) * 50;
}

function scaleKm(half: number): number {
  return half <= 0.5 ? 0.1 : half <= 1 ? 0.25 : half <= 2.5 ? 0.5 : half <= 5 ? 1 : half <= 10 ? 2 : 5;
}

/**
 * What a post sees: compass directions on the volcano as drawn from the post. The post looks at the summit along
 * its view azimuth; a flow going in direction D runs to the right of the summit by sin(D − view) and towards the
 * post by −cos(D − view). A flow mostly going away from the post is on the far flank, hidden behind the summit.
 */
import type { Direction } from "../api/schemas";

export const DIR_DEG: Record<Direction, number> = { N: 0, NE: 45, E: 90, SE: 135, S: 180, SW: 225, W: 270, NW: 315 };

export type Projected = { side: number; toward: number; hidden: boolean };

export function project(direction: Direction, viewAzimuth: number): Projected {
  const rel = ((DIR_DEG[direction] - viewAzimuth) * Math.PI) / 180;
  const side = Math.sin(rel);
  const toward = -Math.cos(rel);
  return { side: round(side), toward: round(toward), hidden: toward < -0.35 };
}

const round = (v: number) => Math.round(v * 1000) / 1000 + 0;

/**
 * Where a flow ends on the drawing: distance as a share of the flank (0 at the summit, 1 at the foot), across by its
 * side component. A flow straight at the post comes down the middle of the face.
 */
export function flowEnd(p: Projected, runoutM: number, flankM: number, cx: number, ySummit: number, ground: number, halfBase: number) {
  const f = Math.min(1, Math.max(0.04, runoutM / flankM));
  return { x: cx + p.side * f * halfBase, y: ySummit + f * (ground - ySummit) * (p.hidden ? 0.6 : 1) };
}

/** The flank length the drawing spans, in metres: at least 5 km, more when a run-out is longer. */
export function flankMetres(runouts: number[]): number {
  const most = Math.max(0, ...runouts);
  return Math.max(5000, Math.ceil((most * 1.15) / 1000) * 1000);
}

/** A tidy top for a height axis above the summit. */
export function heightTop(heightM: number | null): number {
  const h = Math.max(1000, (heightM ?? 0) * 1.2);
  const step = h <= 2000 ? 500 : h <= 5000 ? 1000 : 2000;
  return Math.ceil(h / step) * step;
}

/** The compass point a bearing falls in. */
export function bearingName(deg: number): Direction {
  const names = Object.keys(DIR_DEG) as Direction[];
  return names[Math.round((((deg % 360) + 360) % 360) / 45) % 8]!;
}

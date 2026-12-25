/**
 * First motions for a focal mechanism: each P pick marked up or down, at its station's azimuth from the source and
 * its takeoff angle in the volcano's velocity model (the locator's layers, else its uniform half-space).
 */
import { takeoffAngle, type FirstMotion, type ModelLayer, type PhasePick } from "@openkaldera/wavecharts";
import type { StationPosition, Volcano } from "../../api";
import { velocityModel } from "../../hypocentres/velocity";
import { geometry, positionOf, type Source } from "./geometry";

export function modelLayers(v: Volcano | null): ModelLayer[] {
  return (velocityModel(v)?.layers ?? []).map((l) => ({ top_km: l.top_km, vp_km_s: l.vp_km_s }));
}

export type MotionRow = FirstMotion & { sid: string; distanceKm: number; ray: "direct" | "head" };

export type MotionInputs = { rows: MotionRow[]; uncertain: number; unplaced: string[] };

/** Rows for the P picks with a definite polarity; uncertain ones are counted, and picks without a station position named. */
export function firstMotions(picks: PhasePick[], source: Source, positions: StationPosition[], layers: ModelLayer[]): MotionInputs {
  const rows: MotionRow[] = [];
  const unplaced: string[] = [];
  let uncertain = 0;
  // Without a model the rays are straight, whatever the speed.
  const model = layers.length ? layers : [{ top_km: 0, vp_km_s: 1 }];
  for (const p of picks) {
    if (p.phase !== "P" || !p.polarity) continue;
    if (p.polarity === "uncertain") {
      uncertain++;
      continue;
    }
    const st = positionOf(p.sid, positions);
    if (!st) {
      unplaced.push(p.sid);
      continue;
    }
    const g = geometry(source, st);
    const ray = takeoffAngle(model, source.depthKm, g.receiverKm, g.epicentralKm);
    if (!ray) continue;
    rows.push({ id: p.id, sid: p.sid, azimuth: g.azimuth, takeoff: ray.takeoff, polarity: p.polarity === "up" ? 1 : -1, distanceKm: g.epicentralKm, ray: ray.kind });
  }
  return { rows, uncertain, unplaced };
}

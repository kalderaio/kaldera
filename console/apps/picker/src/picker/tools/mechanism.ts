/** A focal mechanism as saved with the event: built from the grid search's result, and read back for drawing. */
import type { FocalResult, PhasePick } from "@openkaldera/wavecharts";
import type { CatalogEvent, FocalMechanismRecord } from "../../api";

export const MECHANISM_METHOD = "first-motion-grid-v1";

const r1 = (v: number) => Math.round(v * 10) / 10;

/** The body of PUT /events/{id}/mechanism for the event at version, from the result over count first motions. */
export function mechanismBody(version: number, r: FocalResult, count: number, originMethod: string) {
  const plane = (m: FocalResult["best"]) => ({ strike: r1(((m.strike % 360) + 360) % 360), dip: r1(m.dip), rake: r1(m.rake) });
  const axis = (a: FocalResult["pAxis"]) => ({ trend: r1(((a.trend % 360) + 360) % 360), plunge: r1(Math.abs(a.plunge)) });
  return {
    based_on_version: version,
    mechanism: {
      nodal_plane_1: plane(r.best),
      nodal_plane_2: plane(r.auxiliary),
      preferred_plane: 0,
      p_axis: axis(r.pAxis),
      t_axis: axis(r.tAxis),
      station_polarity_count: count,
      misfit: Math.round(r.misfit * 1000) / 1000,
      station_distribution_ratio: Math.round(r.stationDistribution * 1000) / 1000,
      plane_uncertainty_deg: r1(r.planeUncertainty),
      quality: r.quality,
      method: MECHANISM_METHOD,
      origin_method: originMethod,
    },
  };
}

/** A saved mechanism in the form the beachball draws: its planes and axes, without an acceptable set. */
export function savedResult(m: FocalMechanismRecord): FocalResult {
  return {
    best: m.nodal_plane_1,
    auxiliary: m.nodal_plane_2,
    misfit: m.misfit,
    wrong: [],
    accepted: [],
    acceptedCount: 0,
    planeUncertainty: m.plane_uncertainty_deg ?? 0,
    stationDistribution: m.station_distribution_ratio ?? 0,
    quality: (["A", "B", "C", "D"].includes(m.quality) ? m.quality : "D") as FocalResult["quality"],
    pAxis: m.p_axis ?? { trend: 0, plunge: 0 },
    tAxis: m.t_axis ?? { trend: 0, plunge: 0 },
  };
}

/** Whether the draft's P first motions differ from the saved event's: a mechanism is saved only with its picks. */
export function polaritiesChanged(picks: PhasePick[], event: CatalogEvent | null): boolean {
  if (!event) return true;
  const saved = new Map(event.picks.filter((p) => p.phase === "P").map((p) => [p.sid, p.polarity || ""]));
  const draft = picks.filter((p) => p.phase === "P");
  if (draft.length !== saved.size) return true;
  return draft.some((p) => saved.get(p.sid) !== (p.polarity ?? ""));
}

/** Whether a saved mechanism has the same planes as a result (to a degree). */
export function sameMechanism(m: FocalMechanismRecord | null, r: FocalResult | null): boolean {
  if (!m || !r) return false;
  const near = (a: number, b: number) => Math.abs(a - b) < 1 || Math.abs(Math.abs(a - b) - 360) < 1;
  const p = r.best;
  return near(m.nodal_plane_1.strike, ((p.strike % 360) + 360) % 360) && near(m.nodal_plane_1.dip, p.dip) && near(m.nodal_plane_1.rake, p.rake);
}

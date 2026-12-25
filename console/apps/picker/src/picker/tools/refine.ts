/**
 * Pick refinement by cross-correlation against reference events: each reference with a pick of the same phase on
 * the same stream gives a shift; a pick's proposal is their CC-weighted median, with the mean CC.
 */
import { weightedMedian, type PhasePick } from "@openkaldera/wavecharts";
import type { CatalogEvent, Volcano } from "../../api";

export type RefineSettings = { filter: string; preMs: number; postMs: number; maxLagMs: number; minCc: number };

/** The window, band and threshold from the volcano's similarity settings (defaults as the similarity service's). */
export function refineSettings(v: Volcano | null): RefineSettings {
  const s = v?.similarity;
  const band = s?.band_hz ?? [2, 10];
  return {
    filter: `bp:${band[0]}:${band[1]}`,
    preMs: (s?.pre_s ?? 0.5) * 1000,
    postMs: Math.min(s?.post_s ?? 4, 4) * 1000,
    maxLagMs: Math.min(s?.max_lag_s ?? 0.5, 0.5) * 1000,
    minCc: Math.min(s?.cc_threshold ?? 0.7, 0.9),
  };
}

export type Pairing = { pickId: string; sid: string; phase: string; refEvent: string; refTime: number; time: number };

/** Each analyst pick against each reference's pick of the same stream and phase. */
export function pairings(picks: PhasePick[], refs: CatalogEvent[]): Pairing[] {
  const out: Pairing[] = [];
  for (const p of picks) {
    for (const r of refs) {
      const q = r.picks.find((x) => x.sid === p.sid && x.phase === p.phase);
      if (q) out.push({ pickId: p.id, sid: p.sid, phase: p.phase, refEvent: r.id, refTime: Date.parse(q.time), time: p.time });
    }
  }
  return out;
}

export type Proposal = { pickId: string; shiftMs: number; cc: number; refs: number; perRef: { event: string; shiftMs: number; cc: number }[] };

export function combine(pairs: Pairing[], results: ({ shiftMs: number; cc: number } | null)[], minCc: number): Map<string, Proposal> {
  const by = new Map<string, { event: string; shiftMs: number; cc: number }[]>();
  pairs.forEach((p, i) => {
    const r = results[i];
    if (!r) return;
    by.set(p.pickId, [...(by.get(p.pickId) ?? []), { event: p.refEvent, shiftMs: r.shiftMs, cc: r.cc }]);
  });
  const out = new Map<string, Proposal>();
  for (const [pickId, all] of by) {
    const good = all.filter((x) => x.cc >= minCc);
    if (good.length === 0) {
      out.set(pickId, { pickId, shiftMs: 0, cc: Math.max(...all.map((x) => x.cc)), refs: 0, perRef: all });
      continue;
    }
    const shift = weightedMedian(good.map((x) => x.shiftMs), good.map((x) => x.cc)) ?? 0;
    out.set(pickId, { pickId, shiftMs: shift, cc: good.reduce((s, x) => s + x.cc, 0) / good.length, refs: good.length, perRef: all });
  }
  return out;
}

/** Picks with the accepted proposals applied (only those with references above the threshold). */
export function applyProposals(picks: PhasePick[], proposals: Map<string, Proposal>, ids: Set<string>): PhasePick[] {
  return picks.map((p) => {
    const q = proposals.get(p.id);
    return q && q.refs > 0 && ids.has(p.id) ? { ...p, time: Math.round(p.time + q.shiftMs) } : p;
  });
}

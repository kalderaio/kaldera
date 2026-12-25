import type { CandidatePick } from "./types";

/** The candidate on one of `sids` nearest `at`, within `tolerance` ms; null for none. */
export function nearestCandidate(candidates: CandidatePick[], sids: string[], at: number, tolerance: number): CandidatePick | null {
  let best: CandidatePick | null = null;
  for (const c of candidates) {
    if (!sids.includes(c.sid)) continue;
    const d = Math.abs(c.time - at);
    if (d <= tolerance && (!best || d < Math.abs(best.time - at))) best = c;
  }
  return best;
}

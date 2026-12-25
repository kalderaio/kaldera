/** Unassociated picks beside the event's: which to draw, taking one into the draft, and how a pick is sent back. */
import type { CandidatePick, PhasePick, SeismoTrack } from "@openkaldera/wavecharts";
import type { Pick, PickInput } from "../api";

const isPhase = (p: string): p is "P" | "S" => p === "P" || p === "S";

/** The stream a pick sits on in the seismogram: its own track, else a derived track that picks for it. */
export function trackFor(sid: string, tracks: SeismoTrack[]): SeismoTrack | null {
  return tracks.find((t) => t.sid === sid && !t.derive) ?? tracks.find((t) => t.pickSid === sid) ?? null;
}

/** The unassociated P and S picks on the shown streams that the draft has not taken. */
export function candidatesOf(picks: Pick[], draft: PhasePick[], tracks: SeismoTrack[]): Pick[] {
  const taken = new Set(draft.map((p) => p.ref).filter(Boolean));
  return picks.filter((p) => p.id && isPhase(p.phase) && !taken.has(p.id) && !p.event_ids.length && !!trackFor(p.sid, tracks));
}

export function asCandidates(picks: Pick[], selected: string | null): CandidatePick[] {
  return picks.map((p) => ({ id: p.id, sid: p.sid, phase: p.phase, time: Date.parse(p.time), selected: p.id === selected }));
}

const polarity = (v: string) => (v === "up" || v === "down" || v === "uncertain" ? v : undefined);

/** The draft's picks with `pick` taken in: it replaces the same phase on its track (one per phase and track). */
export function takePick(draft: PhasePick[], pick: Pick, tracks: SeismoTrack[]): PhasePick[] | null {
  const track = trackFor(pick.sid, tracks);
  if (!track || !isPhase(pick.phase)) return null;
  const next: PhasePick = { id: `pick:${pick.id}`, ref: pick.id, trackId: track.id, sid: pick.sid, phase: pick.phase, time: Date.parse(pick.time), polarity: pick.phase === "P" ? polarity(pick.polarity) : undefined };
  return [...draft.filter((p) => !(p.phase === next.phase && (p.trackId === track.id || p.sid === pick.sid))), next];
}

/**
 * A draft pick as sent on save. A stored pick left as it was goes back with its id and its own values (so it is
 * linked, not copied); one the analyst moved or re-marked keeps the id and is stored anew by the catalogue.
 */
export function pickInput(p: PhasePick, known: Pick[]): PickInput {
  const pol = p.phase === "P" && p.polarity ? { polarity: p.polarity } : {};
  const orig = p.ref ? known.find((k) => k.id === p.ref) : undefined;
  if (!orig) return { sid: p.sid, phase: p.phase, time: new Date(p.time).toISOString(), mode: "manual", ...pol };
  const same = Date.parse(orig.time) === p.time && (orig.polarity || "") === (p.phase === "P" ? (p.polarity ?? "") : orig.polarity || "");
  if (same) {
    return {
      id: orig.id,
      sid: orig.sid,
      phase: orig.phase,
      time: orig.time,
      mode: orig.mode || "manual",
      ...(orig.polarity ? { polarity: orig.polarity } : {}),
      ...(orig.onset ? { onset: orig.onset } : {}),
      ...(orig.uncertainty_s != null ? { uncertainty_s: orig.uncertainty_s } : {}),
      ...(orig.probability != null ? { probability: orig.probability } : {}),
      ...(orig.method ? { method: orig.method } : {}),
    };
  }
  return { id: orig.id, sid: p.sid, phase: p.phase, time: new Date(p.time).toISOString(), mode: "manual", ...(orig.onset ? { onset: orig.onset } : {}), ...pol };
}

/** After a save: each draft pick takes the id the catalogue stored it under, so the next save links it again. */
export function adoptIds(draft: PhasePick[], stored: Pick[]): PhasePick[] {
  return draft.map((p) => {
    const s = stored.find((x) => x.id && x.sid === p.sid && x.phase === p.phase && Math.abs(Date.parse(x.time) - p.time) < 1);
    return s && s.id !== p.ref ? { ...p, ref: s.id } : p;
  });
}

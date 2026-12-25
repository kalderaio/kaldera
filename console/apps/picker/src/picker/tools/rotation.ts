/**
 * The seismogram rotated to Z, R, T: each station with both horizontals among the tracks shows radial and
 * transverse in their place, for its back-azimuth (from the location, else from particle motion).
 */
import type { SeismoTrack } from "@openkaldera/wavecharts";

export type HorizontalPair = { station: string; base: string; h1: SeismoTrack; h2: SeismoTrack; z: string | null };

const comp = (sid: string) => sid.slice(-1);
const base = (sid: string) => sid.slice(0, -1);

/** Pairs of horizontals (N and E, or 1 and 2) of the same instrument among the tracks. */
export function horizontalPairs(tracks: SeismoTrack[], available: string[] = []): HorizontalPair[] {
  const out: HorizontalPair[] = [];
  const seen = new Set<string>();
  for (const t of tracks) {
    const b = base(t.sid);
    if (seen.has(b) || !"NE12".includes(comp(t.sid))) continue;
    const h1 = tracks.find((x) => base(x.sid) === b && (comp(x.sid) === "N" || comp(x.sid) === "1"));
    const h2 = tracks.find((x) => base(x.sid) === b && (comp(x.sid) === "E" || comp(x.sid) === "2"));
    if (!h1 || !h2) continue;
    seen.add(b);
    const z = [...tracks.map((x) => x.sid), ...available].find((s) => base(s) === b && comp(s) === "Z") ?? null;
    const m = /^FDSN:[^_]+_([^_]+)_/.exec(t.sid);
    out.push({ station: m ? m[1]! : t.sid, base: b, h1, h2, z });
  }
  return out;
}

/** The data id of a derived component: unique per back-azimuth, so a new one is computed afresh. */
export const rotatedSid = (b: string, c: "R" | "T", baz: number) => `${b}${c}@${baz.toFixed(1)}`;

/** The tracks with each pair that has a back-azimuth replaced by its radial and transverse. */
export function rotateTracks(tracks: SeismoTrack[], pairs: HorizontalPair[], baz: Map<string, number>): SeismoTrack[] {
  const out: SeismoTrack[] = [];
  for (const t of tracks) {
    const p = pairs.find((x) => x.h1.id === t.id || x.h2.id === t.id);
    const b = p ? baz.get(p.base) : undefined;
    if (!p || b === undefined) {
      out.push(t);
      continue;
    }
    if (t.id !== p.h1.id) continue;
    const pair = { r: rotatedSid(p.base, "R", b), t: rotatedSid(p.base, "T", b) };
    for (const [c, src] of [["R", p.h1], ["T", p.h2]] as const) {
      out.push({
        id: `${src.id}~${c}`,
        sid: pair[c === "R" ? "r" : "t"],
        label: t.label.replace(/.$/, c),
        gain: src.gain,
        gainUnit: src.gainUnit,
        pickSid: src.sid,
        derive: { kind: "rotate", component: c, h1: p.h1.sid, h2: p.h2.sid, backAzimuth: b, pair },
      });
    }
  }
  return out;
}

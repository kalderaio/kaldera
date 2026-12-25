import type { MediaStream } from "@openkaldera/sdk";
import { isStill } from "../model";

export type KindFilter = "all" | "still" | "clip";
export const KINDS: KindFilter[] = ["all", "still", "clip"];

/** `cams` null means every camera; "none" in the address means none chosen. */
export type GalleryQuery = { cams: string[] | null; from: string | null; to: string | null; kind: KindFilter; at: string | null };

const validTime = (v: string | null) => (v && !Number.isNaN(Date.parse(v)) ? v : null);

export function parseQuery(p: URLSearchParams): GalleryQuery {
  const cams = p.getAll("cam");
  const kind = p.get("kind");
  return {
    cams: cams.length === 0 ? null : cams.filter((c) => c !== "none"),
    from: validTime(p.get("from")),
    to: validTime(p.get("to")),
    kind: kind === "still" || kind === "clip" ? kind : "all",
    at: validTime(p.get("at")),
  };
}

/** Applies `patch` to the address, leaving other parameters alone. */
export function writeQuery(prev: URLSearchParams, patch: Partial<GalleryQuery>): URLSearchParams {
  const p = new URLSearchParams(prev);
  if ("cams" in patch) {
    p.delete("cam");
    if (patch.cams) {
      if (patch.cams.length === 0) p.append("cam", "none");
      for (const c of patch.cams) p.append("cam", c);
    }
  }
  for (const k of ["from", "to", "at"] as const) {
    if (!(k in patch)) continue;
    const v = patch[k];
    if (v) p.set(k, v);
    else p.delete(k);
  }
  if ("kind" in patch) {
    if (patch.kind && patch.kind !== "all") p.set("kind", patch.kind);
    else p.delete("kind");
  }
  return p;
}

/** The cameras searched: those chosen (all when none is named), of the kind asked for. */
export function searched(all: MediaStream[], q: GalleryQuery): MediaStream[] {
  return all.filter((s) => (q.cams === null || q.cams.includes(s.sid)) && (q.kind === "all" || (q.kind === "still") === isStill(s)));
}

/** Toggling one camera out of "all" names every other one. */
export function toggleCam(all: string[], cams: string[] | null, sid: string): string[] | null {
  const now = cams ?? all;
  const next = now.includes(sid) ? now.filter((x) => x !== sid) : [...now, sid];
  return next.length === all.length && all.every((s) => next.includes(s)) ? null : next;
}

/** A window of `minutes` either side of a moment. */
export function around(at: string, minutes = 30): { from: string; to: string } {
  const t = Date.parse(at);
  return { from: new Date(t - minutes * 60_000).toISOString(), to: new Date(t + minutes * 60_000).toISOString() };
}

/** The window shown: the address's, else the last `hours` before `now`. */
export function windowOf(q: GalleryQuery, now: number, hours = 24): { from: string; to: string } {
  return { from: q.from ?? new Date(now - hours * 3600_000).toISOString(), to: q.to ?? new Date(now).toISOString() };
}

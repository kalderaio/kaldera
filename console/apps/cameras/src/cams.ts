import type { LiveFeed, MediaStream } from "@openkaldera/sdk";
import type { Freshness } from "@openkaldera/ui";
import { cameraName, cameraState, isStill } from "./model";

export type CamKind = "live" | "still" | "clip";

/** A live feed or a recorded stream (stills or clips), under one key: "feed:<id>" or the stream's sid. */
export type Cam = {
  key: string;
  name: string;
  /** The place's label: a station's code, else the site's name. */
  place: string;
  kind: CamKind;
  /** The station whose recorded streams belong with this camera, if it is at one. */
  station: string | null;
  feed?: LiveFeed;
  stream?: MediaStream;
};

export type SiteLite = { id: string; kind: string; code?: string | null; display_name: string };

export const feedKey = (id: string) => `feed:${id}`;
export const isFeedKey = (key: string) => key.startsWith("feed:");

const ORDER: Record<CamKind, number> = { live: 0, still: 1, clip: 2 };

/** Sorted by place, then live before stills before clips, then name. */
export function camerasOf(feeds: LiveFeed[], streams: MediaStream[], sites: SiteLite[] | null): Cam[] {
  const byId = new Map((sites ?? []).map((s) => [s.id, s]));
  const out: Cam[] = [];
  for (const f of feeds) {
    const site = byId.get(f.site_id);
    const station = site?.kind === "station" && site.code ? site.code : null;
    out.push({ key: feedKey(f.id), name: f.label, place: site ? (station ?? site.display_name) : f.site_id, kind: "live", station, feed: f });
  }
  for (const s of streams) out.push({ key: s.sid, name: cameraName(s), place: s.station, kind: isStill(s) ? "still" : "clip", station: s.station, stream: s });
  return out.sort((a, b) => a.place.localeCompare(b.place) || ORDER[a.kind] - ORDER[b.kind] || a.name.localeCompare(b.name));
}

/** Recorded streams at the camera's station, stills first. */
export function recordedFor(cam: Cam | undefined, all: Cam[]): MediaStream[] {
  if (!cam?.station) return cam?.stream ? [cam.stream] : [];
  return all.filter((c) => c.stream && c.station === cam.station).sort((a, b) => ORDER[a.kind] - ORDER[b.kind]).map((c) => c.stream!);
}

/** The stills that stand in for a live feed until it plays: the feed's own choice, else its station's first. */
export function stillFor(cam: Cam | undefined, all: Cam[]): MediaStream | undefined {
  if (!cam?.feed) return undefined;
  if (cam.feed.still_sid) return all.find((c) => c.stream?.sid === cam.feed!.still_sid)?.stream;
  return recordedFor(cam, all).find(isStill);
}

/** The live feed at the camera's station, if there is one. */
export function liveFor(cam: Cam | undefined, all: Cam[]): Cam | undefined {
  if (!cam) return undefined;
  if (cam.kind === "live") return cam;
  return all.find((c) => c.kind === "live" && c.station !== null && c.station === cam.station);
}

export function groupByPlace(list: Cam[]): [string, Cam[]][] {
  const out = new Map<string, Cam[]>();
  for (const c of list) out.set(c.place, [...(out.get(c.place) ?? []), c]);
  return [...out];
}

/** The camera after (or before) `key` in the list, wrapping. */
export function stepCamera(list: Cam[], key: string | null, by: 1 | -1): Cam | undefined {
  if (list.length === 0) return undefined;
  const i = list.findIndex((c) => c.key === key);
  if (i < 0) return list[0];
  return list[(i + by + list.length) % list.length];
}

export type StatusLabel = "live" | "stale" | "offline" | "waiting" | "onDemand";
export type CamStatus = { status: Freshness; label: StatusLabel; at: string | null };

const STREAM_LABEL: Record<Freshness, StatusLabel> = { ok: "live", late: "stale", stopped: "offline", unknown: "waiting" };

/** A recorded stream by the age of its newest file; a live feed by the relay (an idle feed waits for a viewer). */
export function camStatus(c: Cam, now: number, relayDown: boolean): CamStatus {
  if (c.stream) {
    const status = cameraState(c.stream, now);
    return { status, label: STREAM_LABEL[status], at: c.stream.latest?.start ?? null };
  }
  if (relayDown || !c.feed?.state) return { status: "stopped", label: "offline", at: null };
  return c.feed.state.ready ? { status: "ok", label: "live", at: null } : { status: "unknown", label: "onDemand", at: null };
}

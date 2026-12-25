import type { LiveFeed, MediaStream } from "@openkaldera/sdk";

/** A camera in the panel: a live feed (with its station's still for when video is off), or a stills stream alone. */
export type DockCam = { key: string; name: string; station: string | null; feed: LiveFeed | null; still: MediaStream | null };

type Site = { id: string; kind: string; code?: string | null; display_name: string };

const thermal = (s: MediaStream) => /_T$/.test(s.sid) || /thermal/i.test(s.sensor);

export function stillName(s: Pick<MediaStream, "sensor" | "station" | "sid">): string {
  if (s.sensor) return s.sensor;
  return `${s.station} ${s.sid.replace(/^FDSN:/, "").split("_").slice(2).join("")}`.trim();
}

/**
 * Each live feed with a still of its station (visible light before thermal); the stills left over are cameras of
 * their own. Stations the seismogram shows come first, then live before stills.
 */
export function dockCameras(feeds: LiveFeed[], stills: MediaStream[], sites: Site[] | null, prefer: string[] = []): DockCam[] {
  const byId = new Map((sites ?? []).map((s) => [s.id, s]));
  const free = [...stills].filter((s) => s.kind === "image").sort((a, b) => Number(thermal(a)) - Number(thermal(b)) || a.sid.localeCompare(b.sid));
  const out: DockCam[] = [];
  for (const f of feeds) {
    const site = byId.get(f.site_id);
    const station = site?.kind === "station" && site.code ? site.code : null;
    const i = station ? free.findIndex((s) => s.station === station) : -1;
    const still = i >= 0 ? free.splice(i, 1)[0]! : null;
    out.push({ key: `feed:${f.id}`, name: f.label, station, feed: f, still });
  }
  for (const s of free) out.push({ key: s.sid, name: stillName(s), station: s.station, feed: null, still: s });
  const rank = (c: DockCam) => {
    const i = c.station ? prefer.indexOf(c.station) : -1;
    return i < 0 ? prefer.length : i;
  };
  return out.sort((a, b) => rank(a) - rank(b) || Number(!a.feed) - Number(!b.feed) || Number(!a.station) - Number(!b.station) || (a.station ?? "").localeCompare(b.station ?? "") || a.name.localeCompare(b.name));
}

/** Stills before clips, visible light before thermal. */
export function galleryStreams(streams: MediaStream[]): MediaStream[] {
  return [...streams].sort((a, b) => Number(a.kind !== "image") - Number(b.kind !== "image") || Number(thermal(a)) - Number(thermal(b)) || a.sid.localeCompare(b.sid));
}

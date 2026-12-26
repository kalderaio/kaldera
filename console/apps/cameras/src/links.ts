import { recordedFor, type Cam } from "./cams";
import { around } from "./gallery/query";
import { firstHour, localDay } from "./model";

/** Paths relative to the app's base. */
export function liveHref(key: string | null, at: string | null = null): string {
  const p = new URLSearchParams();
  if (key) p.set("cam", key);
  if (at) p.set("at", at);
  return p.size ? `live?${p}` : "live";
}

/** The camera's recorded streams (a live feed's are its station's), around `at` when given. */
export function galleryHref(cam: Cam | undefined, all: Cam[], at: string | null = null): string {
  const p = new URLSearchParams();
  for (const s of recordedFor(cam, all)) p.append("cam", s.sid);
  if (at) {
    const w = around(at);
    p.set("from", w.from);
    p.set("to", w.to);
    p.set("at", at);
  }
  return p.size ? `gallery?${p}` : "gallery";
}

/** Every camera around one moment. */
export function momentHref(at: string): string {
  const w = around(at);
  return `gallery?${new URLSearchParams({ from: w.from, to: w.to, at })}`;
}

/** A camera's first recorded stream, or its live feed, as the gallery's selection comes back to the live page. */
export function camFromSids(sids: string[] | null, all: Cam[]): Cam | undefined {
  if (!sids || sids.length === 0) return undefined;
  const first = all.find((c) => c.key === sids[0]);
  return all.find((c) => c.kind === "live" && first?.station && c.station === first.station) ?? first;
}

export const cameraPath = (sid: string) => `camera/${encodeURIComponent(sid)}`;

/** A camera's page on the hour that holds `at`. */
export function cameraAtHref(sid: string, at: string): string {
  const t = Date.parse(at);
  const day = localDay(t);
  return `${cameraPath(sid)}?${new URLSearchParams({ day, hour: String(Math.floor((t - firstHour(day)) / 3600_000)) })}`;
}

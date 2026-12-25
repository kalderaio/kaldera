import { useMemo } from "react";
import { hasGeo, useNetwork } from "@openkaldera/registry";
import { useLiveFeeds, useMediaStreams } from "@openkaldera/sdk";
import { distanceM, type LonLat } from "../model/geo";

export type CameraRef = { key: string; name: string; place: string; km: number; live: boolean };

/** Every camera the platform knows with a position: live feeds at their site, recorded streams at their station. */
export function useCameras(enabled = true) {
  const net = useNetwork();
  const feeds = useLiveFeeds();
  const streams = useMediaStreams();
  return useMemo(() => {
    if (!enabled) return [];
    const sites = net.data?.sites ?? [];
    const byId = new Map(sites.map((s) => [s.id, s]));
    const byCode = new Map(sites.filter((s) => s.kind === "station" && s.code).map((s) => [s.code, s]));
    const out: (Omit<CameraRef, "km"> & LonLat)[] = [];
    for (const f of feeds.data?.feeds ?? []) {
      const s = byId.get(f.site_id);
      if (s && hasGeo(s.placement)) out.push({ key: `feed:${f.id}`, name: f.label, place: s.display_name, live: true, lon: s.placement.lon, lat: s.placement.lat });
    }
    for (const m of streams.data ?? []) {
      const s = byCode.get(m.station);
      if (s && hasGeo(s.placement) && m.kind === "image") out.push({ key: m.sid, name: m.sid.split("_").slice(-3).join(" "), place: s.display_name, live: false, lon: s.placement.lon, lat: s.placement.lat });
    }
    return out;
  }, [enabled, net.data, feeds.data, streams.data]);
}

/** The camera nearest a position, live feeds first when they are as near. */
export function nearestCamera(cams: (Omit<CameraRef, "km"> & LonLat)[], at: LonLat): CameraRef | null {
  let best: CameraRef | null = null;
  for (const c of cams) {
    const km = distanceM(c, at) / 1000;
    if (!best || km < best.km - 0.2 || (Math.abs(km - best.km) <= 0.2 && c.live && !best.live)) best = { key: c.key, name: c.name, place: c.place, km: Math.round(km * 10) / 10, live: c.live };
  }
  return best;
}

export const cameraHref = (key: string) => `/cameras/live?${new URLSearchParams({ cam: key })}`;

/** The cameras app's gallery around a moment, for photos of an event. */
export function galleryHref(at: string, key?: string | null) {
  const t = Date.parse(at);
  const p = new URLSearchParams({ from: new Date(t - 30 * 60_000).toISOString(), to: new Date(t + 90 * 60_000).toISOString(), at: new Date(t).toISOString() });
  if (key && !key.startsWith("feed:")) p.set("cam", key);
  return `/cameras/gallery?${p}`;
}

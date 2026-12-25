import { useMemo } from "react";
import { hasGeo, useNetwork } from "@openkaldera/registry";
import { useStations } from "../api/client";
import type { Station } from "../api/schemas";

/**
 * The processed stations placed where the registry says they are (the registry is the source of truth for
 * positions; the service's own coordinates are the fallback, e.g. for a reference station outside the registry),
 * and the volcano with its registry name.
 */
export function useDfmNetwork() {
  const q = useStations();
  const net = useNetwork();
  const data = useMemo(() => {
    if (!q.data) return null;
    const doc = net.data;
    const sites = new Map((doc?.sites ?? []).filter((s) => s.kind === "station" && s.code).map((s) => [s.code!, s]));
    const stations: (Station & { siteName: string | null })[] = q.data.stations.map((s) => {
      const site = sites.get(s.code);
      const p = site?.placement;
      return p && hasGeo(p) ? { ...s, lon: p.lon, lat: p.lat, siteName: site.display_name } : { ...s, siteName: site?.display_name ?? null };
    });
    const v = doc?.volcanoes.find((x) => x.id === q.data.volcano.id) ?? doc?.volcanoes[0];
    const vp = v?.placement;
    const volcano = vp && hasGeo(vp) ? { id: v.id, name: v.display_name, lon: vp.lon, lat: vp.lat } : { id: q.data.volcano.id, name: q.data.volcano.id, lon: q.data.volcano.lon, lat: q.data.volcano.lat };
    return { stations, volcano, monitoring: stations.filter((s) => s.role === "monitoring") };
  }, [q.data, net.data]);
  return { data, isPending: q.isPending, error: q.error, refetch: q.refetch };
}

import { useMemo } from "react";
import { hasGeo, useNetwork } from "@openkaldera/registry";
import { useDetectors, useFlowEvents, useGauges, useOverview, usePoints, useRivers } from "../api/client";
import type { Detector, Gauge } from "../api/schemas";
import { useVolcano } from "./frame";

/**
 * Everything the overview and the flow and rain pages share: the volcano from the registry, its rivers with their
 * places, gauges and detectors (placed where the registry says when they are registry sites), and the live state.
 */
export function useLaharData() {
  const v = useVolcano();
  const id = v.volcano?.id ?? null;
  const rivers = useRivers(id);
  const points = usePoints();
  const gauges = useGauges();
  const detectors = useDetectors();
  const overview = useOverview(id);
  const events = useFlowEvents();
  const net = useNetwork();

  const data = useMemo(() => {
    if (!v.volcano || !rivers.data || !points.data || !gauges.data || !detectors.data || !overview.data || !events.data) return null;
    const ids = new Set(rivers.data.map((r) => r.id));
    const sites = new Map((net.data?.sites ?? []).map((s) => [s.id, s]));
    const place = <T extends Gauge | Detector>(x: T): T & { inRegistry: boolean; siteName: string | null } => {
      const s = x.site_id ? sites.get(x.site_id) : undefined;
      const at = s && hasGeo(s.placement) ? { lon: s.placement.lon, lat: s.placement.lat } : {};
      return Object.assign({}, x, at, { inRegistry: !!s, siteName: s?.display_name ?? null });
    };
    return {
      volcano: v.volcano,
      rivers: rivers.data,
      points: points.data.filter((p) => ids.has(p.river_id)),
      gauges: gauges.data.filter((g) => g.river_ids.length === 0 || g.river_ids.some((r) => ids.has(r))).map(place),
      detectors: detectors.data.filter((d) => ids.has(d.river_id)).map(place),
      overview: overview.data,
      events: events.data.filter((e) => ids.has(e.river_id)),
    };
  }, [v.volcano, rivers.data, points.data, gauges.data, detectors.data, overview.data, events.data, net.data]);

  const queries = [rivers, points, gauges, detectors, overview, events];
  return {
    data,
    volcano: v.volcano,
    noVolcano: !v.pending && !v.volcano,
    pending: v.pending || queries.some((q) => q.isPending),
    error: queries.find((q) => q.error)?.error ?? null,
    refetch: () => queries.forEach((q) => void q.refetch()),
  };
}

export type LaharData = NonNullable<ReturnType<typeof useLaharData>["data"]>;

/** The gauges serving a river, with their current state, for the river drawings. */
export const riverGauges = (d: LaharData, river: string) =>
  d.gauges.filter((g) => g.active && g.river_ids.includes(river)).map((g) => ({ gauge: g, status: d.overview.gauges.find((s) => s.gauge_id === g.id) }));

import { useMemo } from "react";
import { GeoMap, type MapKind, type MapLink, type MapOverlay, type MapPoint } from "@openkaldera/ui";
import { useNetwork } from "@openkaldera/registry";
import type { Condition, Coverage, TwinGraph } from "../api/schemas";
import { cellCentre } from "../model/coverage";
import { conditionText, FRESH, reasonText, useTT } from "./condition";

const MAP_KIND: Partial<Record<string, MapKind>> = { station: "station", post: "post", office: "office", repeater: "post" };

/** Each link's two ends on the map: the place that needs it and the place it relays to. */
export function linkEnds(g: TwinGraph): Map<string, { from: string; to: string }> {
  const out = new Map<string, { from: string; to: string }>();
  for (const n of g.nodes.filter((x) => x.kind === "link")) {
    const from = g.edges.find((e) => e.to === n.id && (e.role === "telemetry" || e.role === "uplink"))?.from;
    const to = g.edges.find((e) => e.from === n.id && e.role === "relay")?.to;
    if (from && to) out.set(n.id, { from, to });
  }
  return out;
}

export function NetworkMap({
  graph,
  conditions,
  reasons,
  selected,
  onSelect,
  label,
  underlay,
  overlay,
}: {
  graph: TwinGraph;
  conditions: Map<string, Condition>;
  reasons?: Map<string, string[]>;
  selected?: string | null;
  onSelect?: (id: string) => void;
  label: string;
  underlay?: MapOverlay;
  overlay?: MapOverlay;
}) {
  const t = useTT();
  const net = useNetwork();
  const nameOf = (id: string) => graph.nodes.find((n) => n.id === id)?.label ?? id;
  const volcano = net.data?.volcanoes.find((v) => v.placement.kind === "geo" && typeof v.placement.lon === "number");
  const points = useMemo<MapPoint[]>(() => {
    const out: MapPoint[] = [];
    if (volcano) out.push({ id: `volcano:${volcano.id}`, name: volcano.display_name, kind: "volcano", status: "facility", lon: volcano.placement.lon!, lat: volcano.placement.lat!, faint: true });
    for (const n of graph.nodes) {
      const kind = MAP_KIND[n.kind];
      if (!kind || n.lon === null || n.lat === null) continue;
      const c = conditions.get(n.id) ?? "unknown";
      const why = (reasons?.get(n.id) ?? []).map((r) => reasonText(t, r, nameOf)).join(", ");
      out.push({
        id: n.id,
        name: n.kind === "station" ? `${n.label} · ${n.sub}` : n.label,
        kind,
        status: kind === "station" ? (c === "down" ? "offline" : "online") : "facility",
        freshness: kind === "station" || c !== "ok" ? FRESH[c] : undefined,
        detail: [conditionText(t, c), why].filter(Boolean).join(" · "),
        lon: n.lon,
        lat: n.lat,
      });
    }
    return out;
  }, [graph, conditions, reasons, volcano, t]); // eslint-disable-line react-hooks/exhaustive-deps
  const links = useMemo<MapLink[]>(() => {
    const ends = linkEnds(graph);
    return graph.nodes
      .filter((n) => n.kind === "link" && ends.has(n.id))
      .map((n) => {
        const c = conditions.get(n.id) ?? "unknown";
        return { id: n.id, fromId: ends.get(n.id)!.from, toId: ends.get(n.id)!.to, kind: n.link_kind, status: FRESH[c], detail: `${n.label} · ${conditionText(t, c)}` };
      });
  }, [graph, conditions, t]);
  return <GeoMap label={label} points={points} links={links} hiddenCount={0} selectedId={selected ?? null} onSelect={onSelect} underlay={underlay} overlay={overlay} />;
}

const CELL_FILL = ["transparent", "var(--c-warn)", "var(--c-info)", "var(--c-ok)"];
const CELL_OPACITY = [0, 0.14, 0.22, 0.3];

/** Detection and location capability as shaded cells under the stations. */
export function coverageUnderlay(cov: Coverage, which: "before" | "after"): MapOverlay {
  const cells = cov[which];
  const g = cov.grid;
  return ({ project }) => (
    <g aria-hidden>
      {cells.map((q, i) => {
        if (!q) return null;
        const c = cellCentre(g, i);
        const a = project({ lon: c.lon - g.dlon / 2, lat: c.lat + g.dlat / 2 });
        const b = project({ lon: c.lon + g.dlon / 2, lat: c.lat - g.dlat / 2 });
        return <rect key={i} x={a.x} y={a.y} width={Math.max(0.5, b.x - a.x)} height={Math.max(0.5, b.y - a.y)} fill={CELL_FILL[q]} opacity={CELL_OPACITY[q]} />;
      })}
    </g>
  );
}

/**
 * Layout for the network topology: organisation and units → networks and volcanoes → places (offices,
 * posts, stations) → instruments → channels. Links between places are drawn as dashed edges. Rooms are left out;
 * they belong to the floor plan.
 */
import type { NetworkDocument } from "./schema";
import { format } from "@openkaldera/i18n";
import { registryMessages } from "./messages";
import { siteLabel, KIND_LABEL } from "./sites";

export type TopoKind =
  | "organization"
  | "unit"
  | "network"
  | "volcano"
  | "office"
  | "post"
  | "station"
  | "repeater"
  | "depot"
  | "instrument"
  | "channel";

export type TopoNode = { id: string; kind: TopoKind; label: string; sub: string; column: number; row: number; x: number; y: number };
export type TopoEdge = { from: string; to: string; kind: "contains" | "monitors" | "linked" | "hosts" };

/** Column headings, by column index, in the current locale. */
export const COLUMNS = [0, 1, 2, 3, 4] as const;
export const columnLabel = (c: number): string => format(registryMessages, `column.${c}` as never);

const COL_W = 210;
const ROW_H = 74;
const PAD_X = 24;
const PAD_Y = 52;
// Places are ordered office, posts, repeaters, depots, stations, so routes read top to bottom.
const PLACE_ORDER: Record<string, number> = { office: 0, post: 1, repeater: 2, depot: 3, station: 4 };

export function layoutTopology(d: NetworkDocument): { nodes: TopoNode[]; edges: TopoEdge[]; width: number; height: number } {
  const raw: (Omit<TopoNode, "x" | "y" | "row"> & { order: string })[] = [];
  const edges: TopoEdge[] = [];
  const push = (n: Omit<TopoNode, "x" | "y" | "row">, order = n.id) => raw.push({ ...n, order });

  push({ id: d.organization.id, kind: "organization", label: d.organization.display_name, sub: "Organisation", column: 0 });
  for (const u of d.units) {
    push({ id: u.id, kind: "unit", label: u.display_name, sub: "Observatory", column: 0 });
    edges.push({ from: d.organization.id, to: u.id, kind: "contains" });
  }
  for (const v of d.volcanoes) {
    push({ id: v.id, kind: "volcano", label: v.display_name, sub: `GVP ${v.gvp_number}`, column: 1 });
  }
  for (const n of d.networks) {
    push({ id: n.id, kind: "network", label: `${n.code} · ${n.display_name}`, sub: "Network", column: 1 });
    edges.push({ from: d.organization.id, to: n.id, kind: "contains" });
    for (const v of n.volcano_ids) edges.push({ from: v, to: n.id, kind: "monitors" });
  }
  const placeIds = new Set<string>();
  for (const s of d.sites) {
    if (s.kind === "room") continue;
    placeIds.add(s.id);
    const sub = s.kind === "station" ? (s.planned_only ? format(registryMessages, "stationPlanned", { name: s.display_name }) : s.display_name) : KIND_LABEL[s.kind];
    push({ id: s.id, kind: s.kind as TopoKind, label: siteLabel(s), sub, column: 2 }, `${PLACE_ORDER[s.kind] ?? 9}-${s.id}`);
    if (s.kind === "station") {
      const net = d.networks.find((n) => n.code === s.network_code);
      if (net) edges.push({ from: net.id, to: s.id, kind: "contains" });
    } else if (s.owner_unit_id) {
      edges.push({ from: s.owner_unit_id, to: s.id, kind: "contains" });
    }
  }
  for (const i of d.instruments) {
    push({ id: i.id, kind: "instrument", label: i.model, sub: `${i.kind} · ${i.serial}`, column: 3 });
    edges.push({ from: i.site_id, to: i.id, kind: "hosts" });
  }
  for (const c of d.sensor_channels) {
    push({ id: c.id, kind: "channel", label: c.code, sub: `${c.unit} · ${c.sample_rate_hz} Hz`, column: 4 });
    edges.push({ from: c.instrument_id, to: c.id, kind: "hosts" });
  }
  for (const l of d.links) {
    if (placeIds.has(l.from_site_id) && placeIds.has(l.to_site_id)) edges.push({ from: l.from_site_id, to: l.to_site_id, kind: "linked" });
  }

  // Rows: sort within each column so the layout is the same on every load.
  const byColumn = new Map<number, typeof raw>();
  for (const n of raw) {
    const list = byColumn.get(n.column) ?? [];
    list.push(n);
    byColumn.set(n.column, list);
  }
  const nodes: TopoNode[] = [];
  let maxRows = 1;
  for (const [column, list] of [...byColumn.entries()].sort((a, b) => a[0] - b[0])) {
    list.sort((a, b) => a.order.localeCompare(b.order));
    maxRows = Math.max(maxRows, list.length);
    list.forEach(({ order: _order, ...n }, row) => nodes.push({ ...n, row, x: PAD_X + column * COL_W, y: PAD_Y + row * ROW_H }));
  }
  return {
    nodes,
    edges,
    width: PAD_X * 2 + 4 * COL_W + 180,
    height: PAD_Y + maxRows * ROW_H + 24,
  };
}

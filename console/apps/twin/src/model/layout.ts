/**
 * Columns for the dependency diagram, reading left to right along the data path: stations, what they need, what that
 * needs, and the gateways and platform at the end. A node sits one column right of its furthest dependent; rows
 * follow the average row of the dependents, so most edges run straight.
 */
import type { TwinGraph } from "../api/schemas";

export type Placed = { id: string; column: number; row: number; x: number; y: number };
export const NODE_W = 168;
export const NODE_H = 44;
const GAP_X = 28;
const GAP_Y = 10;

export function layoutDiagram(g: TwinGraph, hidden: Set<string> = new Set()): { nodes: Placed[]; width: number; height: number; columns: number } {
  const nodes = g.nodes.filter((n) => !hidden.has(n.id));
  const ids = new Set(nodes.map((n) => n.id));
  const edges = g.edges.filter((e) => ids.has(e.from) && ids.has(e.to));
  const dependentsOf = new Map<string, string[]>();
  for (const e of edges) dependentsOf.set(e.to, [...(dependentsOf.get(e.to) ?? []), e.from]);

  const col = new Map<string, number>();
  const visiting = new Set<string>();
  const columnOf = (id: string): number => {
    if (col.has(id)) return col.get(id)!;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const ds = dependentsOf.get(id) ?? [];
    const c = ds.length ? Math.max(...ds.map((d) => columnOf(d) + 1)) : 0;
    visiting.delete(id);
    col.set(id, c);
    return c;
  };
  for (const n of nodes) columnOf(n.id);
  // Gateways and the platform close the path, after everything they are carried through.
  const kindOf = new Map(nodes.map((n) => [n.id, n.kind]));
  const others = nodes.filter((n) => n.kind !== "gateway" && n.kind !== "platform" && n.kind !== "power").map((n) => col.get(n.id)!);
  const end = others.length ? Math.max(...others) : 0;
  for (const n of nodes) {
    if (n.kind === "gateway") col.set(n.id, end + 1);
    if (n.kind === "platform") col.set(n.id, end + 2);
  }
  for (const n of nodes) {
    if (n.kind !== "power") continue;
    const ds = dependentsOf.get(n.id) ?? [];
    col.set(n.id, ds.length ? Math.max(...ds.map((d) => col.get(d)!)) + 1 : end + 1);
  }

  const columns = Math.max(0, ...col.values()) + 1;
  const byCol: string[][] = Array.from({ length: columns }, () => []);
  for (const n of nodes) byCol[col.get(n.id)!]!.push(n.id);
  const tallest = Math.max(1, ...byCol.map((l) => l.length));
  const height = tallest * (NODE_H + GAP_Y) - GAP_Y;
  const yOf = new Map<string, number>();
  const placed: Placed[] = [];
  const kindRank = (id: string) => (kindOf.get(id) === "power" ? 1 : 0);
  byCol.forEach((list, c) => {
    const centre = (id: string) => {
      const ds = (dependentsOf.get(id) ?? []).filter((d) => yOf.has(d) && col.get(d)! < c);
      return ds.length ? ds.reduce((s, d) => s + yOf.get(d)!, 0) / ds.length : 1e9;
    };
    list.sort((a, b) => centre(a) - centre(b) || kindRank(a) - kindRank(b) || a.localeCompare(b));
    const offset = ((tallest - list.length) * (NODE_H + GAP_Y)) / 2;
    list.forEach((id, r) => {
      const y = offset + r * (NODE_H + GAP_Y);
      yOf.set(id, y);
      placed.push({ id, column: c, row: r, x: c * (NODE_W + GAP_X), y });
    });
  });
  return { nodes: placed, width: columns * (NODE_W + GAP_X) - GAP_X, height, columns };
}

/**
 * Failure propagation over the dependency graph. A node is down when it failed itself or when every member of one of
 * its dependency groups is down; it is degraded when it lost part of a group (redundancy gone) but still works.
 * Degraded does not propagate: what still works keeps its dependents working.
 */
import type { TwinGraph } from "../api/schemas";
import { dependencyGroups } from "./graph";

export type Effect = { effect: "down" | "degraded"; path: string[] };

export function propagate(g: TwinGraph, failed: Iterable<string>): Map<string, Effect> {
  const roots = new Set(failed);
  const groups = dependencyGroups(g);
  const down = new Map<string, string[]>();
  for (const r of roots) down.set(r, [r]);

  // Fixpoint: a node goes down once a whole group of its dependencies is down. Cycles cannot hold each other down.
  let changed = true;
  while (changed) {
    changed = false;
    for (const n of g.nodes) {
      if (down.has(n.id)) continue;
      for (const deps of groups.get(n.id)?.values() ?? []) {
        if (deps.length > 0 && deps.every((d) => down.has(d))) {
          down.set(n.id, [n.id, ...down.get(deps[0]!)!]);
          changed = true;
          break;
        }
      }
    }
  }

  const out = new Map<string, Effect>();
  for (const [id, path] of down) out.set(id, { effect: "down", path });
  for (const n of g.nodes) {
    if (down.has(n.id)) continue;
    for (const deps of groups.get(n.id)?.values() ?? []) {
      const lost = deps.find((d) => down.has(d));
      if (lost) {
        out.set(n.id, { effect: "degraded", path: [n.id, ...down.get(lost)!] });
        break;
      }
    }
  }
  return out;
}

/** The channels lost when the given nodes fail: every channel of a station that goes down. */
export function channelsLost(g: TwinGraph, effects: Map<string, Effect>): string[] {
  return g.nodes.filter((n) => n.kind === "station" && effects.get(n.id)?.effect === "down").flatMap((n) => n.channels);
}

/** Nodes whose failure alone takes at least one station down, with how many: the single points of failure. */
export function singlePoints(g: TwinGraph): { id: string; stations: number }[] {
  const stations = g.nodes.filter((n) => n.kind === "station");
  const out: { id: string; stations: number }[] = [];
  for (const n of g.nodes) {
    if (n.kind === "station" || n.kind === "platform") continue;
    const fx = propagate(g, [n.id]);
    const lost = stations.filter((s) => fx.get(s.id)?.effect === "down").length;
    if (lost > 0) out.push({ id: n.id, stations: lost });
  }
  return out.sort((a, b) => b.stations - a.stations || a.id.localeCompare(b.id));
}

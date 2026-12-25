import type { TimelineLane } from "@openkaldera/ui";
import type { Timeline, TwinGraph } from "../api/schemas";
import { charCondition } from "../model/asof";
import { FRESH, conditionText, nodeLabel, type TT } from "./condition";

/** Timeline rows as lanes of runs of one condition, for the console's Timeline. */
export function lanesFor(t: TT, g: TwinGraph, tl: Timeline, ids: string[]): TimelineLane[] {
  const step = tl.step_s * 1000;
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  return ids
    .filter((id) => tl.nodes[id])
    .map((id) => {
      const row = tl.nodes[id]!;
      const segments: TimelineLane["segments"] = [];
      let i = 0;
      while (i < row.length) {
        let j = i;
        while (j + 1 < row.length && row[j + 1] === row[i]) j++;
        const c = charCondition(row[i]);
        const start = Date.parse(tl.times[i]!);
        const end = j === row.length - 1 ? null : Date.parse(tl.times[j]!) + step;
        segments.push({ start, end, status: FRESH[c], label: conditionText(t, c) });
        i = j + 1;
      }
      return { key: id, label: nodeLabel(t, byId.get(id), id), segments };
    });
}

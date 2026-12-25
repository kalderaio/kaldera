import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { clsx } from "clsx";
import { ListFilter, textMatches } from "@openkaldera/ui";
import type { Condition, TwinGraph } from "../api/schemas";
import { dependents as dependentsMap, upstreamOf } from "../model/graph";
import type { Effect } from "../model/impact";
import { layoutDiagram, NODE_H, NODE_W } from "../model/layout";
import { conditionColor, ConditionGlyph, conditionText, kindText, nodeLabel, useTT } from "./condition";
import { KIND_ICON } from "./icons";

function downstreamOf(g: TwinGraph, id: string): string[] {
  const deps = dependentsMap(g);
  const seen = new Set([id]);
  const queue = [id];
  while (queue.length) for (const d of deps.get(queue.shift()!) ?? []) if (!seen.has(d)) (seen.add(d), queue.push(d));
  seen.delete(id);
  return [...seen];
}

/**
 * The network as a dependency diagram: every node a button, coloured by its condition (or, in an impact run, by what
 * the failure does to it). Selecting a node lights its chain: what it needs and what needs it.
 */
export function DependencyGraph({
  graph,
  conditions,
  selected,
  onSelect,
  effects,
  failed,
  hidePower,
  only,
  label,
}: {
  graph: TwinGraph;
  conditions: Map<string, Condition>;
  selected?: string | null;
  onSelect?: (id: string) => void;
  effects?: Map<string, Effect>;
  failed?: Set<string>;
  hidePower?: boolean;
  /** Leaves every other node out. */
  only?: Set<string>;
  label: string;
}) {
  const t = useTT();
  const [query, setQuery] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const found = useMemo(() => {
    if (!query.trim()) return null;
    const ids = graph.nodes.filter((n) => textMatches(query, nodeLabel(t, n))).map((n) => n.id);
    return new Set(ids.flatMap((id) => [id, ...upstreamOf(graph, id), ...downstreamOf(graph, id)]));
  }, [graph, query, t]);
  const hidden = useMemo(
    () => new Set(graph.nodes.filter((n) => (hidePower && n.kind === "power" && !failed?.has(n.id) && n.id !== selected) || (only && !only.has(n.id)) || (found && !found.has(n.id))).map((n) => n.id)),
    [graph, hidePower, failed, selected, only, found],
  );
  const layout = useMemo(() => layoutDiagram(graph, hidden), [graph, hidden]);
  const pos = new Map(layout.nodes.map((p) => [p.id, p]));
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const chain = useMemo(() => (selected && !effects ? new Set([selected, ...upstreamOf(graph, selected), ...downstreamOf(graph, selected)]) : null), [graph, selected, effects]);

  const stateOf = (id: string): Condition => {
    const e = effects?.get(id);
    if (e) return e.effect;
    return conditions.get(id) ?? "unknown";
  };

  const target = pos.get(selected ?? [...(failed ?? [])][0] ?? "");
  const focusY = target ? target.y + NODE_H / 2 : layout.height / 2;
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && (focusY < el.scrollTop || focusY > el.scrollTop + el.clientHeight)) el.scrollTop = focusY - el.clientHeight / 2;
  }, [focusY]);

  return (
    <>
      <ListFilter count={graph.nodes.length} value={query} onChange={setQuery} className="mb-2" />
      <div ref={scroller} className="max-h-[75dvh] overflow-auto overscroll-x-contain pb-2 [scrollbar-width:thin]">
        <div role="group" aria-label={label} className="relative" style={{ width: layout.width, height: layout.height, minWidth: layout.width }}>
          <svg aria-hidden width={layout.width} height={layout.height} className="absolute inset-0 overflow-visible">
            {graph.edges.map((e, i) => {
              const a = pos.get(e.from);
              const b = pos.get(e.to);
              if (!a || !b) return null;
              const x1 = a.x + NODE_W;
              const y1 = a.y + NODE_H / 2;
              const x2 = b.x;
              const y2 = b.y + NODE_H / 2;
              const mid = (x1 + x2) / 2;
              const s = stateOf(e.to);
              const lit = chain ? chain.has(e.from) && chain.has(e.to) : true;
              const bad = s === "down";
              return (
                <path
                  key={i}
                  d={x2 > x1 ? `M${x1},${y1} C${mid},${y1} ${mid},${y2} ${x2},${y2}` : `M${x1},${y1} L${x2},${y2}`}
                  fill="none"
                  stroke={bad ? "var(--c-bad)" : chain && lit ? "var(--c-accent)" : "var(--c-fg-subtle)"}
                  strokeWidth={bad || (chain && lit) ? 2 : 1.25}
                  strokeDasharray={bad ? "5 4" : e.role === "power" ? "2 3" : undefined}
                  opacity={lit ? 0.95 : 0.18}
                />
              );
            })}
          </svg>
          {layout.nodes.map((p) => {
            const n = byId.get(p.id)!;
            const c = stateOf(p.id);
            const Icon = KIND_ICON[n.kind];
            const isFailed = failed?.has(p.id);
            const dim = chain ? !chain.has(p.id) : false;
            const name = nodeLabel(t, n);
            const status = isFailed ? t("impactFailedNode") : conditionText(t, c);
            return (
              <button
                key={p.id}
                type="button"
                aria-pressed={selected === p.id}
                aria-label={t("nodeAria", { name, kind: kindText(t, n.kind), condition: status })}
                title={name}
                onClick={() => onSelect?.(p.id)}
                className={clsx(
                  "absolute flex items-center gap-2 rounded-lg border bg-surface px-2 text-start shadow-card transition-opacity focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                  selected === p.id ? "border-accent ring-2 ring-accent" : c === "down" ? "border-bad" : c === "degraded" ? "border-warn" : "border-line",
                  isFailed && "bg-bad-soft",
                  dim && "opacity-35",
                )}
                style={{ left: p.x, top: p.y, width: NODE_W, height: NODE_H, borderLeftWidth: 4, borderLeftColor: conditionColor(c) }}
              >
                <Icon aria-hidden className="size-4 shrink-0 text-fg-muted" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-semibold text-fg">{name}</span>
                  <span className="flex items-center gap-1 truncate text-xs text-fg-muted">
                    <ConditionGlyph condition={c} size={9} />
                    {status}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </>
  );
}

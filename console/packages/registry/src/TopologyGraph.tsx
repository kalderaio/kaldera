import { useMemo, type KeyboardEvent } from "react";
import { format, useT } from "@openkaldera/i18n";
import { registryMessages } from "./messages";
import { KIND_LABEL } from "./sites";
import { COLUMNS, columnLabel, layoutTopology, type TopoKind, type TopoNode } from "./topology";
import type { NetworkDocument } from "./schema";

const KIND_CLASS: Record<TopoKind, string> = {
  organization: "fill-surface stroke-fg-muted",
  unit: "fill-accent-soft stroke-accent",
  network: "fill-info-soft stroke-info",
  volcano: "fill-warn-soft stroke-warn",
  office: "fill-accent-soft stroke-accent",
  post: "fill-info-soft stroke-info",
  repeater: "fill-surface stroke-info",
  depot: "fill-surface stroke-fg-muted",
  station: "fill-surface stroke-ok",
  instrument: "fill-surface stroke-fg-muted",
  channel: "fill-surface-2 stroke-line",
};

function kindName(k: TopoKind): string {
  return k in KIND_LABEL ? KIND_LABEL[k as keyof typeof KIND_LABEL] : format(registryMessages, `node.${k}` as never);
}

const NODE_W = 178;
const NODE_H = 52;

/** Node-link diagram of the network. Every node is keyboard reachable and named for screen readers. */
export function TopologyGraph({
  doc,
  selectedId,
  onSelect,
}: {
  doc: NetworkDocument;
  selectedId?: string | null;
  onSelect?: (node: TopoNode) => void;
}) {
  const t = useT(registryMessages);
  const layout = useMemo(() => layoutTopology(doc), [doc]);
  const byId = useMemo(() => new Map(layout.nodes.map((n) => [n.id, n])), [layout]);
  const key = (n: TopoNode) => (e: KeyboardEvent<SVGGElement>) => {
    if ((e.key === "Enter" || e.key === " ") && onSelect) {
      e.preventDefault();
      onSelect(n);
    }
  };
  return (
    <div className="overflow-x-auto">
      <svg
        role={onSelect ? "group" : "img"}
        aria-label={t("networkTopologyObjectsIn", { objects: layout.nodes.length, layers: COLUMNS.length })}
        width={layout.width}
        height={layout.height}
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        className="block min-w-full"
      >
        {COLUMNS.map((col) => [col, columnLabel(col)] as const).map(([col, label]) => (
          <text key={col} x={24 + Number(col) * 210} y={28} className="fill-fg-muted text-[12px] font-semibold uppercase tracking-wide">
            {label}
          </text>
        ))}
        {layout.edges.map((e, i) => {
          const a = byId.get(e.from);
          const b = byId.get(e.to);
          if (!a || !b) return null;
          const x1 = a.x + NODE_W;
          const y1 = a.y + NODE_H / 2;
          const x2 = b.x;
          const y2 = b.y + NODE_H / 2;
          const mid = (x1 + x2) / 2;
          return (
            <path
              key={`${e.from}-${e.to}-${i}`}
              d={`M${x1},${y1} C${mid},${y1} ${mid},${y2} ${x2},${y2}`}
              fill="none"
              className={e.kind === "linked" ? "stroke-accent" : "stroke-control"}
              strokeWidth={e.kind === "linked" ? 2 : 1.5}
              strokeDasharray={e.kind === "linked" ? "5 4" : undefined}
            />
          );
        })}
        {layout.nodes.map((n) => {
          const selected = selectedId === n.id;
          return (
            <g
              key={n.id}
              transform={`translate(${n.x} ${n.y})`}
              role={onSelect ? "button" : "group"}
              tabIndex={onSelect ? 0 : undefined}
              aria-label={t("nodeLabel", { kind: kindName(n.kind), label: n.label, sub: n.sub })}
              onClick={onSelect ? () => onSelect(n) : undefined}
              onKeyDown={onSelect ? key(n) : undefined}
              className={onSelect ? "cursor-pointer" : undefined}
            >
              <rect
                width={NODE_W}
                height={NODE_H}
                rx={8}
                className={`${KIND_CLASS[n.kind]} ${selected ? "stroke-accent" : ""}`}
                strokeWidth={selected ? 3 : 1.5}
              />
              <text x={12} y={21} className="fill-fg text-[13px] font-semibold">
                {truncate(n.label, 22)}
              </text>
              <text x={12} y={39} className="fill-fg-muted text-xs">
                {truncate(n.sub, 30)}
              </text>
              <title>{t("nodeTitle", { kind: kindName(n.kind), label: n.label })}</title>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

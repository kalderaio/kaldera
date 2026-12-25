import { useId, useRef, type KeyboardEvent } from "react";
import { format } from "@openkaldera/i18n";
import { freshnessLabel, type Freshness } from "../freshness";
import { uiMessages } from "../messages";
import { FRESHNESS_COLOR, StatusGlyph } from "./status";

export type PipelineNode = {
  id: string;
  label: string;
  sublabel?: string;
  /** Stage on the data path, left to right. */
  column: number;
  status: Freshness;
  /** Makes the node a link: Enter, Space or a click calls it. */
  onActivate?: () => void;
};

export type PipelineLink = {
  from: string;
  to: string;
  status: Freshness;
  /** Short text drawn on the link (a failed condition's reason and layer, a backlog). */
  label?: string;
};

const NODE_H = 54;
const GAP_Y = 22;
const PAD = 16;
const HEAD = 28;

/**
 * A data-path diagram (the "which layer is broken" view): nodes in columns, links styled by state with a
 * note on unhealthy ones. Nodes are focusable column by column; arrows move, Enter opens. Every link's state is also
 * listed as text for screen readers.
 */
export function Pipeline({
  label,
  columns,
  nodes,
  links,
  minHeight = 0,
  nodeWidth = 188,
}: {
  label: string;
  columns: string[];
  nodes: PipelineNode[];
  links: PipelineLink[];
  minHeight?: number;
  /** Narrower nodes for many columns (the six platform layers). */
  nodeWidth?: number;
}) {
  const NODE_W = nodeWidth;
  // At least 36 px between columns; the drawing scales to its container.
  const W = Math.max(960, PAD * 2 + columns.length * NODE_W + (columns.length - 1) * 36);
  const maxLabel = Math.floor((NODE_W - 40) / 8);
  const maxSub = Math.floor((NODE_W - 40) / 6.6);
  const helpId = useId();
  const refs = useRef(new Map<string, SVGGElement>());
  const byColumn = columns.map((_, c) => nodes.filter((n) => n.column === c));
  const rows = Math.max(1, ...byColumn.map((c) => c.length));
  const height = Math.max(minHeight, HEAD + PAD * 2 + rows * NODE_H + (rows - 1) * GAP_Y);
  const colX = (c: number) => PAD + (columns.length === 1 ? 0 : (c * (W - 2 * PAD - NODE_W)) / (columns.length - 1));
  const pos = new Map<string, { x: number; y: number }>();
  byColumn.forEach((list, c) => {
    const block = list.length * NODE_H + Math.max(0, list.length - 1) * GAP_Y;
    const top = HEAD + PAD + (height - HEAD - PAD * 2 - block) / 2;
    list.forEach((n, i) => pos.set(n.id, { x: colX(c), y: top + i * (NODE_H + GAP_Y) }));
  });
  const order = byColumn.flat();
  const name = (id: string) => nodes.find((n) => n.id === id)?.label ?? id;

  const focusNode = (id: string | undefined) => id && refs.current.get(id)?.focus();
  const onKey = (e: KeyboardEvent<SVGGElement>, n: PipelineNode) => {
    const p = pos.get(n.id)!;
    const nearest = (col: number) =>
      byColumn[col]?.slice().sort((a, b) => Math.abs(pos.get(a.id)!.y - p.y) - Math.abs(pos.get(b.id)!.y - p.y))[0]?.id;
    const inCol = byColumn[n.column]!;
    const i = inCol.indexOf(n);
    const go: Record<string, string | undefined> = {
      ArrowRight: nearest(n.column + 1),
      ArrowLeft: nearest(n.column - 1),
      ArrowDown: inCol[i + 1]?.id,
      ArrowUp: inCol[i - 1]?.id,
      Home: order[0]?.id,
      End: order[order.length - 1]?.id,
    };
    if (e.key in go) {
      e.preventDefault();
      focusNode(go[e.key]);
    } else if ((e.key === "Enter" || e.key === " ") && n.onActivate) {
      e.preventDefault();
      n.onActivate();
    }
  };

  return (
    <figure className="m-0">
      <svg role="group" aria-label={label} aria-describedby={helpId} viewBox={`0 0 ${W} ${height}`} className="block h-auto w-full select-none">
        {columns.map((c, i) => (
          <text key={i} x={colX(i) + NODE_W / 2} y={18} textAnchor="middle" className="fill-fg-muted text-[12px] font-semibold uppercase tracking-wide">
            {c}
          </text>
        ))}
        {links.map((l) => {
          const a = pos.get(l.from);
          const b = pos.get(l.to);
          if (!a || !b) return null;
          const x1 = a.x + NODE_W;
          const y1 = a.y + NODE_H / 2;
          const x2 = b.x;
          const y2 = b.y + NODE_H / 2;
          const mx = (x1 + x2) / 2;
          // The note sits at the link's midpoint (so notes of links sharing a node do not collide), on two lines
          // ("reason" / "layer") when one does not fit the gap between columns.
          const lx = mx;
          const my = (y1 + y2) / 2;
          const color = FRESHNESS_COLOR[l.status];
          const dash = l.status === "ok" ? undefined : l.status === "late" ? "7 4" : l.status === "stopped" ? "3 4" : "1 4";
          const text = l.label ?? "";
          const room = Math.max(60, x2 - x1 - 12);
          const fit = (line: string) => {
            const max = Math.floor((room - 12) / 6.6);
            return line.length > max ? `${line.slice(0, max - 1)}…` : line;
          };
          const lines = text && text.length * 6.6 + 12 > room && text.includes(" · ") ? text.split(" · ").map(fit) : text ? [fit(text)] : [];
          const tw = Math.min(room, Math.max(...lines.map((x) => x.length * 6.6 + 12), 0));
          const th = lines.length * 15 + 4;
          return (
            <g key={`${l.from}>${l.to}`} aria-hidden>
              <path d={`M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`} fill="none" stroke={color} strokeWidth={l.status === "ok" ? 2 : 3} strokeDasharray={dash} opacity={l.status === "ok" ? 0.7 : 1} />
              {l.status === "stopped" && <path d={`M${lx - 6},${my - 6} L${lx + 6},${my + 6} M${lx + 6},${my - 6} L${lx - 6},${my + 6}`} stroke={color} strokeWidth={3} strokeLinecap="round" />}
              {lines.length > 0 && (
                <>
                  <rect x={lx - tw / 2} y={my - th - 6} width={tw} height={th} rx={4} className="fill-surface" stroke={color} strokeWidth={1} />
                  {lines.map((line, k) => (
                    <text key={k} x={lx} y={my - th - 6 + 14 + k * 15} textAnchor="middle" className="fill-fg text-[12px]">
                      {line}
                    </text>
                  ))}
                </>
              )}
            </g>
          );
        })}
        {order.map((n) => {
          const p = pos.get(n.id)!;
          const color = FRESHNESS_COLOR[n.status];
          const nodeLabel = `${n.label}${n.sublabel ? `, ${n.sublabel}` : ""}: ${freshnessLabel(n.status)}`;
          return (
            <g
              key={n.id}
              ref={(el) => {
                if (el) refs.current.set(n.id, el);
                else refs.current.delete(n.id);
              }}
              role={n.onActivate ? "link" : "img"}
              tabIndex={0}
              aria-label={nodeLabel}
              onKeyDown={(e) => onKey(e, n)}
              onClick={n.onActivate}
              className={`outline-none [&:focus-visible>rect:first-child]:stroke-accent [&:focus-visible>rect:first-child]:[stroke-width:3px] ${n.onActivate ? "cursor-pointer" : ""}`}
            >
              <rect x={p.x} y={p.y} width={NODE_W} height={NODE_H} rx={10} className="fill-surface" stroke={color} strokeWidth={n.status === "ok" ? 1.5 : 2.5} />
              <svg x={p.x + 10} y={p.y + NODE_H / 2 - 7} width={14} height={14} viewBox="0 0 12 12" overflow="visible">
                <StatusGlyph status={n.status} size={12} />
              </svg>
              <text x={p.x + 32} y={p.y + (n.sublabel ? 23 : 32)} className="fill-fg text-[14px] font-semibold">
                {n.label.length > maxLabel ? `${n.label.slice(0, maxLabel - 1)}…` : n.label}
              </text>
              {n.sublabel && (
                <text x={p.x + 32} y={p.y + 41} className="fill-fg-muted text-[12px]">
                  {n.sublabel.length > maxSub ? `${n.sublabel.slice(0, maxSub - 1)}…` : n.sublabel}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      <figcaption id={helpId} className="sr-only">
        {format(uiMessages, "diagramHelp")}
        <ul>
          {links.map((l) => (
            <li key={`${l.from}>${l.to}`}>
              {l.label
                ? format(uiMessages, "linkStateNote", { from: name(l.from), to: name(l.to), state: freshnessLabel(l.status), note: l.label })
                : format(uiMessages, "linkState", { from: name(l.from), to: name(l.to), state: freshnessLabel(l.status) })}
            </li>
          ))}
        </ul>
      </figcaption>
    </figure>
  );
}

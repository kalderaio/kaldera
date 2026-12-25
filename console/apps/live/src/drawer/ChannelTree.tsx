import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Check, ChevronRight, Minus } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { addAll, LIVE_MAX_STREAMS, stationState, threeComponents, toggleStation, type Channel, type SelectionChange, type StationGroup, type TriState } from "@openkaldera/sdk";
import { useVirtualList } from "@openkaldera/ui";
import { liveMessages } from "../messages";

const ROW = 32;

type Row = { kind: "station"; g: StationGroup; pos: number; size: number } | { kind: "channel"; c: Channel; g: StationGroup; pos: number; size: number };

function TriBox({ state }: { state: TriState | boolean }) {
  const on = state === true || state === "all";
  const some = state === "some";
  return (
    <span aria-hidden className={`flex size-4 shrink-0 items-center justify-center rounded border ${on || some ? "border-accent bg-accent text-accent-fg" : "border-control bg-surface"}`}>
      {on && <Check className="size-3" />}
      {some && <Minus className="size-3" />}
    </span>
  );
}

/**
 * Stations and their channels as an ARIA tree (multi-select with checkboxes): one tab stop, arrow keys move,
 * Right opens a station or moves to its first channel, Left closes it or moves to its station, Space toggles,
 * C picks the station's 3 components. Station rows are tri-state (aria-checked="mixed"). Rows are flat, with
 * aria-level, aria-setsize and aria-posinset, so the list can be virtualized past 200 rows.
 */
export function ChannelTree({
  groups,
  sites,
  selected,
  expandAll,
  onApply,
}: {
  groups: StationGroup[];
  sites: Map<string, string>;
  selected: string[];
  expandAll: boolean;
  onApply: (r: SelectionChange) => void;
}) {
  const t = useT(liveMessages);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [active, setActive] = useState(0);
  const [pendingFocus, setPendingFocus] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const sel = useMemo(() => new Set(selected), [selected]);

  const rows = useMemo(() => {
    const out: Row[] = [];
    groups.forEach((g, gi) => {
      out.push({ kind: "station", g, pos: gi + 1, size: groups.length });
      if (expandAll || open.has(g.key)) g.channels.forEach((c, ci) => out.push({ kind: "channel", c, g, pos: ci + 1, size: g.channels.length }));
    });
    return out;
  }, [groups, open, expandAll]);
  const current = Math.min(active, rows.length - 1);
  const v = useVirtualList({ count: rows.length, rowHeight: ROW, scroller });

  useEffect(() => {
    if (!pendingFocus) return;
    v.reveal(current);
    requestAnimationFrame(() => scroller.current?.querySelector<HTMLElement>(`[data-row="${current}"]`)?.focus());
    setPendingFocus(false);
  }, [pendingFocus, current, v]);

  const move = (i: number) => {
    setActive(Math.max(0, Math.min(rows.length - 1, i)));
    setPendingFocus(true);
  };
  const toggleRow = (r: Row) => {
    if (r.kind === "station") onApply(toggleStation(selected, r.g.channels, LIVE_MAX_STREAMS));
    else if (sel.has(r.c.sid)) onApply({ selected: selected.filter((s) => s !== r.c.sid), added: 0, refused: 0 });
    else onApply(addAll(selected, [r.c.sid], LIVE_MAX_STREAMS));
  };
  const setExpanded = (key: string, on: boolean) => setOpen((o) => (on ? new Set(o).add(key) : new Set([...o].filter((k) => k !== key))));
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const r = rows[current];
    if (!r) return;
    const stationOpen = r.kind === "station" && (expandAll || open.has(r.g.key));
    switch (e.key) {
      case "ArrowDown":
        move(current + 1);
        break;
      case "ArrowUp":
        move(current - 1);
        break;
      case "Home":
        move(0);
        break;
      case "End":
        move(rows.length - 1);
        break;
      case "ArrowRight":
        if (r.kind === "station") {
          if (!stationOpen) setExpanded(r.g.key, true);
          else move(current + 1);
        }
        break;
      case "ArrowLeft":
        if (r.kind === "channel") move(rows.findIndex((x) => x.kind === "station" && x.g.key === r.g.key));
        else if (stationOpen && !expandAll) setExpanded(r.g.key, false);
        break;
      case " ":
      case "Enter":
        toggleRow(r);
        break;
      case "c":
      case "C":
        onApply(addAll(selected, threeComponents(r.g.channels), LIVE_MAX_STREAMS));
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  return (
    <>
      <p id="live-tree-help" className="text-xs text-fg-muted">
        {t("treeHelp")}
      </p>
      <div ref={scroller} className="max-h-[50vh] overflow-y-auto rounded-lg border border-line">
        <div role="tree" aria-label={t("tree")} aria-multiselectable="true" aria-describedby="live-tree-help" onKeyDown={onKey} style={{ height: v.virtual ? v.totalHeight : undefined, position: "relative" }}>
          <div style={{ transform: v.virtual ? `translateY(${v.offset}px)` : undefined }}>
            {rows.slice(v.start, v.end).map((r, k) => {
              const i = v.start + k;
              const isStation = r.kind === "station";
              const state: TriState | boolean = isStation ? stationState(r.g.channels, selected) : sel.has(r.c.sid);
              const expanded = isStation ? expandAll || open.has(r.g.key) : undefined;
              const site = sites.get(r.g.key);
              return (
                <div
                  key={isStation ? r.g.key : r.c.sid}
                  role="treeitem"
                  data-row={i}
                  tabIndex={i === current ? 0 : -1}
                  aria-level={isStation ? 1 : 2}
                  aria-setsize={r.size}
                  aria-posinset={r.pos}
                  aria-expanded={expanded}
                  aria-checked={state === "some" ? "mixed" : state === true || state === "all"}
                  aria-label={isStation ? (site ? `${r.g.key}, ${site}` : r.g.key) : r.c.sid}
                  onFocus={() => setActive(i)}
                  onClick={() => {
                    setActive(i);
                    toggleRow(r);
                  }}
                  style={{ height: ROW }}
                  className={`flex cursor-pointer items-center gap-2 border-b border-line/60 pe-2 text-sm hover:bg-surface-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${isStation ? "ps-2" : "ps-9"}`}
                >
                  {isStation && (
                    <span
                      aria-hidden
                      onClick={(e) => {
                        e.stopPropagation();
                        setActive(i);
                        setExpanded(r.g.key, !expanded);
                      }}
                      className="flex size-5 items-center justify-center rounded text-fg-muted hover:bg-surface"
                    >
                      <ChevronRight className={`size-4 transition-transform motion-reduce:transition-none ${expanded ? "rotate-90" : ""}`} />
                    </span>
                  )}
                  <TriBox state={state} />
                  {isStation ? (
                    <span className="flex min-w-0 flex-1 items-baseline gap-2">
                      <span className="font-mono text-xs font-semibold">{r.g.key}</span>
                      <span className="truncate text-xs text-fg-muted">{site ?? ""}</span>
                    </span>
                  ) : (
                    <span className="flex min-w-0 flex-1 items-baseline gap-2 font-mono text-xs">
                      <span>{`${r.c.location ? `${r.c.location}.` : ""}${r.c.channel}`}</span>
                      <span className="text-fg-muted">{t("rate", { rate: r.c.sample_rate })}</span>
                    </span>
                  )}
                  {isStation && (
                    <span
                      aria-hidden
                      title={t("threeComponentsOf", { station: r.g.key })}
                      onClick={(e) => {
                        e.stopPropagation();
                        setActive(i);
                        onApply(addAll(selected, threeComponents(r.g.channels), LIVE_MAX_STREAMS));
                      }}
                      className="shrink-0 rounded border border-line px-1.5 py-0.5 text-xs text-fg-muted hover:border-accent hover:text-fg"
                    >
                      {t("threeComponents")}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </>
  );
}

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { StickyNote, X, ZoomIn } from "lucide-react";
import { Button, FigureButton, IconButton, useLargeScreen } from "@openkaldera/ui";
import type { Binned, Context } from "../api/data";
import type { Grid } from "../model/grid";
import type { Spec } from "../model/spec";
import { binText, useCT } from "../text";
import { ContextStrip } from "./ContextStrip";
import { LaneRow, type LaneActions } from "./Lane";
import type { Names } from "./names";
import { fitLanes, HEIGHT, LEFT, RIGHT, xOf } from "./plot";

export type Span = { a: number; b: number };

function useWidth() {
  const [width, setWidth] = useState(0);
  const stop = useRef<() => void>(undefined);
  const ref = useCallback((el: HTMLElement | null) => {
    stop.current?.();
    if (!el) return;
    const measure = () => setWidth(Math.floor(el.clientWidth));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    stop.current = () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

/** The height the lanes may share: what the pane has left under the marks. 0 on small screens, where the page scrolls. */
function useRoom(root: RefObject<HTMLElement | null>, strip: RefObject<HTMLElement | null>): number {
  const large = useLargeScreen();
  const [room, setRoom] = useState(0);
  useEffect(() => {
    const pane = root.current?.parentElement;
    if (!large || !pane || !strip.current || typeof ResizeObserver === "undefined") return setRoom(0);
    const measure = () => {
      if (!root.current || !strip.current) return;
      const above = root.current.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop;
      setRoom(Math.floor(pane.clientHeight - above - strip.current.offsetHeight));
    };
    const ro = new ResizeObserver(measure);
    ro.observe(pane);
    ro.observe(strip.current);
    return () => ro.disconnect();
  }, [large, root, strip]);
  return room;
}

/** The lanes with their marks: one cursor through all of them, and a span chosen by dragging or from the keyboard. */
export function Stage({
  spec, title, grid, binned, names, context, actions, onZoom, onNote, footer,
}: {
  spec: Spec;
  title: string;
  grid: Grid;
  binned: Map<string, Binned>;
  names: Names;
  context: Context;
  actions: LaneActions;
  onZoom: (s: Span) => void;
  onNote: (s: Span) => void;
  footer?: ReactNode;
}) {
  const t = useCT();
  const [box, width] = useWidth();
  const root = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const room = useRoom(root, strip);
  const fit = fitLanes(spec.lanes, room);
  const [cursor, setCursor] = useState<number | null>(null);
  const [span, setSpan] = useState<Span | null>(null);
  const [dragging, setDragging] = useState(false);
  const from = useRef<number | null>(null);
  useEffect(() => {
    setCursor(null);
    setSpan(null);
  }, [grid]);

  const binOf = (e: PointerEvent<HTMLElement>) => {
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    const bin = Math.floor(((x - LEFT) / (width - LEFT - RIGHT)) * grid.n);
    return { bin: Math.max(0, Math.min(grid.n - 1, bin)), inside: x >= LEFT && x <= width - RIGHT };
  };
  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !(e.target as Element).closest("svg[role=img]")) return;
    const { bin, inside } = binOf(e);
    if (!inside) return;
    from.current = bin;
    setSpan(null);
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const { bin, inside } = binOf(e);
    if (from.current !== null && bin !== from.current) {
      setDragging(true);
      setSpan({ a: Math.min(from.current, bin), b: Math.max(from.current, bin) });
    }
    setCursor(inside || from.current !== null ? bin : null);
  };
  const onUp = () => {
    from.current = null;
    setDragging(false);
  };
  const anchor = useRef<number | null>(null);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && span) {
      e.preventDefault();
      return setSpan(null);
    }
    const now = cursor ?? grid.n - 1;
    const page = Math.max(1, Math.round(grid.n / 10));
    const to = { ArrowRight: now + 1, ArrowUp: now + 1, ArrowLeft: now - 1, ArrowDown: now - 1, PageUp: now + page, PageDown: now - page, Home: 0, End: grid.n - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = Math.max(0, Math.min(grid.n - 1, to));
    if (e.shiftKey) {
      anchor.current ??= now;
      setSpan({ a: Math.min(anchor.current, next), b: Math.max(anchor.current, next) });
    } else anchor.current = null;
    setCursor(next);
  };

  const at = cursor !== null && cursor < grid.n ? cursor : null;
  const chosen = span && span.b < grid.n ? span : null;
  const marks = { levels: spec.marks.includes("levels"), eruptions: spec.marks.includes("eruptions") };
  const pair = spec.pair ? [spec.pair.a, spec.pair.b] : [];
  return (
    <div ref={root} data-figure-root className="relative bg-surface">
      <div ref={strip} className="sticky top-0 z-10 border-b border-line bg-surface">
        <div className="flex min-h-6 flex-wrap items-center gap-2 pe-1 ps-2">
          <div
            role="slider"
            tabIndex={0}
            aria-label={t("cursor")}
            aria-valuemin={0}
            aria-valuemax={grid.n - 1}
            aria-valuenow={at ?? grid.n - 1}
            aria-valuetext={at === null ? t("cursorNone") : binText(t, grid, at)}
            title={t("cursorHelp")}
            onKeyDown={onKey}
            className="min-w-0 rounded-md px-1 text-xs tabular-nums text-fg"
          >
            {at === null ? <span className="text-fg-muted">{t("cursorNone")}</span> : <span className="font-medium">{binText(t, grid, at)}</span>}
          </div>
          {spec.compare && <span className="border-s border-line ps-2 text-xs text-fg-muted">{t("compareKey", { label: spec.compare.label })}</span>}
          <span data-figure-actions className="ms-auto">
            <FigureButton always title={title} target={root} />
          </span>
        </div>
        <ContextStrip grid={grid} width={width} context={context} marks={spec.marks} notes={spec.notes} />
      </div>
      <div ref={box} role="group" aria-label={t("chartArea")} className="relative select-none" style={{ touchAction: "pan-y" }} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onPointerLeave={() => from.current === null && setCursor(null)}>
        {spec.lanes.map((l, i) => (
          <LaneRow key={l.id} lane={l} height={Math.floor(HEIGHT[l.height] * fit)} index={i} count={spec.lanes.length} grid={grid} width={width} binned={binned} names={names} context={context} marks={marks} notes={spec.notes} cursor={at} pair={pair} actions={actions} />
        ))}
        {at !== null && width > 0 && <div data-figure-skip aria-hidden className="pointer-events-none absolute inset-y-0 w-px bg-fg/50" style={{ left: xOf(width, grid.n, at + 0.5) }} />}
        {chosen && width > 0 && (
          <div data-figure-skip className="pointer-events-none absolute inset-y-0 border-x border-accent bg-accent/10" style={{ left: xOf(width, grid.n, chosen.a), width: xOf(width, grid.n, chosen.b + 1) - xOf(width, grid.n, chosen.a) }} />
        )}
      </div>
      {chosen && !dragging && (
        <div data-figure-skip className="sticky bottom-3 z-10 mx-auto flex w-fit max-w-full flex-wrap items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2 text-sm shadow-card">
          <span className="font-medium tabular-nums text-fg">{t("selection", { from: binText(t, grid, chosen.a), to: binText(t, grid, chosen.b) })}</span>
          <Button size="sm" onClick={() => onZoom(chosen)}>
            <ZoomIn aria-hidden className="size-4" />
            {t("zoomIn")}
          </Button>
          <Button size="sm" onClick={() => onNote(chosen)}>
            <StickyNote aria-hidden className="size-4" />
            {t("addNote")}
          </Button>
          <IconButton icon={X} label={t("clearSelection")} onClick={() => setSpan(null)} />
        </div>
      )}
      {footer}
    </div>
  );
}

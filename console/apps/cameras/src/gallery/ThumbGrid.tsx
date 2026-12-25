import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Check, Film } from "lucide-react";
import type { MediaStream, Segment } from "@openkaldera/sdk";
import { Button, scrollToReveal } from "@openkaldera/ui";
import { cameraName } from "../model";
import { MediaImage } from "../shared/MediaImage";
import { columnsFor, gridWindow, moveIndex, nearEnd } from "../shared/grid";
import { fmt, useCamerasT } from "../text";

const MIN_TILE = 168;
const GAP = 6;
const CAPTION = 22;

export const segKey = (s: Pick<Segment, "sid" | "sha256">) => `${s.sid}/${s.sha256}`;

/**
 * Thumbnails newest first, only the rows in view rendered, more fetched as the end comes near. Arrow keys, Home,
 * End and Page keys move between tiles; the day of the top row stays pinned above.
 */
export function ThumbGrid({
  items,
  cameras,
  many,
  hasMore,
  loadingMore,
  onMore,
  selected,
  onToggle,
  onOpen,
}: {
  items: Segment[];
  cameras: Map<string, MediaStream>;
  many: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  onMore: () => void;
  selected: Set<string>;
  onToggle: (s: Segment) => void;
  onOpen: (i: number) => void;
}) {
  const t = useCamerasT();
  const scroller = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 600 });
  const [top, setTop] = useState(0);
  const [focusAt, setFocusAt] = useState<number | null>(null);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth - 16, h: el.clientHeight || 600 });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const cols = columnsFor(size.w, MIN_TILE, GAP);
  const tileW = size.w > 0 ? (size.w - GAP * (cols - 1)) / cols : MIN_TILE;
  const rowH = Math.round((tileW * 9) / 16 + CAPTION + GAP);
  const win = gridWindow(items.length, cols, rowH, top, size.h);
  const wantMore = nearEnd(win, items.length, cols);

  useEffect(() => {
    if (wantMore && hasMore && !loadingMore) onMore();
  }, [wantMore, hasMore, loadingMore, onMore]);

  useEffect(() => {
    if (focusAt === null) return;
    const id = requestAnimationFrame(() => {
      scroller.current?.querySelector<HTMLElement>(`[data-index="${focusAt}"]`)?.focus();
      setFocusAt(null);
    });
    return () => cancelAnimationFrame(id);
  }, [focusAt, win.start]);

  const onKey = (e: KeyboardEvent) => {
    const at = (e.target as HTMLElement).closest<HTMLElement>("[data-index]");
    if (!at) return;
    const next = moveIndex(Number(at.dataset.index), e.key, cols, items.length);
    if (next === null) return;
    e.preventDefault();
    const el = scroller.current;
    if (el) {
      const to = scrollToReveal(Math.floor(next / cols), rowH, el.scrollTop, el.clientHeight);
      if (to !== null) {
        el.scrollTop = to;
        setTop(to);
      }
    }
    setFocusAt(next);
  };

  const firstVisible = items[Math.min(items.length - 1, Math.floor(top / rowH) * cols)];
  return (
    <div ref={scroller} onScroll={(e) => setTop(e.currentTarget.scrollTop)} className="relative min-h-0 flex-1 overflow-y-auto px-2 pb-2 max-lg:h-[70dvh] max-lg:flex-none">
      {firstVisible && (
        <p className="sticky top-0 z-10 -mx-2 mb-1 bg-canvas/95 px-3 py-1 text-xs font-semibold text-fg-muted backdrop-blur">{fmt.day(firstVisible.start)}</p>
      )}
      <div style={{ height: win.total }} className="relative">
        <ul
          aria-label={t("results", { count: items.length })}
          onKeyDown={onKey}
          className="absolute inset-x-0 grid"
          style={{ top: win.offset, gap: GAP, gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
        >
          {items.slice(win.start, win.end).map((s, k) => {
            const i = win.start + k;
            const cam = cameras.get(s.sid);
            const name = cam ? cameraName(cam) : s.sid;
            const on = selected.has(segKey(s));
            return (
              <li key={segKey(s)} className={`group relative overflow-hidden rounded-md border bg-surface ${on ? "border-accent ring-1 ring-accent" : "border-line"}`}>
                <button
                  type="button"
                  data-index={i}
                  onClick={() => onOpen(i)}
                  aria-label={t("openFrame", { camera: name, time: fmt.dateTime(s.start) })}
                  className="block w-full text-start focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
                >
                  {s.format === "mp4" ? (
                    <span className="flex aspect-video w-full items-center justify-center bg-black text-white/80">
                      <Film aria-hidden className="size-7" />
                    </span>
                  ) : (
                    <MediaImage sid={s.sid} sha256={s.sha256} alt="" thumb className="aspect-video w-full" />
                  )}
                  <span className="flex h-[22px] items-baseline justify-between gap-2 px-1.5 text-xs leading-[22px]">
                    <span className="font-medium tabular-nums text-fg">{fmt.time(s.start)}</span>
                    {many && <span className="truncate text-fg-muted">{name}</span>}
                  </span>
                </button>
                <label className={`absolute start-1 top-1 flex size-6 cursor-pointer items-center justify-center rounded border ${on ? "border-accent bg-accent text-accent-fg" : "border-white/70 bg-black/50 text-transparent opacity-0 group-hover:opacity-100 has-[:focus-visible]:opacity-100"} ${selected.size > 0 ? "opacity-100" : ""} has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent`}>
                  <input type="checkbox" checked={on} onChange={() => onToggle(s)} aria-label={t("selectFrame", { camera: name, time: fmt.dateTime(s.start) })} className="sr-only" />
                  <Check aria-hidden className="size-4" />
                </label>
              </li>
            );
          })}
        </ul>
      </div>
      <div className="flex justify-center py-3">
        {hasMore ? (
          <Button size="sm" onClick={onMore} loading={loadingMore}>
            {t("loadOlder")}
          </Button>
        ) : (
          <p className="text-xs text-fg-muted">{t("allShown", { count: items.length })}</p>
        )}
      </div>
    </div>
  );
}

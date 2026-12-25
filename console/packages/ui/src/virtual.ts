import { useCallback, useEffect, useState, type RefObject } from "react";

/** Rows of a fixed-height list to render: the ones in view plus `overscan` above and below. */
export function visibleRange(count: number, rowHeight: number, scrollTop: number, viewport: number, overscan = 8): { start: number; end: number } {
  if (count === 0 || rowHeight <= 0) return { start: 0, end: 0 };
  const first = Math.floor(Math.max(0, scrollTop) / rowHeight);
  const visible = Math.ceil(Math.max(viewport, rowHeight) / rowHeight);
  const start = Math.max(0, first - overscan);
  const end = Math.min(count, first + visible + overscan);
  return { start, end };
}

/** Scroll offset that brings row `index` into view, or null when it already is. */
export function scrollToReveal(index: number, rowHeight: number, scrollTop: number, viewport: number): number | null {
  const top = index * rowHeight;
  if (top < scrollTop) return top;
  if (top + rowHeight > scrollTop + viewport) return top + rowHeight - viewport;
  return null;
}

/**
 * Windowing for long lists with fixed row height. Below `threshold` rows everything renders, which keeps short
 * lists working with find-in-page and screen readers.
 */
export function useVirtualList({
  count,
  rowHeight,
  scroller,
  threshold = 200,
  overscan = 8,
}: {
  count: number;
  rowHeight: number;
  scroller: RefObject<HTMLElement | null>;
  threshold?: number;
  overscan?: number;
}) {
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(600);
  const virtual = count > threshold;

  useEffect(() => {
    const el = scroller.current;
    if (!el || !virtual) return;
    const onScroll = () => setScrollTop(el.scrollTop);
    el.addEventListener("scroll", onScroll, { passive: true });
    setViewport(el.clientHeight || 600);
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => setViewport(el.clientHeight || 600));
    ro?.observe(el);
    return () => {
      el.removeEventListener("scroll", onScroll);
      ro?.disconnect();
    };
  }, [scroller, virtual]);

  const range = virtual ? visibleRange(count, rowHeight, scrollTop, viewport, overscan) : { start: 0, end: count };
  const reveal = useCallback(
    (index: number) => {
      const el = scroller.current;
      if (!el) return;
      const to = scrollToReveal(index, rowHeight, el.scrollTop, el.clientHeight || viewport);
      if (to !== null) {
        el.scrollTop = to;
        setScrollTop(to);
      }
    },
    [scroller, rowHeight, viewport],
  );
  return { ...range, virtual, totalHeight: count * rowHeight, offset: range.start * rowHeight, reveal };
}

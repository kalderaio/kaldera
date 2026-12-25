import { visibleRange } from "@openkaldera/ui";

/** How many tiles of at least `min` pixels fit across `width`, never fewer than `least`. */
export function columnsFor(width: number, min: number, gap: number, least = 2): number {
  if (width <= 0) return least;
  return Math.max(least, Math.floor((width + gap) / (min + gap)));
}

export type GridWindow = { start: number; end: number; offset: number; total: number; rows: number };

/** The items of a grid to render: whole rows in view plus `overscan` rows either side. */
export function gridWindow(count: number, cols: number, rowHeight: number, scrollTop: number, viewport: number, overscan = 3): GridWindow {
  const rows = Math.ceil(count / Math.max(1, cols));
  const r = visibleRange(rows, rowHeight, scrollTop, viewport, overscan);
  return { start: r.start * cols, end: Math.min(count, r.end * cols), offset: r.start * rowHeight, total: rows * rowHeight, rows };
}

/** Whether the rendered part reaches within `rows` rows of the end, time to fetch more. */
export function nearEnd(w: GridWindow, count: number, cols: number, rows = 2): boolean {
  return count === 0 || w.end >= count - rows * cols;
}

/** The tile an arrow, Home, End or Page key moves to in a grid of `cols`. */
export function moveIndex(i: number, key: string, cols: number, count: number, page = 3): number | null {
  const clamp = (n: number) => Math.max(0, Math.min(count - 1, n));
  switch (key) {
    case "ArrowRight":
      return clamp(i + 1);
    case "ArrowLeft":
      return clamp(i - 1);
    case "ArrowDown":
      return clamp(i + cols);
    case "ArrowUp":
      return clamp(i - cols);
    case "Home":
      return 0;
    case "End":
      return count - 1;
    case "PageDown":
      return clamp(i + cols * page);
    case "PageUp":
      return clamp(i - cols * page);
    default:
      return null;
  }
}

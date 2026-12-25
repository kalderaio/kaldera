/** Scrolling the drum back in time and returning to live: the newest row shown (`end`), and the wheel's steps. */
import { rowStart } from "../../time";
import type { Helicorder } from "./Helicorder";
import { refreshRows } from "./loading";

/** Wheel distance (CSS pixels) per row: a trackpad flick moves a few rows, a mouse notch (~100 px) two or three. */
export const WHEEL_PX_PER_ROW = 40;

/** Shows the rows ending with the one containing `end`, or follows the clock (null). */
export function setEnd(c: Helicorder, end: number | null): void {
  if (end === c.o.end) return;
  c.o = { ...c.o, end };
  c.events.emit("view", { end });
  // The drawn traces stay where their rows still are until the new rows arrive (from the cache, mostly).
  refreshRows(c);
}

/** The end after moving n rows from the current end; null once it reaches the row that contains now. */
export function scrolledEnd(end: number | null, n: number, intervalMs: number, timeZone: string, now: number): number | null {
  const next = (end ?? now) + n * intervalMs;
  const liveRow = rowStart(now, intervalMs, timeZone);
  if (next >= liveRow) return null;
  // The last instant of the row, so the value names the row and not a moment inside it.
  return rowStart(next, intervalMs, timeZone) + intervalMs - 1;
}

export function scrollRows(c: Helicorder, n: number): void {
  if (!n) return;
  setEnd(c, scrolledEnd(c.o.end, Math.trunc(n), c.o.intervalMs, c.opts.timeZone, Date.now()));
}

/** Wheel deltas accumulated into whole rows (trackpads send many small deltas). */
export class WheelSteps {
  acc = 0;

  /** Rows to move for this delta (positive is newer). */
  add(dyPx: number): number {
    if (Math.sign(dyPx) !== Math.sign(this.acc)) this.acc = 0;
    this.acc += dyPx;
    const n = Math.trunc(this.acc / WHEEL_PX_PER_ROW);
    this.acc -= n * WHEEL_PX_PER_ROW;
    return n || 0; // never -0
  }
}

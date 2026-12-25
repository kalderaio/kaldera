/** The helicorder's public types, defaults, layout constants, and the envelope bucket for a row width. */
import { type Cursor, type PickWindow } from "../seismogram";

export type HelicorderStream = { sid: string; label: string; gain?: number; gainUnit?: string };

export type HelicorderOptions = {
  durationMs: number;
  intervalMs: number;
  /** Server-side filter of the envelope, and the same filter run causally on live samples. */
  filter: string | null;
  /** How far a trace may swing beyond its row, in row heights (each side). */
  clipRows: number;
  /** The newest instant shown; null follows the clock (realtime). */
  end: number | null;
  /** Length of the window a click selects. */
  selectionMs: number;
};

export type HelicorderEvents = {
  select: PickWindow;
  /** An event's box was clicked: its id, and where (CSS pixels in the chart), to place its details. */
  eventClick: { id: string; x: number; y: number };
  /** The newest instant shown changed: null follows the clock (live), else the drum is scrolled back to it. */
  view: { end: number | null };
  cursor: Cursor;
  loading: boolean;
  error: string | null;
  rows: { first: number; last: number };
};

export const AXIS_H = 24;

export const GUTTER = 98;

export const RIGHT = 28;

export const BOTTOM = 6;

export const BUCKETS = [10, 20, 50, 100, 200, 250, 500, 1000, 2000, 5000, 10_000, 15_000, 30_000, 60_000];

/** Requests in flight; the page also holds two event streams and the seismogram's requests (6 per origin). */
export const CONCURRENCY = 2;

export const FIRST_RUN_ROWS = 2;

export const RUN_ROWS = 12;

/** The envelope bucket for rows of intervalMs drawn over `columns` device pixels: the widest bucket not wider than a column. */
export function bucketFor(intervalMs: number, columns: number): number {
  const target = intervalMs / Math.max(1, columns);
  let best = BUCKETS[0]!;
  for (const b of BUCKETS) if (b <= target) best = b;
  return best;
}

export const DEFAULT_HELICORDER: HelicorderOptions = {
  durationMs: 12 * 3600_000,
  intervalMs: 30 * 60_000,
  filter: "bp:0.5:15",
  clipRows: 1.5,
  end: null,
  selectionMs: 5 * 60_000,
};

export type RowState = { status: "loading" | "partial" | "final"; at: number };

export type RowsReq = { key: string; rows: { start: number; end: number }[]; columns: number; amp: number };

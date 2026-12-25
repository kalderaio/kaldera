/** Storage: when a store is filling up, how long it has left, and the page's headline. */
import type { Storage, Store } from "@openkaldera/sdk";
import type { Freshness } from "@openkaldera/ui";

/** Free space below these fractions of the disk is late, then stopped. */
export const LOW_FREE = 0.2;
export const CRITICAL_FREE = 0.1;
/** Days until full below these is late, then stopped. */
export const SOON_DAYS = 30;
export const URGENT_DAYS = 7;

export type StoreIssue = "notMeasured" | "error" | "critical" | "low" | "urgent" | "soon" | null;

/** Days until the disk is full at the current growth; null when the disk or the growth is not known. */
export function daysUntilFull(s: Store): number | null {
  if (!s.disk || s.disk.total <= 0 || s.growth_per_day === null || s.growth_per_day <= 0) return null;
  return s.disk.free / s.growth_per_day;
}

export const freeFraction = (s: Store): number | null => (s.disk && s.disk.total > 0 ? s.disk.free / s.disk.total : null);

/** A store's state: by its free space and the days it has left; unknown when it is not measured or failed. */
export function storeState(s: Store): { status: Freshness; issue: StoreIssue } {
  if (!s.configured) return { status: "unknown", issue: "notMeasured" };
  if (s.error) return { status: "unknown", issue: "error" };
  const free = freeFraction(s);
  const days = daysUntilFull(s);
  if (free !== null && free < CRITICAL_FREE) return { status: "stopped", issue: "critical" };
  if (days !== null && days < URGENT_DAYS) return { status: "stopped", issue: "urgent" };
  if (free !== null && free < LOW_FREE) return { status: "late", issue: "low" };
  if (days !== null && days < SOON_DAYS) return { status: "late", issue: "soon" };
  return { status: "ok", issue: null };
}

const RANK: Record<Freshness, number> = { ok: 0, unknown: 1, late: 2, stopped: 3 };

export type StorageVerdict =
  | { kind: "measuring" }
  | { kind: "ok"; bytes: number; stores: number; growth: number | null; tightest: { store: Store; days: number } | null }
  | { kind: "problems"; status: Freshness; problems: { store: Store; issue: Exclude<StoreIssue, null> }[] };

/**
 * The headline: stores filling up first (worst first), then stores that failed to measure. Stores that are not
 * measured at all are listed on their tiles, not in the headline: that is how a deployment was configured.
 */
export function verdict(v: Storage): StorageVerdict {
  if (!v.at) return { kind: "measuring" };
  const measured = v.stores.filter((s) => s.configured && !s.error);
  const problems = v.stores
    .map((s) => ({ store: s, ...storeState(s) }))
    .filter((x) => x.issue && x.issue !== "notMeasured" && x.status !== "ok")
    .sort((a, b) => RANK[b.status] - RANK[a.status]);
  if (problems.length > 0) {
    return { kind: "problems", status: problems[0]!.status, problems: problems.map((p) => ({ store: p.store, issue: p.issue! })) };
  }
  const growths = measured.map((s) => s.growth_per_day).filter((g): g is number => g !== null);
  const withDays = measured.map((s) => ({ store: s, days: daysUntilFull(s) })).filter((x): x is { store: Store; days: number } => x.days !== null);
  return {
    kind: "ok",
    bytes: measured.reduce((n, s) => n + s.bytes, 0),
    stores: measured.length,
    growth: growths.length ? growths.reduce((a, b) => a + b, 0) : null,
    tightest: withDays.sort((a, b) => a.days - b.days)[0] ?? null,
  };
}

/** Compression ratio of a ClickHouse table (raw ÷ on disk); null when not known. */
export const compression = (p: { bytes: number; uncompressed?: number | null }): number | null => (p.uncompressed && p.bytes > 0 ? p.uncompressed / p.bytes : null);

/** How often suggestions agree with the analysts' final types: a confusion matrix over reviewed events. */
import { RESERVED_TYPE, type CatalogEvent } from "../api";

export const REVIEWED = ["reviewed", "final"] as const;

export type Agreement = {
  /** Final (analyst) types, the matrix rows. */
  rows: string[];
  /** Suggested types, the matrix columns: the rows first, then types only ever suggested. */
  cols: string[];
  /** counts[row][col]. */
  counts: number[][];
  perType: { type: string; n: number; agree: number; share: number }[];
  n: number;
  agree: number;
  overall: number | null;
  disagreements: CatalogEvent[];
};

/** Reviewed, typed, not deleted, with a suggestion: the events an agreement is measured on. */
export function counted(e: CatalogEvent): boolean {
  return !!e.classification?.suggested_type && !e.deleted_at && (REVIEWED as readonly string[]).includes(e.evaluation_status) && !!e.type && e.type !== RESERVED_TYPE;
}

export function agreement(events: CatalogEvent[], order: string[] = []): Agreement {
  const used = events.filter(counted);
  const rank = (c: string) => (order.indexOf(c) + 1 || order.length + 1);
  const byOrder = (a: string, b: string) => rank(a) - rank(b) || a.localeCompare(b);
  const rows = [...new Set(used.map((e) => e.type))].sort(byOrder);
  const cols = [...rows, ...[...new Set(used.map((e) => e.classification!.suggested_type))].filter((c) => !rows.includes(c)).sort(byOrder)];
  const counts = rows.map(() => cols.map(() => 0));
  for (const e of used) counts[rows.indexOf(e.type)]![cols.indexOf(e.classification!.suggested_type)]! += 1;
  const perType = rows.map((type, i) => {
    const n = counts[i]!.reduce((a, b) => a + b, 0);
    const agree = counts[i]![i]!;
    return { type, n, agree, share: n ? agree / n : 0 };
  });
  const agree = perType.reduce((s, p) => s + p.agree, 0);
  const disagreements = used.filter((e) => e.classification!.suggested_type !== e.type).sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
  return { rows, cols, counts, perType, n: used.length, agree, overall: used.length ? agree / used.length : null, disagreements };
}

export function rowShare(a: Pick<Agreement, "counts">, row: number, col: number): number {
  const r = a.counts[row] ?? [];
  const n = r.reduce((s, v) => s + v, 0);
  return n ? (r[col] ?? 0) / n : 0;
}

/** What the compare page draws, from the comparison and (for the pick distributions) both catalogues' events. */
import type { CatalogEvent, Comparison } from "../api";

export function typeAgreement(types: Comparison["types"]): { rows: string[]; cols: string[]; counts: number[][]; agree: number; n: number } {
  const labels = types.labels;
  const counts = labels.map((_, i) => labels.map((_, j) => types.matrix[i]?.[j] ?? 0));
  const used = labels.map((_, i) => counts[i]!.some((v) => v > 0) || counts.some((r) => (r[i] ?? 0) > 0));
  const keep = labels.map((_, i) => i).filter((i) => used[i]);
  const sub = keep.map((i) => keep.map((j) => counts[i]![j]!));
  const n = sub.flat().reduce((a, b) => a + b, 0);
  const agree = keep.reduce((a, _, k) => a + sub[k]![k]!, 0);
  const rows = keep.map((i) => labels[i]!);
  return { rows, cols: rows, counts: sub, agree, n };
}

/** Per phase, each matched pick's time here minus main's on the same stream, in seconds. */
export function pickDifferences(matches: Comparison["matches"], here: CatalogEvent[], main: CatalogEvent[]): Record<string, number[]> {
  const byId = (list: CatalogEvent[]) => new Map(list.map((e) => [e.id, e]));
  const l = byId(here);
  const r = byId(main);
  const out: Record<string, number[]> = {};
  for (const m of matches) {
    const a = l.get(m.left);
    const b = r.get(m.right);
    if (!a || !b) continue;
    for (const p of a.picks) {
      const q = b.picks.find((x) => x.sid === p.sid && x.phase === p.phase);
      if (!q) continue;
      (out[p.phase] ??= []).push((Date.parse(p.time) - Date.parse(q.time)) / 1000);
    }
  }
  return out;
}

export type Bin = { from: number; to: number; count: number };

/**
 * Fixed-width bins symmetric about zero, so early and late picks read at a glance; values beyond the span collect in
 * the outermost bins.
 */
export function histogram(values: number[], width = 0.05, span?: number): Bin[] {
  if (values.length === 0) return [];
  const far = span ?? Math.max(width * 2, Math.min(2, Math.ceil(Math.max(...values.map(Math.abs)) / width) * width));
  const n = Math.max(2, Math.round((2 * far) / width));
  const bins: Bin[] = Array.from({ length: n }, (_, i) => ({ from: round(-far + i * width), to: round(-far + (i + 1) * width), count: 0 }));
  for (const v of values) {
    const i = Math.min(n - 1, Math.max(0, Math.floor((v + far) / width)));
    bins[i]!.count += 1;
  }
  return bins;
}

const round = (v: number) => Math.round(v * 1e6) / 1e6;

export function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return NaN;
  const i = (sorted.length - 1) * q;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (i - lo);
}

/** Box-plot figures: quartiles and the 5th and 95th percentiles. */
export function boxStats(values: number[]): { p05: number; q1: number; median: number; q3: number; p95: number } | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  return { p05: quantile(s, 0.05), q1: quantile(s, 0.25), median: quantile(s, 0.5), q3: quantile(s, 0.75), p95: quantile(s, 0.95) };
}

export type Unmatched = { id: string; where: "here" | "main"; time: string | null; type: string | null };

export function unmatched(c: Pick<Comparison, "only_left" | "only_right">, here: CatalogEvent[], main: CatalogEvent[]): Unmatched[] {
  const find = (list: CatalogEvent[], id: string) => list.find((e) => e.id === id);
  const rows: Unmatched[] = [
    ...c.only_left.map((id) => ({ id, where: "here" as const, e: find(here, id) })),
    ...c.only_right.map((id) => ({ id, where: "main" as const, e: find(main, id) })),
  ].map(({ id, where, e }) => ({ id, where, time: e?.time ?? null, type: e?.type ?? null }));
  return rows.sort((a, b) => (b.time ?? "").localeCompare(a.time ?? ""));
}

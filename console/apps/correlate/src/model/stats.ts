/**
 * How two binned series move together. Ranks are compared (Spearman), so one large day does not decide the answer and
 * the relation need not be a straight line. Neighbouring days resemble each other, so the bins count for fewer
 * independent ones (Bartlett), and trying many lags or pairs raises what a match must reach (Bonferroni).
 */
export const MIN_BINS = 20;
const ALPHA = 0.05;

function ranks(x: number[]): number[] {
  const order = x.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const out = new Array<number>(x.length);
  for (let i = 0; i < order.length; ) {
    let j = i;
    while (j + 1 < order.length && order[j + 1]![0] === order[i]![0]) j++;
    for (let k = i; k <= j; k++) out[order[k]![1]] = (i + j) / 2;
    i = j + 1;
  }
  return out;
}

export function pearson(x: number[], y: number[]): number {
  const n = x.length;
  const mx = x.reduce((a, b) => a + b, 0) / n;
  const my = y.reduce((a, b) => a + b, 0) / n;
  let xy = 0;
  let xx = 0;
  let yy = 0;
  for (let i = 0; i < n; i++) {
    const dx = x[i]! - mx;
    const dy = y[i]! - my;
    xy += dx * dy;
    xx += dx * dx;
    yy += dy * dy;
  }
  return xx > 0 && yy > 0 ? Math.max(-1, Math.min(1, xy / Math.sqrt(xx * yy))) : NaN;
}

export const spearman = (x: number[], y: number[]): number => pearson(ranks(x), ranks(y));

/** The pairs where both were measured, with b read `lag` bins after a. */
export function paired(a: Float64Array, b: Float64Array, lag: number): { x: number[]; y: number[]; at: number[] } {
  const x: number[] = [];
  const y: number[] = [];
  const at: number[] = [];
  for (let i = Math.max(0, -lag); i < a.length && i + lag < b.length; i++) {
    if (Number.isNaN(a[i]!) || Number.isNaN(b[i + lag]!)) continue;
    x.push(a[i]!);
    y.push(b[i + lag]!);
    at.push(i);
  }
  return { x, y, at };
}

/** How alike neighbours are, over the pairs of neighbours that exist. */
function persistence(x: number[], at: number[]): number {
  const r = ranks(x);
  const p: number[] = [];
  const q: number[] = [];
  for (let i = 1; i < at.length; i++)
    if (at[i]! - at[i - 1]! === 1) {
      p.push(r[i - 1]!);
      q.push(r[i]!);
    }
  const v = p.length > 2 ? pearson(p, q) : 0;
  return Number.isNaN(v) ? 0 : v;
}

function independent(x: number[], y: number[], at: number[]): number {
  const k = Math.max(0, persistence(x, at)) * Math.max(0, persistence(y, at));
  return (x.length * (1 - k)) / (1 + k);
}

/** The two-sided chance of a value at least this far from the mean of a normal distribution. */
export function tail(z: number): number {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  return Math.min(1, t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * Math.exp(-x * x));
}

function chance(r: number, n: number): number {
  if (!(n > 3.5) || Number.isNaN(r)) return 1;
  return tail(Math.atanh(Math.min(0.999999, Math.abs(r))) * Math.sqrt(n - 3));
}

/** The changes between neighbouring bins, and where they are. */
function changesOf(x: number[], y: number[], at: number[]) {
  const out = { x: [] as number[], y: [] as number[], at: [] as number[] };
  for (let i = 1; i < at.length; i++)
    if (at[i]! - at[i - 1]! === 1) {
      out.x.push(x[i]! - x[i - 1]!);
      out.y.push(y[i]! - y[i - 1]!);
      out.at.push(at[i]!);
    }
  return out;
}

export type Verdict = "few" | "flat" | "none" | "together" | "opposite";
export type Relation = {
  lag: number;
  /** Bins where both were measured, and how many independent ones they are worth. */
  n: number;
  independent: number;
  /** Rank correlation, -1 to 1; NaN when it cannot be told. */
  r: number;
  /** The same of the changes from one bin to the next. */
  changes: number;
  verdict: Verdict;
  /** Both drift through the period and their changes do not follow each other: any two such series look related. */
  drift: boolean;
};

export function relation(a: Float64Array, b: Float64Array, lag: number, tries = 1): Relation {
  const { x, y, at } = paired(a, b, lag);
  const n = x.length;
  const none = { lag, n, independent: n, r: NaN, changes: NaN, drift: false };
  if (n < MIN_BINS) return { ...none, verdict: "few" };
  const r = spearman(x, y);
  if (Number.isNaN(r)) return { ...none, verdict: "flat" };
  const worth = independent(x, y, at);
  const d = changesOf(x, y, at);
  const changes = d.x.length >= MIN_BINS / 2 ? spearman(d.x, d.y) : NaN;
  const same = !Number.isNaN(changes) && Math.sign(changes) === Math.sign(r);
  const byChanges = same ? chance(changes, independent(d.x, d.y, d.at)) : 1;
  // Either the values or their changes may show it: series that trend hold few independent values, but their changes many.
  const sure = Math.min(chance(r, worth), byChanges) * 2 * tries < ALPHA;
  const trending = Math.abs(spearman(x, at)) > 0.5 && Math.abs(spearman(y, at)) > 0.5;
  return { lag, n, independent: worth, r, changes, verdict: sure ? (r > 0 ? "together" : "opposite") : "none", drift: trending && byChanges >= ALPHA };
}

/** The furthest lag looked at: a quarter of the period, at most 30 days, 72 hours or 12 weeks. */
export const maxLag = (bins: number, step: "hour" | "day" | "week"): number => Math.max(1, Math.min({ hour: 72, day: 30, week: 12 }[step], Math.floor(bins / 4)));

export function scan(a: Float64Array, b: Float64Array, max: number): Relation[] {
  const out: Relation[] = [];
  for (let lag = -max; lag <= max; lag++) out.push(relation(a, b, lag, 2 * max + 1));
  return out;
}

/** The strongest lag; the smallest shift wins between equals. */
export function strongest(all: Relation[]): Relation | null {
  let best: Relation | null = null;
  for (const x of all) {
    if (Number.isNaN(x.r)) continue;
    const d = Math.abs(x.r) - Math.abs(best?.r ?? 0);
    if (!best || d > 1e-9 || (d > -1e-9 && Math.abs(x.lag) < Math.abs(best.lag))) best = x;
  }
  return best;
}

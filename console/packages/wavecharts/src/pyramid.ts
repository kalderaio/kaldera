/**
 * A contiguous run of values on a regular time grid with a min/max pyramid.
 *
 * Level 0 is the data itself: one value per sample (raw) or one min and one max per bucket (envelope). Level k
 * holds the min and max of each full block of 2^k level-0 elements, so the min and max of any index range are
 * found in O(log n) by the bottom-up walk of a segment tree, and a view of width w costs O(w log n) however many
 * samples it spans. Only full blocks are stored, which keeps appends simple: a new element completes at most
 * one block per level.
 *
 * Buckets without data hold min = +Inf and max = −Inf, which the min and max ignore by construction.
 */

const INITIAL_CAPACITY = 1024;

class Grow {
  data: Float32Array;
  length = 0;
  constructor(capacity: number) {
    this.data = new Float32Array(Math.max(16, capacity));
  }
  push(v: number): void {
    if (this.length === this.data.length) {
      const next = new Float32Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    this.data[this.length++] = v;
  }
  set(i: number, v: number): void {
    this.data[i] = v;
  }
}

export type SegmentInit = {
  startMs: number;
  /** Milliseconds between elements: 1000 / sample rate for raw samples, the bucket width for envelopes. */
  stepMs: number;
  /** Raw samples (min and max are the same array) or bucket minima. */
  min: Float32Array;
  /** Bucket maxima; omitted for raw samples. */
  max?: Float32Array;
};

export class Segment {
  readonly startMs: number;
  readonly stepMs: number;
  /** True when each element is one sample (drawn as a line when zoomed in), false for envelope buckets. */
  readonly raw: boolean;
  private base: { min: Grow; max: Grow };
  /** levels[k - 1] holds level k. */
  private levels: { min: Grow; max: Grow }[] = [];

  constructor(init: SegmentInit) {
    this.startMs = init.startMs;
    this.stepMs = init.stepMs;
    this.raw = init.max === undefined;
    const n = init.min.length;
    const cap = Math.max(INITIAL_CAPACITY, n);
    const bmin = new Grow(cap);
    bmin.data.set(init.min);
    bmin.length = n;
    let bmax = bmin;
    if (init.max) {
      bmax = new Grow(cap);
      bmax.data.set(init.max);
      bmax.length = n;
    }
    this.base = { min: bmin, max: bmax };
    this.build();
  }

  get length(): number {
    return this.base.min.length;
  }

  /** Time just after the last element. */
  get endMs(): number {
    return this.startMs + this.length * this.stepMs;
  }

  /** Level-0 arrays (views; do not keep them across appends). */
  values(): { min: Float32Array; max: Float32Array } {
    return { min: this.base.min.data.subarray(0, this.length), max: this.base.max.data.subarray(0, this.length) };
  }

  private build(): void {
    this.levels = [];
    let prev = this.base;
    let n = this.length;
    while (n >= 2) {
      const m = n >> 1;
      const lmin = new Grow(Math.max(16, prev.min.data.length >> 1));
      const lmax = new Grow(Math.max(16, prev.max.data.length >> 1));
      const pmin = prev.min.data;
      const pmax = prev.max.data;
      for (let j = 0; j < m; j++) {
        const a = pmin[2 * j]!;
        const b = pmin[2 * j + 1]!;
        lmin.data[j] = a < b ? a : b;
        const c = pmax[2 * j]!;
        const d = pmax[2 * j + 1]!;
        lmax.data[j] = c > d ? c : d;
      }
      lmin.length = m;
      lmax.length = m;
      const level = { min: lmin, max: lmax };
      this.levels.push(level);
      prev = level;
      n = m;
    }
  }

  /** Appends one element (a sample, or a bucket's min and max), completing at most one block per level. */
  push(min: number, max: number = min): void {
    this.base.min.push(min);
    if (!this.raw) this.base.max.push(max);
    else if (min !== max) throw new Error("raw segments take one value per sample");
    let idx = this.length - 1;
    let prev = this.base;
    let k = 0;
    while ((idx & 1) === 1) {
      const j = idx >> 1;
      if (k === this.levels.length) this.levels.push({ min: new Grow(64), max: new Grow(64) });
      const level = this.levels[k]!;
      const a = prev.min.data[2 * j]!;
      const b = prev.min.data[2 * j + 1]!;
      const c = prev.max.data[2 * j]!;
      const d = prev.max.data[2 * j + 1]!;
      level.min.push(a < b ? a : b);
      level.max.push(c > d ? c : d);
      prev = level;
      idx = j;
      k++;
    }
  }

  /**
   * Widens the last element's envelope (folding a live sample into the newest bucket). Only the blocks that
   * contain the last element can change, and only those already complete are stored.
   */
  widenLast(min: number, max: number): void {
    const i = this.length - 1;
    if (i < 0 || this.raw) throw new Error("widenLast needs a non-empty envelope segment");
    const bm = this.base.min.data;
    const bM = this.base.max.data;
    if (min < bm[i]!) bm[i] = min;
    if (max > bM[i]!) bM[i] = max;
    let idx = i;
    for (let k = 0; k < this.levels.length; k++) {
      idx >>= 1;
      const level = this.levels[k]!;
      if (idx >= level.min.length) break;
      if (min < level.min.data[idx]!) level.min.data[idx] = min;
      if (max > level.max.data[idx]!) level.max.data[idx] = max;
    }
  }

  /** Min and max of elements [a, b), written into out[0] and out[1]; +Inf and −Inf when the range is empty. */
  rangeMinMax(a: number, b: number, out: Float64Array): void {
    let lo = Infinity;
    let hi = -Infinity;
    if (a < 0) a = 0;
    if (b > this.length) b = this.length;
    let level = 0;
    while (a < b) {
      const src = level === 0 ? this.base : this.levels[level - 1];
      if (!src) break;
      const mn = src.min.data;
      const mx = src.max.data;
      if (a & 1) {
        if (mn[a]! < lo) lo = mn[a]!;
        if (mx[a]! > hi) hi = mx[a]!;
        a++;
      }
      if (b & 1) {
        b--;
        if (mn[b]! < lo) lo = mn[b]!;
        if (mx[b]! > hi) hi = mx[b]!;
      }
      a >>= 1;
      b >>= 1;
      level++;
    }
    out[0] = lo;
    out[1] = hi;
  }

  /**
   * Fills columns [c0, c1) of a view (column c covers [t0 + c·dt, t0 + (c+1)·dt)) with this segment's min and max,
   * merging with what is already there (NaN = nothing yet). The fast path: each column reads the
   * blocks of one pyramid level, chosen so a column spans at least two blocks; column edges snap to block edges,
   * an error of at most half a column. Elements after the last full block are read from level 0.
   */
  fillColumns(t0: number, dt: number, c0: number, c1: number, outMin: Float32Array, outMax: Float32Array): void {
    const n = this.length;
    if (n === 0) return;
    const perCol = dt / this.stepMs;
    let L = 0;
    while (L < this.levels.length && 2 ** (L + 2) <= perCol) L++;
    const B = 2 ** L;
    const lv = L === 0 ? this.base : this.levels[L - 1]!;
    const lmin = lv.min.data;
    const lmax = lv.max.data;
    const nb = L === 0 ? n : lv.min.length;
    const bmin = this.base.min.data;
    const bmax = this.base.max.data;
    const tailStart = nb * B; // first level-0 element not inside a full block
    const start = this.startMs;
    const step = this.stepMs;
    const raw = this.raw;
    for (let c = c0; c < c1; c++) {
      const tc = t0 + c * dt;
      let a = (tc - start) / step;
      let b = (tc + dt - start) / step;
      if (raw) {
        a = Math.ceil(a - 1e-9);
        b = Math.ceil(b - 1e-9);
      } else {
        a = Math.floor(a);
        b = Math.ceil(b);
      }
      if (a < 0) a = 0;
      if (b > n) b = n;
      if (a >= b) continue;
      let lo = Infinity;
      let hi = -Infinity;
      const j0 = Math.floor(a / B);
      const j1 = Math.min(nb, Math.ceil(b / B));
      for (let j = j0; j < j1; j++) {
        const x = lmin[j]!;
        const y = lmax[j]!;
        if (x < lo) lo = x;
        if (y > hi) hi = y;
      }
      if (b > tailStart) {
        for (let i = Math.max(a, tailStart); i < b; i++) {
          const x = bmin[i]!;
          const y = bmax[i]!;
          if (x < lo) lo = x;
          if (y > hi) hi = y;
        }
      }
      if (lo > hi) continue;
      const m = outMin[c]!;
      if (m !== m || lo < m) outMin[c] = lo;
      const M = outMax[c]!;
      if (M !== M || hi > M) outMax[c] = hi;
    }
  }
}

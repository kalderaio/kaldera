/**
 * Ring buffers for the live waveform view, and min/max decimation to one point per pixel column.
 *
 * Records of one stream arrive forward in time; a jump of more than GAP_PERIODS sample periods breaks the line. A
 * record overlapping data already held (reconnect backfill resends recent records) is trimmed to its new samples.
 */

export const GAP_PERIODS = 1.5;

export class ChannelBuffer {
  readonly rate: number;
  readonly capacity: number;
  /** Sample times, seconds since the epoch. */
  private readonly t: Float64Array;
  private readonly v: Float64Array;
  /** 1 when the line breaks before this sample (a gap, or data lost on the connection). */
  private readonly brk: Uint8Array;
  private head = 0;
  private count = 0;
  private lastT: number | null = null;
  private pendingBreak = false;
  /** When the latest record arrived (ms since the epoch, client clock). */
  lastArrival: number | null = null;

  constructor(rate: number, windowSeconds: number) {
    if (!(rate > 0)) throw new Error("sample rate must be positive");
    this.rate = rate;
    // The window plus headroom for one late trim and a backfill record that straddles the window start.
    this.capacity = Math.ceil(rate * windowSeconds * 1.1) + 1024;
    this.t = new Float64Array(this.capacity);
    this.v = new Float64Array(this.capacity);
    this.brk = new Uint8Array(this.capacity);
  }

  get size(): number {
    return this.count;
  }

  /** Time just after the last sample (where the next record should start), or null when empty. */
  get end(): number | null {
    return this.lastT === null ? null : this.lastT + 1 / this.rate;
  }

  /** Appends a record. Returns the number of samples added (0 when the record was entirely old). */
  append(startSeconds: number, samples: ArrayLike<number>, arrivalMs = Date.now()): number {
    const period = 1 / this.rate;
    let added = 0;
    for (let i = 0; i < samples.length; i++) {
      const ts = startSeconds + i * period;
      if (this.lastT !== null && ts <= this.lastT + period * 0.5) continue; // already held
      const gap = this.lastT !== null && ts - this.lastT > GAP_PERIODS * period;
      this.push(ts, samples[i]!, gap || this.pendingBreak);
      this.pendingBreak = false;
      this.lastT = ts;
      added++;
    }
    this.lastArrival = arrivalMs;
    return added;
  }

  /** The connection lost data: break the line before the next sample even if its time looks continuous. */
  markGap(): void {
    if (this.lastT !== null) this.pendingBreak = true;
  }

  trimBefore(seconds: number): void {
    while (this.count > 0 && this.t[this.head]! < seconds) {
      this.head = (this.head + 1) % this.capacity;
      this.count--;
    }
  }

  private push(ts: number, value: number, brk: boolean) {
    const at = (this.head + this.count) % this.capacity;
    this.t[at] = ts;
    this.v[at] = value;
    this.brk[at] = brk ? 1 : 0;
    if (this.count === this.capacity) this.head = (this.head + 1) % this.capacity;
    else this.count++;
  }

  /** Index (0 = oldest) of the first sample at or after `seconds`. Binary search: times only increase. */
  private firstAtOrAfter(seconds: number): number {
    let lo = 0;
    let hi = this.count;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.t[(this.head + mid) % this.capacity]! < seconds) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** Visits [from, to) in time order. */
  forEach(from: number, to: number, fn: (t: number, v: number, brk: boolean) => void): void {
    for (let i = this.firstAtOrAfter(from); i < this.count; i++) {
      const k = (this.head + i) % this.capacity;
      const ts = this.t[k]!;
      if (ts >= to) break;
      fn(ts, this.v[k]!, this.brk[k] === 1);
    }
  }

  /** Minimum, maximum and mean of the samples since `from`, for the text alternative. */
  stats(from: number): { count: number; min: number; max: number; mean: number } | null {
    let n = 0;
    let min = Infinity;
    let max = -Infinity;
    let sum = 0;
    this.forEach(from, Infinity, (_t, v) => {
      n++;
      sum += v;
      if (v < min) min = v;
      if (v > max) max = v;
    });
    return n === 0 ? null : { count: n, min, max, mean: sum / n };
  }
}

/** uPlot data for one strip: x, min, max. null in min/max breaks the line. */
export type StripData = { x: number[]; min: (number | null)[]; max: (number | null)[]; decimated: boolean };

/**
 * Min/max per pixel column over [start, end). Columns are aligned to absolute time (multiples of the column
 * width), not to the window start, so the envelope does not shimmer as the window scrolls. A break in the
 * buffer becomes a null point between columns, so uPlot does not join across a gap.
 */
export function decimateColumns(buf: ChannelBuffer, start: number, end: number, columns: number): StripData {
  const out: StripData = { x: [], min: [], max: [], decimated: false };
  const cols = Math.max(1, Math.floor(columns));
  const width = (end - start) / cols;
  if (!(width > 0)) return out;
  let col = Number.NaN;
  let lo = 0;
  let hi = 0;
  let n = 0;
  let prevT = Number.NaN;
  const flush = () => {
    if (n === 0) return;
    out.x.push((col + 0.5) * width);
    out.min.push(lo);
    out.max.push(hi);
    if (n > 1) out.decimated = true;
    n = 0;
  };
  buf.forEach(start, end, (t, v, brk) => {
    const c = Math.floor(t / width);
    if (brk && n + out.x.length > 0) {
      // Close the column before the gap and put a null point inside the gap.
      flush();
      out.x.push((prevT + t) / 2);
      out.min.push(null);
      out.max.push(null);
    } else if (c !== col) {
      flush();
    }
    if (n === 0) {
      col = c;
      lo = v;
      hi = v;
    } else {
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    n++;
    prevT = t;
  });
  flush();
  // Two points in one column after a break can share an x; keep x strictly increasing for uPlot.
  for (let i = 1; i < out.x.length; i++) if (out.x[i]! <= out.x[i - 1]!) out.x[i] = out.x[i - 1]! + width * 1e-3;
  return out;
}

/** Reconnect delay: 1 s, 2 s, 4 s … capped at 30 s. */
export function backoffSeconds(attempt: number): number {
  return Math.min(30, 2 ** Math.max(0, attempt));
}

/** Reconnect backfill: time since the last sample, between 1 s and the window; the whole window with no data. */
export function resumeBackfill(lastSampleSeconds: number | null, nowSeconds: number, windowSeconds: number): number {
  if (lastSampleSeconds === null) return windowSeconds;
  return Math.max(1, Math.min(windowSeconds, Math.ceil(nowSeconds - lastSampleSeconds) + 1));
}

/**
 * Incremental decimateColumns for one scrolling strip. Columns are aligned to absolute time, so finished columns
 * never change: per frame only new samples are folded in (O(new samples + columns) instead of a pass over
 * 60,000 samples per channel at 100 Hz × 10 min). It starts over when the column width changes.
 */
export class StripDecimator {
  private width = 0;
  private xs: number[] = [];
  private lo: (number | null)[] = [];
  private hi: (number | null)[] = [];
  private head = 0;
  private lastT = -Infinity;
  private col = Number.NaN;
  private cLo = 0;
  private cHi = 0;
  private n = 0;
  private prevT = Number.NaN;
  private decimated = false;

  private reset(width: number) {
    this.width = width;
    this.xs = [];
    this.lo = [];
    this.hi = [];
    this.head = 0;
    this.lastT = -Infinity;
    this.col = Number.NaN;
    this.n = 0;
    this.prevT = Number.NaN;
    this.decimated = false;
  }

  private flush() {
    if (this.n === 0) return;
    this.xs.push((this.col + 0.5) * this.width);
    this.lo.push(this.cLo);
    this.hi.push(this.cHi);
    if (this.n > 1) this.decimated = true;
    this.n = 0;
  }

  update(buf: ChannelBuffer, start: number, end: number, columns: number): StripData {
    const cols = Math.max(1, Math.floor(columns));
    const width = (end - start) / cols;
    if (!(width > 0)) return { x: [], min: [], max: [], decimated: false };
    if (Math.abs(width - this.width) > width * 1e-6) this.reset(width);
    const from = this.lastT === -Infinity ? start : this.lastT + 1e-9;
    buf.forEach(from, Infinity, (t, v, brk) => {
      const c = Math.floor(t / width);
      if (brk && this.n + this.xs.length - this.head > 0) {
        this.flush();
        this.xs.push((this.prevT + t) / 2);
        this.lo.push(null);
        this.hi.push(null);
      } else if (c !== this.col) {
        this.flush();
      }
      if (this.n === 0) {
        this.col = c;
        this.cLo = v;
        this.cHi = v;
      } else {
        if (v < this.cLo) this.cLo = v;
        if (v > this.cHi) this.cHi = v;
      }
      this.n++;
      this.prevT = t;
      this.lastT = t;
    });
    // Drop what scrolled out of the window (keep one point before it, so the line enters from the edge).
    while (this.head + 1 < this.xs.length && this.xs[this.head + 1]! < start) this.head++;
    if (this.head > 4096) {
      this.xs = this.xs.slice(this.head);
      this.lo = this.lo.slice(this.head);
      this.hi = this.hi.slice(this.head);
      this.head = 0;
    }
    const x = this.xs.slice(this.head);
    const min = this.lo.slice(this.head);
    const max = this.hi.slice(this.head);
    // The column still filling is drawn too, without closing it.
    if (this.n > 0) {
      x.push((this.col + 0.5) * width);
      min.push(this.cLo);
      max.push(this.cHi);
    }
    for (let i = 1; i < x.length; i++) if (x[i]! <= x[i - 1]!) x[i] = x[i - 1]! + width * 1e-3;
    return { x, min, max, decimated: this.decimated || this.n > 1 };
  }
}

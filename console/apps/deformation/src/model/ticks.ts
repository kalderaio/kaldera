/** Axis ticks for values and for time: hours in the display time zone, days and longer in UTC like the solutions. */
import { zoneTicks } from "@openkaldera/app-sdk";

export function niceStep(span: number, target = 4): number {
  if (!(span > 0)) return 1;
  const raw = span / target;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / pow;
  return (n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10) * pow;
}

export function valueTicks(lo: number, hi: number, target = 4): number[] {
  const step = niceStep(hi - lo, target);
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Math.round(v / step) * step + 0);
  return out;
}

/** The value extent with a margin, never empty; NaNs ignored. */
export function extent(values: Iterable<number>, minSpan = 1, margin = 0.08): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (!Number.isFinite(v)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (!Number.isFinite(lo)) return [-minSpan / 2, minSpan / 2];
  if (hi - lo < minSpan) {
    const c = (hi + lo) / 2;
    lo = c - minSpan / 2;
    hi = c + minSpan / 2;
  }
  const m = (hi - lo) * margin;
  return [lo - m, hi + m];
}

const DAY = 86_400_000;
export type TimeTick = { t: number; major: boolean };

/** Ticks at whole days, weeks, months or years, about `target` across the span. */
export function timeTicks(start: number, end: number, target = 6, zone?: string): TimeTick[] {
  const days = (end - start) / DAY;
  const out: TimeTick[] = [];
  if (days <= 2) {
    const hours = (end - start) / 3_600_000;
    const step = [0.25, 0.5, 1, 2, 3, 6, 12].find((h) => hours / h <= target) ?? 12;
    const ms = step * 3_600_000;
    const midnights = new Set(zoneTicks(start, end, DAY, zone));
    return zoneTicks(start, end, ms, zone).map((t) => ({ t, major: midnights.has(t) }));
  }
  if (days <= 21) {
    const step = Math.max(1, Math.round(days / target));
    for (let t = Math.ceil(start / DAY) * DAY; t <= end; t += step * DAY) out.push({ t, major: new Date(t).getUTCDate() === 1 });
    return out;
  }
  if (days <= 75) {
    const step = days <= 40 ? 7 : 14;
    const d = new Date(Math.ceil(start / DAY) * DAY);
    while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() + 1);
    for (let t = d.getTime(); t <= end; t += step * DAY) out.push({ t, major: false });
    return out;
  }
  const months = days / 30.44;
  const step = [1, 2, 3, 6, 12].find((m) => months / m <= target) ?? 12;
  const d = new Date(start);
  const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
  for (let y = first.getUTCFullYear(), m = first.getUTCMonth(); ; m += 1) {
    const t = Date.UTC(y, m, 1);
    if (t > end) break;
    if (new Date(t).getUTCMonth() % step === 0) out.push({ t, major: new Date(t).getUTCMonth() === 0 });
  }
  return out;
}

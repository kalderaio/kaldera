export const HOUR = 3_600_000;
/** A storm ends after this many hours with less than DRY_MM per hour. */
const DRY_HOURS = 3;
const DRY_MM = 0.5;

/** Rain intensity classes (mm/h): light, moderate, heavy, very heavy, extreme. Class 0 is dry. */
const RAIN_CLASS_LIMITS = [0.1, 5, 10, 20, 50] as const;
export function rainClass(mmPerHour: number | null): number {
  if (mmPerHour === null || mmPerHour < RAIN_CLASS_LIMITS[0]) return 0;
  let c = 0;
  for (let i = 0; i < RAIN_CLASS_LIMITS.length; i++) if (mmPerHour >= RAIN_CLASS_LIMITS[i]!) c = i + 1;
  return c;
}

const round1 = (v: number) => Math.round(v * 10) / 10;

/** Rolling totals over a window, one per step (the window ends at the step). */
export function rolling(values: (number | null)[], n: number): (number | null)[] {
  const out: (number | null)[] = [];
  let run = 0;
  for (let i = 0; i < values.length; i++) {
    run += values[i] ?? 0;
    if (i >= n) run -= values[i - n] ?? 0;
    out.push(values[i] === null ? null : Math.max(0, run));
  }
  return out;
}

export const idIntensity = (c: { a: number; b: number }, hours: number) => c.a * Math.pow(Math.max(hours, 1 / 6), -c.b);

/** The running total of the current storm at each step; null outside a storm or where data is missing. */
export function stormCumulative(values: (number | null)[], stepS: number): (number | null)[] {
  const perHour = 3600 / stepS;
  const dryGap = DRY_HOURS * perHour;
  const out: (number | null)[] = [];
  let cum = 0;
  let lastWet = -Infinity;
  let inStorm = false;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if ((v ?? 0) * perHour >= DRY_MM) {
      if (!inStorm) cum = 0;
      inStorm = true;
      lastWet = i;
    } else if (inStorm && i - lastWet >= dryGap) inStorm = false;
    if (inStorm) cum += v ?? 0;
    out.push(v === null ? null : inStorm ? round1(cum) : 0);
  }
  return out;
}

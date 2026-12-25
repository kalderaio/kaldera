/**
 * Polyphase resampling as SciPy's resample_poly(x, up, down) with its default Kaiser (β 5) anti-alias FIR of
 * 20·max(up, down) + 1 taps: upsample by zero insertion, filter, keep every down-th sample, trimmed so the output
 * samples sit on the input's time base. padtype "mean" removes the mean first and adds it back (no edge step).
 */

function gcd(a: number, b: number): number {
  while (b) [a, b] = [b, a % b];
  return a;
}

function besselI0(x: number): number {
  let sum = 1;
  let term = 1;
  const q = (x * x) / 4;
  for (let k = 1; k < 200; k++) {
    term *= q / (k * k);
    sum += term;
    if (term < sum * 1e-17) break;
  }
  return sum;
}

const sinc = (x: number) => (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x));

/** SciPy's firwin(numtaps, cutoff, window=("kaiser", beta)) low-pass, cutoff relative to Nyquist, unit DC gain. */
export function firwinKaiser(numtaps: number, cutoff: number, beta = 5): Float64Array {
  const h = new Float64Array(numtaps);
  const alpha = (numtaps - 1) / 2;
  const i0b = besselI0(beta);
  let s = 0;
  for (let n = 0; n < numtaps; n++) {
    const m = n - alpha;
    const r = numtaps > 1 ? (2 * n) / (numtaps - 1) - 1 : 0;
    const w = besselI0(beta * Math.sqrt(Math.max(0, 1 - r * r))) / i0b;
    h[n] = cutoff * sinc(cutoff * m) * w;
    s += h[n]!;
  }
  for (let n = 0; n < numtaps; n++) h[n]! /= s;
  return h;
}

const outputLen = (lenH: number, nIn: number, up: number, down: number) => Math.floor(((nIn - 1) * up + lenH - 1) / down) + 1;

export function resamplePoly(x: ArrayLike<number>, up: number, down: number, padtype: "constant" | "mean" = "constant"): Float64Array {
  if (!(Number.isInteger(up) && Number.isInteger(down) && up > 0 && down > 0)) throw new RangeError("up and down must be positive integers");
  const g = gcd(up, down);
  up /= g;
  down /= g;
  const nIn = x.length;
  if (up === 1 && down === 1) return Float64Array.from(x);
  let bg = 0;
  if (padtype === "mean" && nIn > 0) {
    for (let i = 0; i < nIn; i++) bg += x[i]!;
    bg /= nIn;
  }
  const nOut = Math.ceil((nIn * up) / down);
  const maxRate = Math.max(up, down);
  const halfLen = 10 * maxRate;
  const base = firwinKaiser(2 * halfLen + 1, 1 / maxRate);
  const nPre = down - (halfLen % down);
  const nPreRemove = Math.floor((halfLen + nPre) / down);
  let nPost = 0;
  while (outputLen(base.length + nPre + nPost, nIn, up, down) < nOut + nPreRemove) nPost++;
  const h = new Float64Array(nPre + base.length + nPost);
  for (let i = 0; i < base.length; i++) h[nPre + i] = base[i]! * up;
  const y = new Float64Array(nOut);
  for (let k = 0; k < nOut; k++) {
    const m = (k + nPreRemove) * down;
    let acc = 0;
    // xu[j] is x[j / up] at multiples of up: taps h[m - j] for those j.
    const jmin = Math.max(0, m - h.length + 1);
    const jmax = Math.min(m, (nIn - 1) * up);
    for (let j = Math.ceil(jmin / up) * up; j <= jmax; j += up) acc += h[m - j]! * (x[j / up]! - bg);
    y[k] = acc + bg;
  }
  return y;
}

/** Integer up and down factors for a rate change, from rates rounded to a millihertz. */
export function rateRatio(fromHz: number, toHz: number): { up: number; down: number } {
  const a = Math.round(fromHz * 1000);
  const b = Math.round(toHz * 1000);
  if (!(a > 0 && b > 0)) throw new RangeError("rates must be positive");
  const g = gcd(a, b);
  return { up: b / g, down: a / g };
}

/** x at fromHz resampled to toHz (a rational change; the factors must stay below 1000). */
export function resampleTo(x: ArrayLike<number>, fromHz: number, toHz: number, padtype: "constant" | "mean" = "mean"): Float64Array {
  const { up, down } = rateRatio(fromHz, toHz);
  if (up > 1000 || down > 1000) throw new RangeError(`no small rational ratio between ${fromHz} and ${toHz} Hz`);
  return resamplePoly(x, up, down, padtype);
}

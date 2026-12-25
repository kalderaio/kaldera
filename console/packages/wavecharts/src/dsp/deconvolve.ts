/**
 * Instrument response removal as ObsPy's Trace.remove_response does it: detrend, taper, divide the spectrum by the
 * response (water level on its amplitude, cosine pre-filter band), back to time. Output is ground motion in SI
 * units, or a Wood-Anderson seismogram in mm.
 */
import { irfft, nextPow2, rfft } from "./fft";
import { evaluateResponse, quantityOf, responseKind, unitScale, woodAndersonAt, type ChannelResponse, type Quantity } from "./response";

export type Output = Quantity | "wood-anderson";

/** Corner frequencies f1 < f2 < f3 < f4 of the cosine pre-filter, Hz. */
export type PreFilter = [number, number, number, number];

export type RemoveOptions = {
  output: Output;
  preFilter: PreFilter | null;
  /** dB below the response's peak amplitude; null for none. */
  waterLevel: number | null;
  /** Share of the window tapered at each end. */
  taper?: number;
};

export const OUTPUT_UNIT: Record<Output, string> = { displacement: "m", velocity: "m/s", acceleration: "m/s²", "wood-anderson": "mm" };

const ORDER: Record<Quantity, number> = { displacement: 0, velocity: 1, acceleration: 2 };

/** A pre-filter that suits a sampling rate and window: from about 2/window to 90% of Nyquist. */
export function defaultPreFilter(rate: number, seconds: number): PreFilter {
  const nyq = rate / 2;
  const lo = Math.max(0.005, Math.min(0.5, 4 / Math.max(1, seconds)));
  return [lo / 2, lo, nyq * 0.8, nyq * 0.9].map((v) => Number(v.toPrecision(3))) as PreFilter;
}

export function cosineTaper(f: number, p: PreFilter): number {
  const [f1, f2, f3, f4] = p;
  if (f <= f1 || f >= f4) return 0;
  if (f < f2) return 0.5 * (1 - Math.cos((Math.PI * (f - f1)) / (f2 - f1)));
  if (f > f3) return 0.5 * (1 + Math.cos((Math.PI * (f - f3)) / (f4 - f3)));
  return 1;
}

/** Removes the mean and the least-squares line, then applies a cosine taper of `share` at each end. */
export function prepare(x: ArrayLike<number>, share = 0.05): Float64Array {
  const n = x.length;
  const y = new Float64Array(n);
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    const v = x[i]!;
    sx += i;
    sy += v;
    sxx += i * i;
    sxy += i * v;
  }
  const den = n * sxx - sx * sx;
  const slope = den ? (n * sxy - sx * sy) / den : 0;
  const icept = (sy - slope * sx) / (n || 1);
  for (let i = 0; i < n; i++) y[i] = x[i]! - (icept + slope * i);
  const ramp = Math.floor(n * share);
  for (let i = 0; i < ramp; i++) {
    const w = 0.5 * (1 - Math.cos((Math.PI * i) / ramp));
    y[i]! *= w;
    y[n - 1 - i]! *= w;
  }
  return y;
}

export class NoResponseError extends Error {
  constructor(sid: string) {
    super(`${sid} has no instrument response`);
    this.name = "NoResponseError";
  }
}

/**
 * Removes the response of channel `c` from counts `x` sampled at `rate`. Throws NoResponseError when the
 * channel has neither stages nor a usable sensitivity: nothing is guessed.
 */
export function removeResponse(x: ArrayLike<number>, rate: number, c: ChannelResponse, o: RemoveOptions): Float64Array {
  const kind = responseKind(c);
  if (kind === "none") throw new NoResponseError(c.sid);
  const units = kind === "full" ? c.response!.input_units : (c.sensitivity?.input_units ?? c.response!.input_units);
  const qin = quantityOf(units)!;
  const scale = unitScale(units);
  const n = x.length;
  const y = prepare(x, o.taper ?? 0.05);
  // ObsPy pads to 2n - 2; a quarter of the window keeps the wrap-around clear of it at half the cost.
  const nfft = nextPow2(Math.max(2, Math.ceil(n * 1.25)));
  const spec = rfft(y, nfft);
  const bins = nfft / 2 + 1;
  const df = rate / nfft;
  const freqs = new Float64Array(bins);
  for (let k = 0; k < bins; k++) freqs[k] = k * df;
  const h = evaluateResponse(c, freqs);
  const qout: Quantity = o.output === "wood-anderson" ? "displacement" : o.output;
  const power = ORDER[qin] - ORDER[qout];
  // Counts per metre-based output unit: H · (iω)^power / scale.
  for (let k = 0; k < bins; k++) {
    let hr = h.re[k]! / scale;
    let hi = h.im[k]! / scale;
    const w = 2 * Math.PI * freqs[k]!;
    for (let p = 0; p < Math.abs(power); p++) {
      if (power > 0) [hr, hi] = [-hi * w, hr * w];
      else if (w > 0) [hr, hi] = [hi / w, -hr / w];
      else [hr, hi] = [0, 0];
    }
    h.re[k] = hr;
    h.im[k] = hi;
  }
  let peak = 0;
  for (let k = 0; k < bins; k++) peak = Math.max(peak, Math.hypot(h.re[k]!, h.im[k]!));
  const floor = o.waterLevel === null ? 0 : peak * 10 ** (-o.waterLevel / 20);
  for (let k = 0; k < bins; k++) {
    let hr = h.re[k]!;
    let hi = h.im[k]!;
    let a = Math.hypot(hr, hi);
    let gr = 0;
    let gi = 0;
    if (a > 0) {
      if (a < floor) {
        hr *= floor / a;
        hi *= floor / a;
        a = floor;
      }
      const d = a * a;
      gr = hr / d;
      gi = -hi / d;
    }
    const taper = o.preFilter ? cosineTaper(freqs[k]!, o.preFilter) : 1;
    if (o.output === "wood-anderson") {
      const [wr, wi] = woodAndersonAt(freqs[k]!);
      [gr, gi] = [gr * wr - gi * wi, gr * wi + gi * wr];
      gr *= 1000;
      gi *= 1000;
    }
    const sr = spec.re[k]!;
    const si = spec.im[k]!;
    spec.re[k] = (sr * gr - si * gi) * taper;
    spec.im[k] = (sr * gi + si * gr) * taper;
  }
  return irfft(spec.re, spec.im, nfft).subarray(0, n);
}

/** The amplitude response |H| in counts per input unit at log-spaced frequencies, for the response plot. */
export function responseCurve(c: ChannelResponse, fmin: number, fmax: number, points = 160): { f: Float64Array; amp: Float64Array } {
  const f = new Float64Array(points);
  const r = Math.log(fmax / fmin);
  for (let i = 0; i < points; i++) f[i] = fmin * Math.exp((r * i) / (points - 1));
  const h = evaluateResponse(c, f);
  const amp = new Float64Array(points);
  for (let i = 0; i < points; i++) amp[i] = Math.hypot(h.re[i]!, h.im[i]!);
  return { f, amp };
}

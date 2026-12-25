/**
 * Notch filters for mains hum, designed as SciPy's iirnotch(w0, Q, fs) (one biquad per frequency), applied causally
 * (lfilter) or zero-phase (filtfilt with SciPy's default odd padding of 3·max(len(a), len(b)) samples).
 */
import { sosfiltfilt, sosfiltInPlace, type Sos } from "../filter";

export const NOTCH_Q = 30;

/** iirnotch's b and a for a notch at f Hz with quality factor q. Throws when f is not below Nyquist. */
export function iirnotch(f: number, q: number, fs: number): { b: [number, number, number]; a: [number, number, number] } {
  const nyq = fs / 2;
  if (!(f > 0 && f < nyq)) throw new RangeError(`notch ${f} Hz must be between 0 and ${nyq} Hz (Nyquist)`);
  if (!(q > 0)) throw new RangeError("notch quality factor must be positive");
  const w0 = (f / nyq) * Math.PI;
  const bw = ((f / nyq) / q) * Math.PI;
  const gb = 1 / Math.SQRT2;
  const beta = (Math.sqrt(1 - gb * gb) / gb) * Math.tan(bw / 2);
  const gain = 1 / (1 + beta);
  const c = Math.cos(w0);
  return { b: [gain, -2 * gain * c, gain], a: [1, -2 * gain * c, 2 * gain - 1] };
}

/** Notches at f and, with harmonics > 1, at its multiples below Nyquist, as second-order sections. */
export function notchSos(f: number, fs: number, q = NOTCH_Q, harmonics = 1): Sos {
  const out: number[] = [];
  for (let k = 1; k <= Math.max(1, harmonics); k++) {
    if (k > 1 && k * f >= fs / 2) break;
    const { b, a } = iirnotch(k * f, q, fs);
    out.push(...b, ...a);
  }
  return Float64Array.from(out);
}

/** Causal notch filtering from rest (SciPy's lfilter). */
export function notchFilter(x: ArrayLike<number>, f: number, fs: number, q = NOTCH_Q, harmonics = 1): Float64Array {
  const sos = notchSos(f, fs, q, harmonics);
  const y = Float64Array.from(x);
  sosfiltInPlace(sos, y, new Float64Array(sos.length / 3));
  return y;
}

/** Zero-phase notch filtering (SciPy's filtfilt; for several harmonics, each notch in turn). */
export function notchFiltfilt(x: ArrayLike<number>, f: number, fs: number, q = NOTCH_Q, harmonics = 1): Float64Array {
  const sos = notchSos(f, fs, q, harmonics);
  let y: Float64Array = Float64Array.from(x);
  for (let i = 0; i < sos.length; i += 6) y = sosfiltfilt(sos.subarray(i, i + 6), y, 9);
  return y;
}

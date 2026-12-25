/** Analysis on held data: spectrograms and the amplitude preview. */
import { sosfiltfilt, type Sos } from "../filter";
import { spectrogram, spectrogramPixels } from "../spectrogram";
import type { WaveEngine } from "./WaveEngine";
import type { AmplitudePreview, SpectrogramResponse } from "./types";

export async function spectrogramOf(c: WaveEngine, key: string, filter: string | undefined, t0: number, t1: number, fmax?: number): Promise<SpectrogramResponse> {
  const segs = c.segments(key, filter).filter((s) => s.raw && s.endMs > t0 && s.startMs < t1);
  if (segs.length === 0) return null;
  // The longest overlapping segment (spectrograms across gaps are not meaningful).
  const s = segs.reduce((a, b) => (Math.min(b.endMs, t1) - Math.max(b.startMs, t0) > Math.min(a.endMs, t1) - Math.max(a.startMs, t0) ? b : a));
  const a = Math.max(0, Math.floor((t0 - s.startMs) / s.stepMs));
  const b = Math.min(s.length, Math.ceil((t1 - s.startMs) / s.stepMs));
  const rate = 1000 / s.stepMs;
  const sp = spectrogram(s.values().min.subarray(a, b), s.startMs + a * s.stepMs, rate);
  if (!sp) return null;
  const px = spectrogramPixels(sp, Math.min(fmax ?? sp.fmax, sp.fmax));
  const shownFmax = Math.min(fmax ?? sp.fmax, sp.fmax);
  const tEnd = sp.t0 + (sp.frames - 1) * sp.dtMs;
  if (typeof ImageData !== "undefined" && typeof createImageBitmap !== "undefined") {
    const bitmap = await createImageBitmap(new ImageData(px.data as Uint8ClampedArray<ArrayBuffer>, px.width, px.height));
    return { bitmap, pixels: null, width: px.width, height: px.height, t0: sp.t0, t1: tEnd, fmax: shownFmax };
  }
  return { bitmap: null, pixels: px.data, width: px.width, height: px.height, t0: sp.t0, t1: tEnd, fmax: shownFmax };
}

/**
 * The picking preview (marked as a preview; the magnitude application's values replace it): counts
 * to ground velocity by the overall sensitivity, a 1 Hz high-pass, integration to displacement, half the
 * peak-to-peak in µm. Acceleration sensors are integrated twice. Without a usable gain the value is in counts.
 */
export function measureAmplitude(c: WaveEngine, key: string, t0: number, t1: number, gain: number, gainUnit: string): AmplitudePreview {
  const segs = (c.data.get(key) ?? []).filter((s) => s.raw && s.endMs > t0 && s.startMs < t1);
  if (segs.length === 0) return null;
  const s = segs.reduce((a, b) => (b.length > a.length ? b : a));
  const rate = 1000 / s.stepMs;
  // Ten seconds either side settle the filter; the peak is measured inside [t0, t1) only.
  const padN = Math.round(10 * rate);
  const a0 = Math.max(0, Math.floor((t0 - s.startMs) / s.stepMs));
  const b0 = Math.min(s.length, Math.ceil((t1 - s.startMs) / s.stepMs));
  if (b0 - a0 < 2) return null;
  const a = Math.max(0, a0 - padN);
  const b = Math.min(s.length, b0 + padN);
  const v = s.values().min.subarray(a, b);
  const unit = gainUnit.toUpperCase().replace(/\s/g, "");
  const integrations = unit === "M/S" ? 1 : unit === "M/S**2" || unit === "M/S2" ? 2 : unit === "M" ? 0 : -1;
  if (!(gain > 0) || integrations < 0) {
    let lo = Infinity;
    let hi = -Infinity;
    let peak = a0;
    for (let i = a0 - a; i < b0 - a; i++) {
      if (v[i]! < lo) lo = v[i]!;
      if (v[i]! > hi) hi = v[i]!;
    }
    for (let i = a0 - a; i < b0 - a; i++) if (v[i] === hi) peak = i + a;
    return { value: (hi - lo) / 2, unit: "counts", peakMs: s.startMs + peak * s.stepMs, method: "preview-sensitivity-v1" };
  }
  let x: Float64Array = new Float64Array(v.length);
  let mean = 0;
  for (let i = 0; i < v.length; i++) mean += v[i]!;
  mean /= v.length;
  for (let i = 0; i < v.length; i++) x[i] = (v[i]! - mean) / gain;
  let hp: Sos;
  try {
    hp = c.sos({ type: "hp", f: 1 }, rate);
  } catch {
    return null;
  }
  x = sosfiltfilt(hp, x);
  for (let k = 0; k < integrations; k++) {
    const y = new Float64Array(x.length);
    const dt = 1 / rate;
    for (let i = 1; i < x.length; i++) y[i] = y[i - 1]! + ((x[i]! + x[i - 1]!) / 2) * dt;
    x = sosfiltfilt(hp, y);
  }
  let lo = Infinity;
  let hi = -Infinity;
  let peak = a0;
  let peakAbs = -1;
  for (let i = a0 - a; i < b0 - a; i++) {
    const y = x[i]!;
    if (y < lo) lo = y;
    if (y > hi) hi = y;
    if (Math.abs(y) > peakAbs) {
      peakAbs = Math.abs(y);
      peak = i + a;
    }
  }
  return { value: ((hi - lo) / 2) * 1e6, unit: "µm", peakMs: s.startMs + peak * s.stepMs, method: "preview-sensitivity-v1" };
}

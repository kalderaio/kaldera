/**
 * The analysis workbench's computations on held samples: response removal over a trace range (kept for the
 * window analyses that follow), spectra of a signal and a noise window, particle motion of three components and
 * the frequency index of an event window. Everything heavy runs here, in the worker; the page gets plot-sized arrays.
 */
import { NoResponseError, OUTPUT_UNIT, removeResponse, type Output, type PreFilter } from "../dsp/deconvolve";
import { polarization, strideOf, toZne, type Orientation, type Polarization } from "../dsp/polarization";
import { responseKind, type ChannelResponse, type ResponseKind } from "../dsp/response";
import { amplitudeSpectrum, centroidFrequency, frequencyIndex, peakFrequency, welch, type FiBands } from "../dsp/spectrum";
import { notchFiltfilt } from "../dsp/notch";
import { resampleTo } from "../dsp/resample";
import type { WaveEngine } from "./WaveEngine";

/** Null means raw counts. */
export type Correction = { output: Output; preFilter: PreFilter | null; waterLevel: number | null } | null;

/** After the correction: a zero-phase notch (mains and its harmonics) and resampling to another rate. */
export type Processing = { notch?: { f: number; q: number; harmonics: number } | null; resampleHz?: number | null };

export type TraceRange = { key: string; sid: string; t0: number; t1: number; correction: Correction; process?: Processing };

export type WorkbenchTrace = {
  status: "ok" | "no-data" | "no-response";
  unit: string;
  response: ResponseKind;
  rate: number;
  /** The samples actually held, within the requested range. */
  start: number;
  end: number;
  min: Float32Array;
  max: Float32Array;
  /** The largest absolute value and when. */
  peak: number;
  peakMs: number;
  /** Removal time, ms (0 for counts or a cached trace). */
  elapsedMs: number;
};

export type SpectrumCurve = { f: Float32Array; amp: Float32Array; psdF: Float32Array; psd: Float32Array };

export type WorkbenchSpectrum = {
  status: "ok" | "no-data" | "no-response" | "too-short";
  unit: string;
  signal: SpectrumCurve | null;
  noise: SpectrumCurve | null;
  peak: { f: number; value: number } | null;
  centroid: number | null;
  fi: number | null;
  /** Signal to noise, RMS ratio in dB. */
  snrDb: number | null;
  /** The lowest frequency the window resolves. */
  fmin: number;
  nyquist: number;
};

export type WorkbenchParticle = {
  status: "ok" | "no-data" | "no-response" | "orientation";
  unit: string;
  z: Float32Array;
  n: Float32Array;
  e: Float32Array;
  polarization: Polarization | null;
  /** Orientations were taken from channel codes because the registry holds none. */
  assumedOrientation: boolean;
};

export type Corrected = { y: Float32Array | Float64Array; start: number; rate: number; unit: string; kind: ResponseKind; elapsedMs: number };

const MAX_CORRECTED = 12;
const SPECTRUM_POINTS = 360;
const HODOGRAM_POINTS = 1200;

export class WorkbenchState {
  responses = new Map<string, ChannelResponse | null>();
  corrected = new Map<string, Corrected>();
}

export async function fetchResponse(c: WaveEngine, sid: string, url: string, token: string | null): Promise<ChannelResponse | null> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await c.fetchImpl(url, { headers });
  if (res.status === 204) {
    c.wb.responses.set(sid, null);
    return null;
  }
  if (!res.ok) {
    const text = (await res.text().catch(() => "")).trim();
    throw Object.assign(new Error(text || res.statusText || `HTTP ${res.status}`), { status: res.status });
  }
  const body = (await res.json()) as ChannelResponse;
  c.wb.responses.set(sid, body);
  for (const k of [...c.wb.corrected.keys()]) if (k.includes(`|${sid}|`)) c.wb.corrected.delete(k);
  return body;
}

function correctionKey(r: TraceRange): string {
  const k = r.correction;
  const p = r.process;
  const proc = p ? `|${p.notch ? `${p.notch.f}:${p.notch.q}:${p.notch.harmonics}` : "-"}|${p.resampleHz ?? "-"}` : "";
  return `${r.key}|${r.sid}|${r.t0}|${r.t1}|${k ? `${k.output}:${k.preFilter?.join(",") ?? "-"}:${k.waterLevel ?? "-"}` : "counts"}${proc}`;
}

/** The raw samples of the longest held segment overlapping [t0, t1). */
export function rawSlice(c: WaveEngine, key: string, t0: number, t1: number): { x: Float32Array; start: number; rate: number } | null {
  const segs = (c.data.get(key) ?? []).filter((s) => s.raw && s.endMs > t0 && s.startMs < t1);
  if (segs.length === 0) return null;
  const overlap = (s: (typeof segs)[number]) => Math.min(s.endMs, t1) - Math.max(s.startMs, t0);
  const s = segs.reduce((a, b) => (overlap(b) > overlap(a) ? b : a));
  const a = Math.max(0, Math.ceil((t0 - s.startMs) / s.stepMs - 1e-6));
  const b = Math.min(s.length, Math.floor((t1 - s.startMs) / s.stepMs + 1e-6));
  if (b - a < 2) return null;
  return { x: s.values().min.subarray(a, b), start: s.startMs + a * s.stepMs, rate: 1000 / s.stepMs };
}

export function corrected(c: WaveEngine, r: TraceRange): Corrected | "no-data" | "no-response" {
  const ck = correctionKey(r);
  const hit = c.wb.corrected.get(ck);
  if (hit) return { ...hit, elapsedMs: 0 };
  const raw = rawSlice(c, r.key, r.t0, r.t1);
  if (!raw) return "no-data";
  const ch = c.wb.responses.get(r.sid) ?? null;
  const kind = responseKind(ch);
  let out: Corrected;
  if (!r.correction) {
    let mean = 0;
    for (let i = 0; i < raw.x.length; i++) mean += raw.x[i]!;
    mean /= raw.x.length;
    out = { y: Float32Array.from(raw.x, (v) => v - mean), start: raw.start, rate: raw.rate, unit: "counts", kind, elapsedMs: 0 };
  } else {
    if (!ch || kind === "none") return "no-response";
    const t = performance.now();
    let y: Float64Array;
    try {
      y = removeResponse(raw.x, raw.rate, ch, r.correction);
    } catch (e) {
      if (e instanceof NoResponseError) return "no-response";
      throw e;
    }
    out = { y, start: raw.start, rate: raw.rate, unit: OUTPUT_UNIT[r.correction.output], kind, elapsedMs: performance.now() - t };
  }
  out = processed(out, r.process);
  if (c.wb.corrected.size >= MAX_CORRECTED) c.wb.corrected.delete(c.wb.corrected.keys().next().value!);
  c.wb.corrected.set(ck, out);
  return out;
}

/** The notch (where it is below Nyquist) and the resampling (a rational change of rate) of a corrected trace. */
export function processed(d: Corrected, p: Processing | undefined): Corrected {
  if (!p) return d;
  let y: Float32Array | Float64Array = d.y;
  let rate = d.rate;
  if (p.notch && p.notch.f > 0 && p.notch.f < rate / 2) y = notchFiltfilt(y, p.notch.f, rate, p.notch.q, p.notch.harmonics);
  if (p.resampleHz && p.resampleHz > 0 && Math.abs(p.resampleHz - rate) > 1e-6) {
    try {
      y = resampleTo(y, rate, p.resampleHz);
      rate = p.resampleHz;
    } catch {
      // No small rational ratio: keep the original rate.
    }
  }
  return { ...d, y, rate };
}

export function workbenchTrace(c: WaveEngine, r: TraceRange, width: number): WorkbenchTrace {
  const unit = r.correction ? OUTPUT_UNIT[r.correction.output] : "counts";
  const kind = responseKind(c.wb.responses.get(r.sid) ?? null);
  const cols = Math.max(1, Math.min(4000, Math.round(width)));
  const empty = (status: WorkbenchTrace["status"]): WorkbenchTrace => ({ status, unit, response: kind, rate: 0, start: r.t0, end: r.t0, min: new Float32Array(0), max: new Float32Array(0), peak: 0, peakMs: r.t0, elapsedMs: 0 });
  const d = corrected(c, r);
  if (d === "no-data" || d === "no-response") return empty(d);
  const min = new Float32Array(cols).fill(NaN);
  const max = new Float32Array(cols).fill(NaN);
  const span = r.t1 - r.t0;
  let peak = 0;
  let peakAt = 0;
  for (let i = 0; i < d.y.length; i++) {
    const v = d.y[i]!;
    const t = d.start + (i * 1000) / d.rate;
    const col = Math.min(cols - 1, Math.max(0, Math.floor(((t - r.t0) / span) * cols)));
    if (!(v >= min[col]!)) min[col] = v;
    if (!(v <= max[col]!)) max[col] = v;
    if (Math.abs(v) > peak) {
      peak = Math.abs(v);
      peakAt = i;
    }
  }
  return { status: "ok", unit: d.unit, response: d.kind, rate: d.rate, start: d.start, end: d.start + (d.y.length * 1000) / d.rate, min, max, peak, peakMs: d.start + (peakAt * 1000) / d.rate, elapsedMs: d.elapsedMs };
}

function windowOf(d: Corrected, w: [number, number]): Float32Array | Float64Array {
  const a = Math.max(0, Math.round(((w[0] - d.start) * d.rate) / 1000));
  const b = Math.min(d.y.length, Math.round(((w[1] - d.start) * d.rate) / 1000));
  return b - a >= 2 ? d.y.subarray(a, b) : new Float32Array(0);
}

/** Log-spaced bins from fmin to fmax: the mean of each bin (the maximum for amplitudes, so peaks stay visible). */
function logBin(f: Float64Array, v: Float64Array, fmin: number, fmax: number, points: number, peak: boolean): { f: Float32Array; v: Float32Array } {
  const of: number[] = [];
  const ov: number[] = [];
  const r = Math.log(fmax / fmin);
  let k = 0;
  while (k < f.length && f[k]! < fmin) k++;
  for (let b = 0; b < points && k < f.length; b++) {
    const hi = fmin * Math.exp((r * (b + 1)) / points);
    let n = 0;
    let s = 0;
    let fs = 0;
    let m = 0;
    while (k < f.length && f[k]! <= hi) {
      s += v[k]!;
      fs += f[k]!;
      m = Math.max(m, v[k]!);
      n++;
      k++;
    }
    if (n > 0) {
      of.push(fs / n);
      ov.push(peak ? m : s / n);
    }
  }
  return { f: Float32Array.from(of), v: Float32Array.from(ov) };
}

function curve(x: ArrayLike<number>, rate: number, fmin: number): SpectrumCurve {
  const s = amplitudeSpectrum(x, rate);
  const p = welch(x, rate);
  const nyq = rate / 2;
  const a = logBin(s.f, s.amp, fmin, nyq, SPECTRUM_POINTS, true);
  const q = logBin(p.f, p.psd, Math.max(fmin, p.f[1] ?? fmin), nyq, SPECTRUM_POINTS, false);
  return { f: a.f, amp: a.v, psdF: q.f, psd: q.v };
}

function rms(x: ArrayLike<number>): number {
  let m = 0;
  for (let i = 0; i < x.length; i++) m += x[i]!;
  m /= x.length || 1;
  let s = 0;
  for (let i = 0; i < x.length; i++) s += (x[i]! - m) ** 2;
  return Math.sqrt(s / (x.length || 1));
}

export function workbenchSpectrum(c: WaveEngine, r: TraceRange, signal: [number, number], noise: [number, number] | null, fi: FiBands | null): WorkbenchSpectrum {
  const unit = r.correction ? OUTPUT_UNIT[r.correction.output] : "counts";
  const none = (status: WorkbenchSpectrum["status"], rate = 0): WorkbenchSpectrum => ({ status, unit, signal: null, noise: null, peak: null, centroid: null, fi: null, snrDb: null, fmin: 0, nyquist: rate / 2 });
  const d = corrected(c, r);
  if (d === "no-data" || d === "no-response") return none(d);
  const x = windowOf(d, signal);
  if (x.length < 32) return none("too-short", d.rate);
  const seconds = x.length / d.rate;
  const fmin = Math.max(d.rate / 2 / 4096, 1 / seconds);
  const nyq = d.rate / 2;
  const s = amplitudeSpectrum(x, d.rate);
  const top = r.correction?.preFilter ? Math.min(nyq, r.correction.preFilter[2]) : nyq;
  const bottom = r.correction?.preFilter ? Math.max(fmin, r.correction.preFilter[1]) : fmin;
  const nx = noise ? windowOf(d, noise) : null;
  const noiseCurve = nx && nx.length >= 32 ? curve(nx, d.rate, Math.max(fmin, d.rate / nx.length)) : null;
  const nr = nx && nx.length >= 32 ? rms(nx) : 0;
  return {
    status: "ok",
    unit: d.unit,
    signal: curve(x, d.rate, fmin),
    noise: noiseCurve,
    peak: peakFrequency(s.f, s.amp, bottom, top),
    centroid: centroidFrequency(s.f, s.amp, bottom, top),
    fi: fi ? frequencyIndex(s, fi) : null,
    snrDb: nr > 0 ? 20 * Math.log10(rms(x) / nr) : null,
    fmin,
    nyquist: nyq,
  };
}

/** The orientation of a channel: from the registry, else from its code (Z up, N north, E east, 1/2 as N/E). */
export function orientation(ch: ChannelResponse | null, sid: string): { o: Orientation; assumed: boolean } {
  if (ch) return { o: { azimuth: ch.azimuth_deg, dip: ch.dip_deg }, assumed: false };
  const comp = sid.slice(-1);
  if (comp === "Z") return { o: { azimuth: 0, dip: -90 }, assumed: true };
  if (comp === "E" || comp === "2") return { o: { azimuth: 90, dip: 0 }, assumed: true };
  return { o: { azimuth: 0, dip: 0 }, assumed: true };
}

export function workbenchParticle(c: WaveEngine, ranges: [TraceRange, TraceRange, TraceRange], w: [number, number]): WorkbenchParticle {
  const unit = ranges[0].correction ? OUTPUT_UNIT[ranges[0].correction.output] : "counts";
  const none = (status: WorkbenchParticle["status"]): WorkbenchParticle => ({ status, unit, z: new Float32Array(0), n: new Float32Array(0), e: new Float32Array(0), polarization: null, assumedOrientation: false });
  const ds = ranges.map((r) => corrected(c, r));
  if (ds.includes("no-response")) return none("no-response");
  const ok = ds.filter((d): d is Corrected => typeof d === "object");
  if (ok.length < 3) return none("no-data");
  const rate = ok[0]!.rate;
  if (ok.some((d) => Math.abs(d.rate - rate) > 1e-6)) return none("no-data");
  const start = Math.max(w[0], ...ok.map((d) => d.start));
  const n = Math.floor(((w[1] - start) * rate) / 1000);
  if (n < 3) return none("no-data");
  const xs = ok.map((d) => {
    const a = Math.round(((start - d.start) * rate) / 1000);
    return d.y.subarray(a, a + n);
  }) as unknown as [ArrayLike<number>, ArrayLike<number>, ArrayLike<number>];
  if (xs.some((x) => x.length < n)) return none("no-data");
  const os = ranges.map((r) => orientation(c.wb.responses.get(r.sid) ?? null, r.sid));
  const zne = toZne(xs, [os[0]!.o, os[1]!.o, os[2]!.o]);
  if (!zne) return none("orientation");
  const step = strideOf(n, HODOGRAM_POINTS);
  const pick = (x: Float64Array) => {
    const out = new Float32Array(Math.ceil(n / step));
    for (let i = 0, j = 0; i < n; i += step, j++) out[j] = x[i]!;
    return out;
  };
  return { status: "ok", unit, z: pick(zne[0]), n: pick(zne[1]), e: pick(zne[2]), polarization: polarization(...zne), assumedOrientation: os.some((o) => o.assumed) };
}

/** The frequency index of raw counts in [t0, t1) (a ratio, so the overall gain cancels). */
export function windowFi(c: WaveEngine, key: string, t0: number, t1: number, bands: FiBands): number | null {
  const raw = rawSlice(c, key, t0, t1);
  if (!raw || raw.x.length < 32) return null;
  return frequencyIndex(amplitudeSpectrum(raw.x, raw.rate), bands);
}

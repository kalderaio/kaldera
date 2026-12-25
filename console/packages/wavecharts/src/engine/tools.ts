/**
 * The picker's analysis tools on held samples: Wood-Anderson amplitudes and coda ends for magnitudes,
 * cross-correlation of pick windows, normalised snippets for overlays, horizontals rotated to radial and
 * transverse (kept as derived data the seismogram draws), and focal mechanisms from first motions.
 */
import { codaEnd, peakAmplitude, type AmplitudeMode, type CodaSettings } from "../dsp/amplitude";
import { focalMechanism, type FirstMotion, type FocalOptions, type FocalResult } from "../dsp/focal";
import { neToRt, horizontalsToNe } from "../dsp/rotate";
import { xcorrLag } from "../dsp/xcorr";
import { Segment } from "../pyramid";
import { corrected, orientation, rawSlice, type TraceRange } from "./workbench";
import type { WaveEngine } from "./WaveEngine";

export type AmplitudeResult = {
  status: "ok" | "no-data" | "no-response";
  unit: string;
  value: number;
  at: number;
  at2: number | null;
  periodS: number | null;
};

export function toolAmplitude(c: WaveEngine, r: TraceRange, window: [number, number], mode: AmplitudeMode): AmplitudeResult {
  const none = (status: AmplitudeResult["status"]): AmplitudeResult => ({ status, unit: "", value: 0, at: window[0], at2: null, periodS: null });
  const d = corrected(c, r);
  if (d === "no-data" || d === "no-response") return none(d);
  const p = peakAmplitude(d.y, d.start, d.rate, window[0], window[1], mode);
  return p ? { status: "ok", unit: d.unit, ...p } : none("no-data");
}

export type CodaRequest = { key: string; onset: number; eventStart: number; eventEnd: number; settings: CodaSettings };

export function toolCoda(c: WaveEngine, q: CodaRequest): { end: number; durationS: number } | null {
  const s = q.settings;
  const raw = rawSlice(c, q.key, Math.min(q.eventStart, q.onset) - (s.noise_s + 5) * 1000, q.onset + (s.max_s + s.smooth_s + 5) * 1000);
  if (!raw) return null;
  const r = codaEnd(raw.x, raw.start, raw.rate, q.onset, s, q.eventStart, q.eventEnd);
  return r ? { end: r.end, durationS: r.durationS } : null;
}

/** A window of a key's (filtered) samples: its values, first sample time and rate. */
function windowOf(c: WaveEngine, key: string, filter: string | undefined, t0: number, t1: number): { x: Float32Array; start: number; rate: number } | null {
  const segs = c.segments(key, filter).filter((s) => s.raw && s.endMs > t0 && s.startMs < t1);
  const s = segs.find((x) => x.startMs <= t0 && x.endMs >= t1) ?? null;
  if (!s) return null;
  const a = Math.max(0, Math.round((t0 - s.startMs) / s.stepMs));
  const b = Math.min(s.length, Math.round((t1 - s.startMs) / s.stepMs));
  if (b - a < 4) return null;
  return { x: s.values().min.subarray(a, b), start: s.startMs + a * s.stepMs, rate: 1000 / s.stepMs };
}

export type XcorrPair = {
  /** The reference: its pick window. */
  ref: { key: string; t0: number; t1: number };
  /** The window searched: the same length, centred on the pick to refine. */
  key: string;
  t0: number;
  maxLagMs: number;
};

/** Per pair, the shift (ms) that best aligns the window with the reference, and the correlation; null without data. */
export function toolXcorr(c: WaveEngine, pairs: XcorrPair[], filter?: string): ({ shiftMs: number; cc: number } | null)[] {
  return pairs.map((p) => {
    const a = windowOf(c, p.ref.key, filter, p.ref.t0, p.ref.t1);
    if (!a) return null;
    const lag = Math.max(1, Math.round((p.maxLagMs * a.rate) / 1000));
    const n = a.x.length;
    const b = windowOf(c, p.key, filter, p.t0 - (lag * 1000) / a.rate, p.t0 + ((n + lag) * 1000) / a.rate);
    if (!b || Math.abs(b.rate - a.rate) > 1e-6 || b.x.length < n + 2 * lag) return null;
    const r = xcorrLag(a.x, b.x, lag);
    return r ? { shiftMs: (r.lag * 1000) / a.rate, cc: r.cc } : null;
  });
}

/** Windows of (filtered) samples, each scaled to unit peak and thinned to at most `points`; null without data. */
export function toolSnippets(c: WaveEngine, items: { key: string; t0: number; t1: number }[], filter: string | undefined, points: number): ({ y: Float32Array; start: number; stepMs: number } | null)[] {
  return items.map((it) => {
    const w = windowOf(c, it.key, filter, it.t0, it.t1);
    if (!w) return null;
    let mean = 0;
    for (let i = 0; i < w.x.length; i++) mean += w.x[i]!;
    mean /= w.x.length;
    let peak = 0;
    for (let i = 0; i < w.x.length; i++) peak = Math.max(peak, Math.abs(w.x[i]! - mean));
    const stride = Math.max(1, Math.ceil(w.x.length / points));
    const y = new Float32Array(Math.ceil(w.x.length / stride));
    for (let i = 0, j = 0; i < w.x.length; i += stride, j++) y[j] = peak > 0 ? (w.x[i]! - mean) / peak : 0;
    return { y, start: w.start, stepMs: (1000 / w.rate) * stride };
  });
}

export type RotateRequest = {
  /** The two horizontals: data keys and stream ids (for their azimuths). */
  h1: { key: string; sid: string };
  h2: { key: string; sid: string };
  backAzimuth: number;
  out: { r: string; t: string };
};

/**
 * Rotates every span the two horizontals both hold into radial and transverse, stored under the out keys. The
 * azimuths come from the registry (fetchResponse), else from the channel codes.
 */
export function toolRotate(c: WaveEngine, q: RotateRequest): { status: "ok" | "no-data" | "orientation"; assumedOrientation: boolean } {
  const o1 = orientation(c.wb.responses.get(q.h1.sid) ?? null, q.h1.sid);
  const o2 = orientation(c.wb.responses.get(q.h2.sid) ?? null, q.h2.sid);
  const assumed = o1.assumed || o2.assumed;
  const s1 = (c.data.get(q.h1.key) ?? []).filter((s) => s.raw);
  const s2 = (c.data.get(q.h2.key) ?? []).filter((s) => s.raw);
  const rs: Segment[] = [];
  const ts: Segment[] = [];
  for (const a of s1) {
    for (const b of s2) {
      if (Math.abs(a.stepMs - b.stepMs) > 1e-9) continue;
      const t0 = Math.max(a.startMs, b.startMs);
      const t1 = Math.min(a.endMs, b.endMs);
      const ia = Math.round((t0 - a.startMs) / a.stepMs);
      const ib = Math.round((t0 - b.startMs) / b.stepMs);
      const n = Math.min(a.length - ia, b.length - ib, Math.floor((t1 - t0) / a.stepMs));
      if (n < 2) continue;
      const ne = horizontalsToNe(a.values().min.subarray(ia, ia + n), b.values().min.subarray(ib, ib + n), o1.o.azimuth, o2.o.azimuth);
      if (!ne) return { status: "orientation", assumedOrientation: assumed };
      const [r, t] = neToRt(ne[0], ne[1], q.backAzimuth);
      const start = a.startMs + ia * a.stepMs;
      rs.push(new Segment({ startMs: start, stepMs: a.stepMs, min: Float32Array.from(r) }));
      ts.push(new Segment({ startMs: start, stepMs: a.stepMs, min: Float32Array.from(t) }));
    }
  }
  if (rs.length === 0) return { status: "no-data", assumedOrientation: assumed };
  for (const [key, segs] of [[q.out.r, rs], [q.out.t, ts]] as const) {
    c.data.set(key, segs.sort((x, y) => x.startMs - y.startMs));
    c.invalidateFiltered(key);
  }
  return { status: "ok", assumedOrientation: assumed };
}

export function toolFocal(motions: FirstMotion[], o: FocalOptions): FocalResult | null {
  return focalMechanism(motions, o);
}

/**
 * The workbench's signal tools on held raw counts: the detector's STA/LTA over a range (with the lead its LTA needs)
 * as plot columns and trigger times, and stacks of several channels' windows aligned on picks or correlation lags.
 */
import { butterSos, sosfiltfilt } from "../filter";
import { stackTraces, type StackOptions } from "../dsp/stack";
import { staLta, type StaLtaTuning } from "../dsp/stalta";
import { rawSlice } from "./workbench";
import type { WaveEngine } from "./WaveEngine";

export type StaLtaRequest = {
  key: string;
  /** The range shown; samples from `lead` on feed the LTA first. */
  t0: number;
  t1: number;
  lead: number;
  tuning: StaLtaTuning;
  width: number;
  maxOnS?: number;
};

export type WorkbenchStaLta = {
  status: "ok" | "no-data";
  /** Per column, the largest ratio (NaN where nothing is known yet). */
  max: Float32Array;
  /** Triggers overlapping the range, ms; off is null while still on. */
  triggers: { on: number; off: number | null }[];
  peak: number;
  /** Before this instant the LTA was still filling (no ratio). */
  readyAt: number;
  rate: number;
};

export function workbenchStaLta(c: WaveEngine, q: StaLtaRequest): WorkbenchStaLta {
  const cols = Math.max(1, Math.min(4000, Math.round(q.width)));
  const raw = rawSlice(c, q.key, q.lead, q.t1);
  if (!raw) return { status: "no-data", max: new Float32Array(0), triggers: [], peak: 0, readyAt: q.t1, rate: 0 };
  const r = staLta(raw.x, raw.rate, q.tuning, q.maxOnS);
  const at = (i: number) => raw.start + (i * 1000) / raw.rate;
  const max = new Float32Array(cols).fill(NaN);
  const span = q.t1 - q.t0 || 1;
  const nlta = Math.trunc(q.tuning.ltaS * raw.rate);
  let peak = 0;
  for (let i = nlta; i < r.ratio.length; i++) {
    const t = at(i);
    if (t < q.t0 || t >= q.t1) continue;
    const col = Math.min(cols - 1, Math.floor(((t - q.t0) / span) * cols));
    const v = r.ratio[i]!;
    if (!(v <= max[col]!)) max[col] = v;
    peak = Math.max(peak, v);
  }
  const triggers = r.triggers.map((g) => ({ on: at(g.on), off: g.off === null ? null : at(g.off) })).filter((g) => (g.off ?? Infinity) >= q.t0 && g.on < q.t1);
  return { status: "ok", max, triggers, peak, readyAt: at(nlta), rate: raw.rate };
}

export type StackItem = { key: string; anchor: number };

export type StackRequest = { items: StackItem[]; options: StackOptions; band?: [number, number] | null };

export type WorkbenchStack = {
  status: "ok" | "no-data";
  rate: number;
  t0: number;
  stack: Float32Array;
  linear: Float32Array;
  coherence: Float32Array;
  windows: (Float32Array | null)[];
  shiftsMs: number[];
  cc: (number | null)[];
  used: number;
};

export function workbenchStack(c: WaveEngine, q: StackRequest): WorkbenchStack {
  const o = q.options;
  const margin = (o.maxLagMs ?? 0) + 2000;
  const inputs = q.items.map((it) => {
    const raw = rawSlice(c, it.key, it.anchor - o.pre - margin, it.anchor + o.post + margin);
    if (!raw) return null;
    let y: Float64Array = Float64Array.from(raw.x);
    if (q.band && q.band[0] < q.band[1] && q.band[1] < raw.rate / 2) y = sosfiltfilt(butterSos({ type: "bp", lo: q.band[0], hi: q.band[1] }, raw.rate), y);
    return { y, start: raw.start, rate: raw.rate };
  });
  const present = inputs.map((x, i) => (x ? i : -1)).filter((i) => i >= 0);
  const empty: WorkbenchStack = { status: "no-data", rate: 0, t0: -o.pre, stack: new Float32Array(0), linear: new Float32Array(0), coherence: new Float32Array(0), windows: q.items.map(() => null), shiftsMs: q.items.map(() => 0), cc: q.items.map(() => null), used: 0 };
  if (present.length === 0) return empty;
  const r = stackTraces(
    present.map((i) => inputs[i]!),
    present.map((i) => q.items[i]!.anchor),
    o,
  );
  if (r.used === 0) return empty;
  const windows: (Float32Array | null)[] = q.items.map(() => null);
  const shiftsMs = q.items.map(() => 0);
  const cc: (number | null)[] = q.items.map(() => null);
  present.forEach((i, k) => {
    const w = r.windows[k];
    windows[i] = w ? Float32Array.from(w) : null;
    shiftsMs[i] = r.shiftsMs[k]!;
    cc[i] = r.cc[k]!;
  });
  return { status: "ok", rate: r.rate, t0: r.t0, stack: Float32Array.from(r.stack), linear: Float32Array.from(r.linear), coherence: Float32Array.from(r.coherence), windows, shiftsMs, cc, used: r.used };
}

/**
 * The detector's characteristic function, as the detector service computes it per channel: offset removal, a causal
 * order-4 Butterworth band-pass (high corner at most 0.45 of the rate), then recursive STA/LTA on the squared samples
 * from the second sample on. The ratio is 0 while the LTA fills; while triggered the LTA is frozen, so an emergent
 * signal is measured against the noise before it. A trigger starts above trigger_on and ends below trigger_off, or
 * after maxOnS.
 */
import { butterSos, sosfiltInPlace } from "../filter";

export type StaLtaTuning = { band: [number, number]; staS: number; ltaS: number; triggerOn: number; triggerOff: number };

export const STALTA_DEFAULTS: StaLtaTuning = { band: [1, 15], staS: 1, ltaS: 30, triggerOn: 3.5, triggerOff: 1.5 };
export const MAX_ON_S = 300;

/** Sample indices of a trigger; off is null while still on at the end. */
export type Trigger = { on: number; off: number | null };

export type StaLtaResult = { ratio: Float64Array; triggers: Trigger[] };

/** From a volcano's detector settings (band_hz, sta_s, lta_s, trigger_on, trigger_off); missing values take the defaults. */
export function staLtaTuning(d: { band_hz?: readonly number[] | null; sta_s?: number | null; lta_s?: number | null; trigger_on?: number | null; trigger_off?: number | null } | null | undefined): StaLtaTuning {
  const b = d?.band_hz;
  return {
    band: b && b.length === 2 ? [b[0]!, b[1]!] : STALTA_DEFAULTS.band,
    staS: d?.sta_s || STALTA_DEFAULTS.staS,
    ltaS: d?.lta_s || STALTA_DEFAULTS.ltaS,
    triggerOn: d?.trigger_on || STALTA_DEFAULTS.triggerOn,
    triggerOff: d?.trigger_off || STALTA_DEFAULTS.triggerOff,
  };
}

export function staLta(x: ArrayLike<number>, rate: number, tuning: StaLtaTuning = STALTA_DEFAULTS, maxOnS = MAX_ON_S): StaLtaResult {
  const n = x.length;
  const ratio = new Float64Array(n);
  const triggers: Trigger[] = [];
  if (n === 0) return { ratio, triggers };
  let mean = 0;
  for (let i = 0; i < n; i++) mean += x[i]!;
  mean /= n;
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) y[i] = x[i]! - mean;
  const sos = butterSos({ type: "bp", lo: tuning.band[0], hi: Math.min(tuning.band[1], 0.45 * rate) }, rate, 4);
  sosfiltInPlace(sos, y, new Float64Array(sos.length / 3));
  const cs = 1 / (tuning.staS * rate);
  const cl = 1 / (tuning.ltaS * rate);
  const nlta = Math.trunc(tuning.ltaS * rate);
  const maxOn = Math.trunc(maxOnS * rate);
  let sta = 0;
  let lta = 1e-99;
  let onFor = -1;
  for (let i = 1; i < n; i++) {
    const v = y[i]! * y[i]!;
    sta = cs * v + (1 - cs) * sta;
    if (onFor < 0) lta = cl * v + (1 - cl) * lta;
    if (i + 1 <= nlta) continue;
    const r = sta / lta;
    ratio[i] = r;
    if (onFor < 0) {
      if (r > tuning.triggerOn) {
        onFor = 0;
        triggers.push({ on: i, off: null });
      }
    } else {
      onFor++;
      if (r < tuning.triggerOff || onFor > maxOn) {
        onFor = -1;
        triggers[triggers.length - 1]!.off = i;
      }
    }
  }
  return { ratio, triggers };
}

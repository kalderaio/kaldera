/**
 * Schematic waveforms for the event reference, drawn from a type's signature: an envelope (impulsive, emergent,
 * spindle-shaped, several bursts, continuous) times an oscillation whose density follows the frequency band, plus a
 * little noise. Seeded, so the same type always looks the same. A drawing of a type's character, not data.
 */
import type { Signature } from "../content/types";

/** A small deterministic generator (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seedOf(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** A pulse starting at t0: a quick rise then an exponential decay over `decay` seconds. */
function pulse(t: number, t0: number, rise: number, decay: number): number {
  if (t < t0) return 0;
  const dt = t - t0;
  return dt < rise ? dt / rise : Math.exp(-(dt - rise) / decay);
}

/** The envelope (0..~1) at time t of a signature's event. */
export function envelope(sig: Signature, t: number): number {
  const T = sig.seconds;
  const t0 = T * 0.12;
  if (sig.continuous) return 0.55 + 0.25 * Math.sin((2 * Math.PI * t) / (T * 0.6)) + 0.1 * Math.sin((2 * Math.PI * t) / (T * 0.17));
  if (sig.spindle) {
    const x = (t - t0) / (T * 0.8);
    return x <= 0 || x >= 1 ? 0 : Math.pow(Math.sin(Math.PI * Math.pow(x, 0.7)), 1.6);
  }
  const rise = sig.onset === "impulsive" ? T * 0.006 : T * 0.12;
  const decay = T * (sig.onset === "impulsive" ? 0.16 : 0.22);
  let e = pulse(t, t0, rise, decay);
  if (sig.s !== undefined) e += 1.5 * pulse(t, t0 + sig.s, T * 0.008, T * 0.2);
  if (sig.bursts) for (let i = 1; i < sig.bursts; i++) e += (0.9 - i * 0.12) * pulse(t, t0 + (i * T * 0.6) / sig.bursts, T * 0.03, T * 0.08);
  if (sig.airwave !== undefined) e += 0.45 * pulse(t, t0 + sig.airwave, T * 0.01, T * 0.05);
  return e;
}

/**
 * n samples of the schematic, scaled to -1..1. The oscillation's density grows with the band's centre (a VT is
 * visibly "busier" than an LF), not to scale: real frequencies would be a solid band at this width.
 */
export function schematic(code: string, sig: Signature, n = 360): number[] {
  const r = rng(seedOf(code));
  const centre = (sig.band[0] + sig.band[1]) / 2;
  const cycles = 10 + centre * 7; // across the whole window
  const phases = [r(), r(), r()].map((p) => p * 2 * Math.PI);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = (i / (n - 1)) * sig.seconds;
    const x = i / (n - 1);
    const carrier =
      Math.sin(2 * Math.PI * cycles * x + phases[0]!) * 0.6 +
      Math.sin(2 * Math.PI * cycles * 1.37 * x + phases[1]!) * 0.3 +
      Math.sin(2 * Math.PI * cycles * 0.71 * x + phases[2]!) * 0.25;
    out.push(envelope(sig, t) * carrier + (r() - 0.5) * 0.06);
  }
  const peak = Math.max(1e-9, ...out.map(Math.abs));
  return out.map((v) => v / peak);
}

/** An SVG path through the samples, in a box of width w and height h (centred vertically). */
export function pathOf(samples: readonly number[], w: number, h: number): string {
  const mid = h / 2;
  const amp = h * 0.46;
  return samples.map((v, i) => `${i === 0 ? "M" : "L"}${((i / (samples.length - 1)) * w).toFixed(1)} ${(mid - v * amp).toFixed(1)}`).join("");
}

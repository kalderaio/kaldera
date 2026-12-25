import { describe, expect, it } from "vitest";
import ref from "../../../../contracts/testdata/dsp/butterworth.json";
import { butterSos, CausalFilter, defaultPadlen, parseFilter, sosfiltfilt, sosfiltInPlace, sosGain, type FilterSpec } from "./filter";

// The SciPy reference shared with the platform's filters: butter(..., output="sos"), sosfreqz, sosfilt, sosfiltfilt.
type Case = { name: string; btype: string; wn: number[]; fs: number; order: number; freqs: number[]; gain: number[]; sosfilt: number[]; sosfiltfilt: number[]; padlen: number };
const { x, cases } = ref as { x: number[]; cases: Case[] };

function spec(c: Case): FilterSpec {
  if (c.btype === "bandpass") return { type: "bp", lo: c.wn[0]!, hi: c.wn[1]! };
  return c.btype === "highpass" ? { type: "hp", f: c.wn[0]! } : { type: "lp", f: c.wn[0]! };
}

function maxRelErr(a: ArrayLike<number>, b: number[]): number {
  const scale = Math.max(...b.map(Math.abs));
  let e = 0;
  for (let i = 0; i < b.length; i++) e = Math.max(e, Math.abs(a[i]! - b[i]!) / scale);
  return e;
}

describe("Butterworth against SciPy", () => {
  for (const c of cases) {
    it(`${c.name}: response, causal and zero-phase output`, () => {
      const sos = butterSos(spec(c), c.fs, c.order);
      c.freqs.forEach((f, i) => expect(sosGain(sos, f, c.fs)).toBeCloseTo(c.gain[i]!, 9));
      expect(defaultPadlen(sos)).toBe(c.padlen);
      const y = Float64Array.from(x);
      sosfiltInPlace(sos, y, new Float64Array(sos.length / 3));
      expect(maxRelErr(y, c.sosfilt)).toBeLessThan(1e-9);
      expect(maxRelErr(sosfiltfilt(sos, x), c.sosfiltfilt)).toBeLessThan(1e-9);
    });
  }

  it("a causal filter fed in chunks equals one pass", () => {
    const c = cases[0]!;
    const sos = butterSos(spec(c), c.fs, c.order);
    const whole = new CausalFilter(sos);
    const a = Float64Array.from(x);
    whole.process(a);
    const chunked = new CausalFilter(sos);
    const b = Float64Array.from(x);
    for (let i = 0; i < b.length; i += 37) chunked.process(b.subarray(i, i + 37));
    for (let i = 0; i < a.length; i++) expect(b[i]).toBeCloseTo(a[i]!, 9);
  });

  it("parses and refuses filter specs", () => {
    expect(parseFilter("bp:0.5:15")).toEqual({ type: "bp", lo: 0.5, hi: 15 });
    expect(parseFilter("hp:1")).toEqual({ type: "hp", f: 1 });
    expect(parseFilter("bp:15:0.5")).toBeNull();
    expect(parseFilter("xx:1")).toBeNull();
    expect(parseFilter("lp:-1")).toBeNull();
    expect(() => butterSos({ type: "lp", f: 60 }, 100)).toThrow(RangeError);
  });
});

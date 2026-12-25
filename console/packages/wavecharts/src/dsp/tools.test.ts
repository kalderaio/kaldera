import { describe, expect, it } from "vitest";
import { codaEnd, peakAmplitude, CODA_DEFAULTS } from "./amplitude";
import { auxiliaryPlane, focalMechanism, fromNormalSlip, nodalCurve, normalSlip, projectLower, radiationP, unprojectLower, type FirstMotion, type Mechanism } from "./focal";
import { azimuthTo, horizontalsToNe, neToRt } from "./rotate";
import { takeoffAngle } from "./takeoff";
import { weightedMedian, xcorrLag } from "./xcorr";

/** A Ricker-like wavelet with noise-free random phase content, sampled at `rate`, centred at `t0` seconds. */
function wavelet(n: number, rate: number, t0: number, f = 5): Float64Array {
  const x = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / rate - t0;
    const a = (Math.PI * f * t) ** 2;
    x[i] = (1 - 2 * a) * Math.exp(-a) + 0.3 * Math.sin(2 * Math.PI * 11 * t) * Math.exp(-((t / 0.4) ** 2));
  }
  return x;
}

describe("cross-correlation", () => {
  const rate = 100;
  it("finds a sub-sample shift on a synthetic shifted signal", () => {
    for (const shift of [0, 0.37, -1.62, 4.25, -7.5]) {
      const maxLag = 20;
      const a = wavelet(200, rate, 1);
      // b holds the same signal, its zero-lag start at b[maxLag], delayed by `shift` samples.
      const b = wavelet(200 + 2 * maxLag, rate, 1 + (maxLag + shift) / rate);
      const r = xcorrLag(a, b, maxLag)!;
      expect(r.lag).toBeCloseTo(shift, 1);
      expect(r.cc).toBeGreaterThan(0.99);
    }
  });

  it("scores dissimilar windows low and refuses flat ones", () => {
    const a = wavelet(200, rate, 1);
    const b = new Float64Array(240).map((_, i) => Math.sin(i * 1.7) * Math.cos(i * 0.31));
    expect(xcorrLag(a, b, 20)!.cc).toBeLessThan(0.5);
    expect(xcorrLag(new Float64Array(200), b, 20)).toBeNull();
  });

  it("takes the weighted median", () => {
    expect(weightedMedian([1, 2, 10], [1, 1, 1])).toBe(2);
    expect(weightedMedian([1, 2, 10], [0.1, 0.1, 5])).toBe(10);
    expect(weightedMedian([], [])).toBeNull();
  });
});

describe("rotation", () => {
  it("turns a P wave from a back-azimuth into radial motion only", () => {
    for (const baz of [0, 37, 145, 260]) {
      const s = wavelet(100, 100, 0.5);
      const away = ((baz + 180) * Math.PI) / 180;
      const n = s.map((v) => v * Math.cos(away));
      const e = s.map((v) => v * Math.sin(away));
      const [r, t] = neToRt(n, e, baz);
      for (let i = 0; i < s.length; i++) {
        expect(r[i]).toBeCloseTo(s[i]!, 9);
        expect(t[i]).toBeCloseTo(0, 9);
      }
    }
  });

  it("recovers north and east from rotated horizontals", () => {
    const n = wavelet(50, 100, 0.2);
    const e = wavelet(50, 100, 0.3, 7);
    const a1 = 20;
    const a2 = 110;
    const r = Math.PI / 180;
    const h1 = n.map((v, i) => v * Math.cos(a1 * r) + e[i]! * Math.sin(a1 * r));
    const h2 = n.map((v, i) => v * Math.cos(a2 * r) + e[i]! * Math.sin(a2 * r));
    const [nn, ee] = horizontalsToNe(h1, h2, a1, a2)!;
    for (let i = 0; i < n.length; i++) {
      expect(nn[i]).toBeCloseTo(n[i]!, 9);
      expect(ee[i]).toBeCloseTo(e[i]!, 9);
    }
    expect(horizontalsToNe(h1, h2, 10, 12)).toBeNull();
  });

  it("measures azimuths", () => {
    expect(azimuthTo(0, 0, 1, 0)).toBeCloseTo(0, 6);
    expect(azimuthTo(0, 0, 0, 1)).toBeCloseTo(90, 6);
    expect(azimuthTo(-7.5, 100.4, -7.6, 100.4)).toBeCloseTo(180, 4);
  });
});

describe("takeoff angles", () => {
  it("is straight geometry in a half-space", () => {
    const r = takeoffAngle([{ top_km: -3, vp_km_s: 3 }], 4, 0, 4)!;
    expect(r.kind).toBe("direct");
    expect(r.takeoff).toBeCloseTo(135, 3);
    expect(r.timeS).toBeCloseTo(Math.hypot(4, 4) / 3, 3);
    expect(takeoffAngle([{ top_km: -3, vp_km_s: 3 }], 4, 0, 0)!.takeoff).toBeCloseTo(180, 6);
  });

  it("bends upwards through slower layers above", () => {
    const layers = [{ top_km: -3, vp_km_s: 2 }, { top_km: 1, vp_km_s: 4 }];
    const r = takeoffAngle(layers, 5, -1, 3)!;
    // Snell: sin(i_src)/4 = sin(i_top)/2, so the ray leaves the source steeper than a straight line would.
    const straight = 180 - (Math.atan2(3, 6) * 180) / Math.PI;
    expect(r.takeoff).toBeGreaterThan(90);
    expect(r.takeoff).not.toBeCloseTo(straight, 0);
  });

  it("prefers a head wave along a fast layer at long range", () => {
    const layers = [{ top_km: -2, vp_km_s: 3 }, { top_km: 3, vp_km_s: 6 }];
    const near = takeoffAngle(layers, 1, 0, 2)!;
    const far = takeoffAngle(layers, 1, 0, 40)!;
    expect(near.kind).toBe("direct");
    expect(far.kind).toBe("head");
    expect(far.takeoff).toBeCloseTo(30, 3);
  });
});

describe("focal mechanisms", () => {
  const known: Mechanism = { strike: 40, dip: 60, rake: 80 };

  it("converts planes both ways and finds the auxiliary plane", () => {
    const { n, u } = normalSlip(known);
    const back = fromNormalSlip(n, u);
    expect(back.strike).toBeCloseTo(known.strike, 6);
    expect(back.dip).toBeCloseTo(known.dip, 6);
    expect(back.rake).toBeCloseTo(known.rake, 6);
    const aux = auxiliaryPlane(known);
    // Both planes radiate the same pattern.
    for (const [az, to] of [[10, 30], [100, 60], [200, 120], [300, 80]] as const) {
      expect(radiationP(aux, az, to)).toBeCloseTo(radiationP(known, az, to), 6);
    }
  });

  it("recovers a known mechanism from its synthetic polarities", () => {
    const motions: FirstMotion[] = [];
    for (let az = 0; az < 360; az += 24) {
      for (const to of [35, 70, 110, 150]) {
        const a = radiationP(known, az + 7, to);
        if (Math.abs(a) < 0.05) continue;
        motions.push({ id: `${az}/${to}`, azimuth: az + 7, takeoff: to, polarity: a > 0 ? 1 : -1 });
      }
    }
    const r = focalMechanism(motions, { step: 5 })!;
    expect(r.misfit).toBe(0);
    // The best mechanism agrees with the known one: the same radiation everywhere it is not near a nodal plane.
    let agree = 0;
    let total = 0;
    for (let az = 0; az < 360; az += 10) {
      for (let to = 5; to < 180; to += 10) {
        const k = radiationP(known, az, to);
        if (Math.abs(k) < 0.2) continue;
        total++;
        if (Math.sign(radiationP(r.best, az, to)) === Math.sign(k)) agree++;
      }
    }
    expect(agree / total).toBeGreaterThan(0.97);
    expect(r.acceptedCount).toBeGreaterThan(0);
    expect(r.accepted.length).toBeLessThanOrEqual(300);
    expect(["A", "B", "C", "D"]).toContain(r.quality);
  });

  it("reports wrong polarities and needs three", () => {
    const motions: FirstMotion[] = [0, 90, 180, 270, 45, 135].map((az) => {
      const a = radiationP(known, az, 50);
      return { id: String(az), azimuth: az, takeoff: 50, polarity: a > 0 ? 1 : -1 };
    });
    motions[0] = { ...motions[0]!, polarity: motions[0]!.polarity === 1 ? -1 : 1 };
    const r = focalMechanism(motions, { step: 10 })!;
    expect(r.misfit).toBeLessThanOrEqual(1 / 6 + 1e-9);
    expect(focalMechanism(motions.slice(0, 2))).toBeNull();
  });

  it("projects the lower hemisphere and back", () => {
    const p = projectLower(90, 90);
    expect(p.x).toBeCloseTo(1, 9);
    expect(p.y).toBeCloseTo(0, 9);
    const up = projectLower(0, 150);
    const down = projectLower(180, 30);
    expect(up.x).toBeCloseTo(down.x, 9);
    expect(up.y).toBeCloseTo(down.y, 9);
    const q = unprojectLower(0.3, -0.4)!;
    const again = projectLower(q.azimuth, q.takeoff);
    expect(again.x).toBeCloseTo(0.3, 9);
    expect(again.y).toBeCloseTo(-0.4, 9);
    for (const pt of nodalCurve(known)) expect(Math.hypot(pt.x, pt.y)).toBeLessThanOrEqual(1 + 1e-9);
  });
});

describe("amplitudes", () => {
  it("measures zero-to-peak and the largest peak-to-peak swing", () => {
    const rate = 100;
    const y = new Float64Array(300).map((_, i) => (i > 100 && i < 200 ? Math.sin((2 * Math.PI * 2 * i) / rate) * (i < 150 ? 1 : 3) : 0));
    const zp = peakAmplitude(y, 0, rate, 0, 3000, "zero-to-peak")!;
    expect(zp.value).toBeCloseTo(3, 1);
    const pp = peakAmplitude(y, 0, rate, 0, 3000, "peak-to-peak")!;
    expect(pp.value).toBeCloseTo(6, 1);
    expect(pp.periodS).toBeCloseTo(0.5, 1);
    expect(peakAmplitude(y, 0, rate, 5000, 6000, "zero-to-peak")).toBeNull();
  });

  it("ends the coda where the envelope returns to the noise", () => {
    const rate = 100;
    const n = 100 * 120;
    let seed = 7;
    const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2;
    const onset = 30;
    const x = new Float64Array(n).map((_, i) => {
      const t = i / rate;
      const sig = t >= onset ? 50 * Math.exp(-(t - onset) / 6) * Math.sin(2 * Math.PI * 6 * t) : 0;
      return noise() + sig;
    });
    const r = codaEnd(x, 0, rate, onset * 1000, CODA_DEFAULTS, onset * 1000, (onset + 10) * 1000)!;
    // 50·e^(−τ/6)/√2 falls to k (2) times the noise RMS (about 0.58 band-passed) near τ = 6·ln(50/(√2·1.16)) ≈ 21 s.
    expect(r.durationS).toBeGreaterThan(14);
    expect(r.durationS).toBeLessThan(28);
    expect(codaEnd(x.subarray(0, 500), 0, rate, 1000, CODA_DEFAULTS)).toBeNull();
  });
});

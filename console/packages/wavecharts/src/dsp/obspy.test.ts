import { describe, expect, it } from "vitest";
import ref from "../testdata/tools-obspy.json";
import { auxiliaryPlane } from "./focal";
import { polarization } from "./polarization";
import { azimuthTo, distanceKm, horizontalsToNe, neToRt } from "./rotate";
import { welch } from "./spectrum";
import { takeoffAngle } from "./takeoff";

/** The analyst's tools against ObsPy (testdata/tools_ref.py, run offline). */

const worst = (a: ArrayLike<number>, b: number[]) => b.reduce((m, v, i) => Math.max(m, Math.abs(a[i]! - v)), 0);
const turn = (a: number, b: number) => Math.abs(((((a - b + 180) % 360) + 360) % 360) - 180);

describe("against ObsPy", () => {
  it("first P times and takeoff angles are TauP's", () => {
    const layers = ref.layers.map(([top, vp]) => ({ top_km: top!, vp_km_s: vp! }));
    expect(ref.arrivals.length).toBeGreaterThan(15);
    for (const a of ref.arrivals) {
      const r = takeoffAngle(layers, a.depth, 0, a.dist)!;
      const name = `${a.phase} from ${a.depth} km at ${a.dist} km`;
      // TauP's Earth is round: at most 0.5 % of the time and 0.3° over these distances.
      expect(Math.abs(r.timeS / a.time - 1), name).toBeLessThan(0.005);
      expect(Math.abs(r.takeoff - a.takeoff), name).toBeLessThan(0.3);
    }
  });

  it("rotates horizontals to N and E, and to radial and transverse", () => {
    for (const c of ref.rotation) {
      const [r, t] = neToRt(ref.n, ref.e, c.ba);
      expect(worst(r, c.r)).toBeLessThan(1e-9);
      expect(worst(t, c.t)).toBeLessThan(1e-9);
    }
    const h = ref.horizontals;
    const [n, e] = horizontalsToNe(h.h1, h.h2, h.az1, h.az2)!;
    expect(worst(n, h.n)).toBeLessThan(1e-9);
    expect(worst(e, h.e)).toBeLessThan(1e-9);
  });

  it("distances and azimuths on a sphere stay within 0.6 % and 0.3° of WGS84", () => {
    for (const g of ref.geodetics) {
      expect(Math.abs(distanceKm(-7.541, 100.446, g.lat, g.lon) / g.km - 1)).toBeLessThan(0.006);
      expect(turn(azimuthTo(-7.541, 100.446, g.lat, g.lon), g.az)).toBeLessThan(0.3);
    }
  });

  it("finds the same auxiliary planes", () => {
    for (const { plane, aux } of ref.planes) {
      const a = auxiliaryPlane({ strike: plane[0]!, dip: plane[1]!, rake: plane[2]! });
      expect(turn(a.strike, aux[0]!)).toBeLessThan(0.05);
      expect(Math.abs(a.dip - aux[1]!)).toBeLessThan(0.05);
      expect(turn(a.rake, aux[2]!)).toBeLessThan(0.05);
    }
  });

  it("measures particle motion as flinn does", () => {
    const o = ref.polarization;
    const p = polarization(o.z, o.n, o.e)!;
    expect(turn(p.backAzimuth, o.azimuth + 180)).toBeLessThan(0.2); // flinn's azimuth points away from the source
    expect(Math.abs(p.incidence - o.incidence)).toBeLessThan(0.2);
    expect(p.planarity).toBeCloseTo(o.planarity, 2);
    // ObsPy uses 1 - sqrt(λ2/λ1); this console Jurkevics' 1 - (λ2 + λ3) / 2λ1. The eigenvalues agree.
    expect(1 - Math.sqrt(p.values[1] / p.values[0])).toBeCloseTo(o.rectilinearity, 2);
  });

  it("estimates power spectra as SciPy's welch does", () => {
    const w = welch(ref.welch.x, ref.welch.rate, ref.welch.nperseg);
    expect(worst(w.f, ref.welch.f)).toBeLessThan(1e-9);
    ref.welch.psd.forEach((v, i) => i > 0 && expect(Math.abs(w.psd[i]! / v - 1), `bin ${i}`).toBeLessThan(1e-3));
  });
});

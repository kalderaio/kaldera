/**
 * Mogi point source in an elastic half-space (Poisson's ratio 0.25): surface displacement of a small spherical
 * pressure change at depth. Positions are metres east and north of the summit; depth is metres below the surface.
 * Fitting it to station velocities gives the source's position, depth and rate of volume change.
 */
import { invert } from "./lsq";

export const POISSON = 0.25;

export type Source = { e: number; n: number; depth: number; dv: number };
export type Displacement = { e: number; n: number; u: number };

export function mogi(src: Source, at: { e: number; n: number }, nu = POISSON): Displacement {
  const de = at.e - src.e;
  const dn = at.n - src.n;
  const r = Math.hypot(de, dn);
  const R3 = (r * r + src.depth * src.depth) ** 1.5;
  const c = ((1 - nu) * src.dv) / Math.PI / R3;
  return { e: c * de, n: c * dn, u: c * src.depth };
}

/** Radial ground tilt in radians, positive when the ground slopes down away from the source (inflation). */
export function mogiTilt(src: Source, at: { e: number; n: number }, nu = POISSON): number {
  const r = Math.hypot(at.e - src.e, at.n - src.n);
  const R5 = (r * r + src.depth * src.depth) ** 2.5;
  return (3 * (1 - nu) * src.dv * src.depth * r) / (Math.PI * R5);
}

/** One station's observed velocity (m/yr) and 1-sigma uncertainties. */
export type Observation = { station: string; e: number; n: number; ve: number; vn: number; vu: number; se: number; sn: number; su: number };

export type MogiFit = {
  source: Source;
  sigma: { e: number; n: number; depth: number; dv: number };
  predicted: { station: string; ve: number; vn: number; vu: number }[];
  /** Weighted RMS of the residuals, m/yr. */
  wrms: number;
  chi2r: number;
  /** 1 − weighted residual power over weighted observed power: 1 is a perfect fit, 0 explains nothing. */
  varianceReduction: number;
};

export type Bounds = { depthMin: number; depthMax: number; radius: number };
export const DEFAULT_BOUNDS: Bounds = { depthMin: 500, depthMax: 10_000, radius: 6_000 };

/** The best volume change for a fixed position and depth: the model is linear in it. */
function bestDv(obs: Observation[], e: number, n: number, depth: number): { dv: number; chi2: number } {
  let gg = 0;
  let gy = 0;
  const unit = obs.map((o) => mogi({ e, n, depth, dv: 1 }, o));
  obs.forEach((o, i) => {
    const g = unit[i]!;
    gg += (g.e / o.se) ** 2 + (g.n / o.sn) ** 2 + (g.u / o.su) ** 2;
    gy += (g.e * o.ve) / o.se ** 2 + (g.n * o.vn) / o.sn ** 2 + (g.u * o.vu) / o.su ** 2;
  });
  const dv = gg > 0 ? gy / gg : 0;
  let chi2 = 0;
  obs.forEach((o, i) => {
    const g = unit[i]!;
    chi2 += ((o.ve - dv * g.e) / o.se) ** 2 + ((o.vn - dv * g.n) / o.sn) ** 2 + ((o.vu - dv * g.u) / o.su) ** 2;
  });
  return { dv, chi2 };
}

function search(obs: Observation[], ce: number, cn: number, half: number, step: number, dMin: number, dMax: number, dStep: number) {
  let best = { e: ce, n: cn, depth: dMin, dv: 0, chi2: Infinity };
  for (let e = ce - half; e <= ce + half + 1e-6; e += step) {
    for (let n = cn - half; n <= cn + half + 1e-6; n += step) {
      for (let d = dMin; d <= dMax + 1e-6; d += dStep) {
        const r = bestDv(obs, e, n, d);
        if (r.chi2 < best.chi2) best = { e, n, depth: d, ...r };
      }
    }
  }
  return best;
}

/**
 * Fits a Mogi source to velocities: a coarse grid over position and depth with the volume change solved exactly at
 * each node, then a finer grid around the best node. Sigmas come from the linearised covariance, scaled by the
 * reduced chi-square. Needs at least three stations (nine values for four parameters).
 */
export function fitMogi(obs: Observation[], bounds: Bounds = DEFAULT_BOUNDS): MogiFit | null {
  if (obs.length < 3) return null;
  const { depthMin, depthMax, radius } = bounds;
  const coarse = search(obs, 0, 0, radius, radius / 24, depthMin, depthMax, Math.max(100, (depthMax - depthMin) / 30));
  const fine = search(obs, coarse.e, coarse.n, radius / 24, radius / 240, Math.max(depthMin, coarse.depth - 400), Math.min(depthMax, coarse.depth + 400), 40);
  const source: Source = { e: fine.e, n: fine.n, depth: fine.depth, dv: fine.dv };

  // Linearised covariance from a numerical Jacobian of the weighted residuals.
  const p = [source.e, source.n, source.depth, source.dv];
  const h = [10, 10, 10, Math.max(1, Math.abs(source.dv) * 1e-4)];
  const predict = (q: number[]) => obs.flatMap((o) => {
    const m = mogi({ e: q[0]!, n: q[1]!, depth: q[2]!, dv: q[3]! }, o);
    return [m.e / o.se, m.n / o.sn, m.u / o.su];
  });
  const base = predict(p);
  const J = p.map((_, k) => {
    const q = [...p];
    q[k]! += h[k]!;
    return predict(q).map((v, i) => (v - base[i]!) / h[k]!);
  });
  const N = J.map((a) => J.map((b) => a.reduce((s, v, i) => s + v * b[i]!, 0)));
  const cov = invert(N);
  const dof = obs.length * 3 - 4;
  const chi2r = dof > 0 ? fine.chi2 / dof : 1;
  const sd = (k: number) => (cov ? Math.sqrt(Math.max(0, cov[k]![k]!) * Math.max(1, chi2r)) : NaN);

  const predicted = obs.map((o) => {
    const m = mogi(source, o);
    return { station: o.station, ve: m.e, vn: m.n, vu: m.u };
  });
  let res = 0;
  let pow = 0;
  let w = 0;
  obs.forEach((o, i) => {
    const m = predicted[i]!;
    for (const [v, mv, s] of [[o.ve, m.ve, o.se], [o.vn, m.vn, o.sn], [o.vu, m.vu, o.su]] as const) {
      res += ((v - mv) / s) ** 2;
      pow += (v / s) ** 2;
      w += 1 / s ** 2;
    }
  });
  return {
    source,
    sigma: { e: sd(0), n: sd(1), depth: sd(2), dv: sd(3) },
    predicted,
    wrms: Math.sqrt(res / w),
    chi2r,
    varianceReduction: pow > 0 ? 1 - res / pow : 0,
  };
}

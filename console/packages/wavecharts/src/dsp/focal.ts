/**
 * Double-couple focal mechanisms from P first motions, in the manner of HASH (Hardebeck and Shearer 2002): a grid
 * over strike, dip and rake, the weighted share of polarities each mechanism gets wrong, and the acceptable set of
 * mechanisms within a tolerance of the best. The radiation pattern is Aki and Richards (1980), takeoff angles from
 * the downward vertical, azimuths clockwise from north.
 */

export type FirstMotion = {
  id: string;
  azimuth: number;
  takeoff: number;
  /** 1 compression (up), -1 dilatation (down). */
  polarity: 1 | -1;
  weight?: number;
};

export type Mechanism = { strike: number; dip: number; rake: number };

export type FocalResult = {
  best: Mechanism;
  auxiliary: Mechanism;
  /** Weighted share of polarities the best mechanism gets wrong, 0 to 1. */
  misfit: number;
  /** Polarities it gets wrong. */
  wrong: string[];
  /** Every mechanism within the tolerance (at most `maxSet`, evenly drawn). */
  accepted: Mechanism[];
  acceptedCount: number;
  /** RMS angle between the best fault plane and the accepted ones, degrees. */
  planeUncertainty: number;
  /** Mean |radiation| at the stations, 0 to 1: how far they sit from the nodal planes. */
  stationDistribution: number;
  quality: "A" | "B" | "C" | "D";
  /** P (pressure) and T (tension) axes as trend and plunge, degrees. */
  pAxis: { trend: number; plunge: number };
  tAxis: { trend: number; plunge: number };
};

export type FocalOptions = { step?: number; tolerance?: number; maxSet?: number };

const rad = Math.PI / 180;
type V3 = [number, number, number];

/** P amplitude radiated towards (azimuth, takeoff): positive is compression. */
export function radiationP(m: Mechanism, azimuth: number, takeoff: number): number {
  const d = m.dip * rad;
  const l = m.rake * rad;
  const i = takeoff * rad;
  const p = (azimuth - m.strike) * rad;
  const si = Math.sin(i);
  return (
    Math.cos(l) * Math.sin(d) * si * si * Math.sin(2 * p) -
    Math.cos(l) * Math.cos(d) * Math.sin(2 * i) * Math.cos(p) +
    Math.sin(l) * Math.sin(2 * d) * (Math.cos(i) ** 2 - si * si * Math.sin(p) ** 2) +
    Math.sin(l) * Math.cos(2 * d) * Math.sin(2 * i) * Math.sin(p)
  );
}

/** Fault normal and slip vector in north, east, down. */
export function normalSlip(m: Mechanism): { n: V3; u: V3 } {
  const s = m.strike * rad;
  const d = m.dip * rad;
  const l = m.rake * rad;
  return {
    n: [-Math.sin(d) * Math.sin(s), Math.sin(d) * Math.cos(s), -Math.cos(d)],
    u: [Math.cos(l) * Math.cos(s) + Math.cos(d) * Math.sin(l) * Math.sin(s), Math.cos(l) * Math.sin(s) - Math.cos(d) * Math.sin(l) * Math.cos(s), -Math.sin(l) * Math.sin(d)],
  };
}

const norm360 = (a: number) => ((a % 360) + 360) % 360;

export function fromNormalSlip(n0: V3, u0: V3): Mechanism {
  let n = n0;
  let u = u0;
  if (n[2] > 0) {
    n = [-n[0], -n[1], -n[2]];
    u = [-u[0], -u[1], -u[2]];
  }
  const dip = Math.acos(Math.max(-1, Math.min(1, -n[2]))) / rad;
  const strike = norm360(Math.atan2(-n[0], n[1]) / rad);
  const s = strike * rad;
  const sd = Math.sin(dip * rad);
  const sinL = sd > 1e-9 ? -u[2] / sd : 0;
  const cosL = u[0] * Math.cos(s) + u[1] * Math.sin(s);
  let rake = Math.atan2(sinL, cosL) / rad;
  if (rake <= -180) rake += 360;
  return { strike, dip, rake };
}

/** The other nodal plane. */
export function auxiliaryPlane(m: Mechanism): Mechanism {
  const { n, u } = normalSlip(m);
  return fromNormalSlip(u, n);
}

function trendPlunge(v: V3): { trend: number; plunge: number } {
  const w: V3 = v[2] < 0 ? [-v[0], -v[1], -v[2]] : v;
  return { trend: norm360(Math.atan2(w[1], w[0]) / rad), plunge: Math.asin(Math.min(1, w[2])) / rad };
}

export function pressureTension(m: Mechanism): { p: { trend: number; plunge: number }; t: { trend: number; plunge: number } } {
  const { n, u } = normalSlip(m);
  const r = Math.SQRT1_2;
  return { t: trendPlunge([(n[0] + u[0]) * r, (n[1] + u[1]) * r, (n[2] + u[2]) * r]), p: trendPlunge([(n[0] - u[0]) * r, (n[1] - u[1]) * r, (n[2] - u[2]) * r]) };
}

const angle = (a: V3, b: V3) => Math.acos(Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) / rad;

/** The smaller angle between m's fault plane normal and either nodal plane of o. */
function planeAngle(m: Mechanism, o: Mechanism): number {
  const a = normalSlip(m);
  const b = normalSlip(o);
  return Math.min(angle(a.n, b.n), angle(a.n, b.u));
}

/** Grid search; null for fewer than 3 first motions. */
export function focalMechanism(motions: FirstMotion[], o: FocalOptions = {}): FocalResult | null {
  if (motions.length < 3) return null;
  const step = o.step ?? 5;
  const tol = o.tolerance ?? 0.1;
  const maxSet = o.maxSet ?? 300;
  const total = motions.reduce((s, m) => s + (m.weight ?? 1), 0);
  const grid: { m: Mechanism; mis: number; dist: number }[] = [];
  let min = Infinity;
  for (let strike = 0; strike < 360; strike += step) {
    for (let dip = step; dip <= 90; dip += step) {
      for (let rake = -180; rake < 180; rake += step) {
        const m = { strike, dip, rake };
        let mis = 0;
        let dist = 0;
        for (const f of motions) {
          const a = radiationP(m, f.azimuth, f.takeoff);
          if (Math.sign(a) !== f.polarity) mis += f.weight ?? 1;
          dist += Math.abs(a);
        }
        grid.push({ m, mis, dist: dist / motions.length });
        if (mis < min) min = mis;
      }
    }
  }
  const limit = min + tol * total + 1e-9;
  const ok = grid.filter((g) => g.mis <= limit);
  const best = ok.filter((g) => g.mis === min).reduce((a, b) => (b.dist > a.dist ? b : a));
  const stride = Math.max(1, Math.ceil(ok.length / maxSet));
  const accepted = ok.filter((_, i) => i % stride === 0).map((g) => g.m);
  const unc = Math.sqrt(ok.reduce((s, g) => s + planeAngle(best.m, g.m) ** 2, 0) / ok.length);
  const misfit = total > 0 ? min / total : 0;
  const quality = unc <= 25 && misfit <= 0.15 ? "A" : unc <= 35 && misfit <= 0.2 ? "B" : unc <= 45 && misfit <= 0.3 ? "C" : "D";
  const axes = pressureTension(best.m);
  return {
    best: best.m,
    auxiliary: auxiliaryPlane(best.m),
    misfit,
    wrong: motions.filter((f) => Math.sign(radiationP(best.m, f.azimuth, f.takeoff)) !== f.polarity).map((f) => f.id),
    accepted,
    acceptedCount: ok.length,
    planeUncertainty: unc,
    stationDistribution: best.dist,
    quality,
    pAxis: axes.p,
    tAxis: axes.t,
  };
}

/** A point on the lower-hemisphere equal-area projection of the unit circle (x east, y north). */
export function projectLower(azimuth: number, takeoff: number): { x: number; y: number } {
  let az = azimuth;
  let i = takeoff;
  if (i > 90) {
    az += 180;
    i = 180 - i;
  }
  const r = Math.SQRT2 * Math.sin((i * rad) / 2);
  return { x: r * Math.sin(az * rad), y: r * Math.cos(az * rad) };
}

/** A nodal plane's trace on the lower hemisphere, as projected points. */
export function nodalCurve(m: Mechanism, points = 46): { x: number; y: number }[] {
  const s = m.strike * rad;
  const d = m.dip * rad;
  const sv: V3 = [Math.cos(s), Math.sin(s), 0];
  const dv: V3 = [-Math.sin(s) * Math.cos(d), Math.cos(s) * Math.cos(d), Math.sin(d)];
  const out: { x: number; y: number }[] = [];
  for (let k = 0; k < points; k++) {
    const a = (Math.PI * k) / (points - 1);
    const v: V3 = [Math.cos(a) * sv[0] + Math.sin(a) * dv[0], Math.cos(a) * sv[1] + Math.sin(a) * dv[1], Math.cos(a) * sv[2] + Math.sin(a) * dv[2]];
    const plunge = Math.asin(Math.max(-1, Math.min(1, v[2]))) / rad;
    out.push(projectLower(Math.atan2(v[1], v[0]) / rad, 90 - plunge));
  }
  return out;
}

/** Inverse of projectLower inside the unit circle: azimuth and takeoff (≤ 90), or null outside. */
export function unprojectLower(x: number, y: number): { azimuth: number; takeoff: number } | null {
  const r = Math.hypot(x, y);
  if (r > 1) return null;
  return { azimuth: norm360(Math.atan2(x, y) / rad), takeoff: (2 * Math.asin(Math.min(1, r / Math.SQRT2))) / rad };
}

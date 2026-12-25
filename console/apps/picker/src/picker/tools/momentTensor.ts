/**
 * Moment tensor geometry for drawing: the full tensor's P radiation (beachball), its decomposition into isotropic,
 * CLVD and double-couple parts (Vavryčuk 2015) and its place on the Hudson et al. (1989) source-type plot.
 * Tensors come in GCMT order (r up, t south, p east) and are turned to north, east, down here.
 */

export type GcmtTensor = { mrr: number; mtt: number; mpp: number; mrt: number; mrp: number; mtp: number };

/** Symmetric 3 × 3 in north, east, down. */
export type Ned = [[number, number, number], [number, number, number], [number, number, number]];

const rad = Math.PI / 180;

export function toNed(m: GcmtTensor): Ned {
  return [
    [m.mtt, -m.mtp, m.mrt],
    [-m.mtp, m.mpp, -m.mrp],
    [m.mrt, -m.mrp, m.mrr],
  ];
}

export function toGcmt(n: Ned): GcmtTensor {
  return { mrr: n[2][2], mtt: n[0][0], mpp: n[1][1], mrt: n[0][2], mrp: -n[1][2], mtp: -n[0][1] };
}

/** The double couple of a fault (Aki and Richards 1980), unit moment, north, east, down. */
export function dcTensor(strike: number, dip: number, rake: number): Ned {
  const s = strike * rad;
  const d = dip * rad;
  const l = rake * rad;
  const xx = -(Math.sin(d) * Math.cos(l) * Math.sin(2 * s) + Math.sin(2 * d) * Math.sin(l) * Math.sin(s) ** 2);
  const xy = Math.sin(d) * Math.cos(l) * Math.cos(2 * s) + 0.5 * Math.sin(2 * d) * Math.sin(l) * Math.sin(2 * s);
  const xz = -(Math.cos(d) * Math.cos(l) * Math.cos(s) + Math.cos(2 * d) * Math.sin(l) * Math.sin(s));
  const yy = Math.sin(d) * Math.cos(l) * Math.sin(2 * s) - Math.sin(2 * d) * Math.sin(l) * Math.cos(s) ** 2;
  const yz = -(Math.cos(d) * Math.cos(l) * Math.sin(s) - Math.cos(2 * d) * Math.sin(l) * Math.cos(s));
  const zz = Math.sin(2 * d) * Math.sin(l);
  return [
    [xx, xy, xz],
    [xy, yy, yz],
    [xz, yz, zz],
  ];
}

/** P amplitude towards (azimuth from north, takeoff from down), degrees: positive is compression (first motion up). */
export function radiation(m: Ned, azimuth: number, takeoff: number): number {
  const i = takeoff * rad;
  const a = azimuth * rad;
  const g = [Math.sin(i) * Math.cos(a), Math.sin(i) * Math.sin(a), Math.cos(i)];
  let r = 0;
  for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) r += g[j]! * m[j]![k]! * g[k]!;
  return r;
}

/** Eigenvalues of a symmetric 3 × 3 (Jacobi), largest first, with their unit eigenvectors. */
export function eigen(m: Ned): { values: [number, number, number]; vectors: [number, number, number][] } {
  const a = m.map((r) => [...r]);
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let sweep = 0; sweep < 50; sweep++) {
    const off = a[0]![1]! ** 2 + a[0]![2]! ** 2 + a[1]![2]! ** 2;
    if (off < 1e-24) break;
    for (const [p, q] of [
      [0, 1],
      [0, 2],
      [1, 2],
    ] as const) {
      if (Math.abs(a[p]![q]!) < 1e-30) continue;
      const theta = (a[q]![q]! - a[p]![p]!) / (2 * a[p]![q]!);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1);
      const s = t * c;
      for (let k = 0; k < 3; k++) {
        const akp = a[k]![p]!;
        const akq = a[k]![q]!;
        a[k]![p] = c * akp - s * akq;
        a[k]![q] = s * akp + c * akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p]![k]!;
        const aqk = a[q]![k]!;
        a[p]![k] = c * apk - s * aqk;
        a[q]![k] = s * apk + c * aqk;
      }
      for (let k = 0; k < 3; k++) {
        const vkp = v[k]![p]!;
        const vkq = v[k]![q]!;
        v[k]![p] = c * vkp - s * vkq;
        v[k]![q] = s * vkp + c * vkq;
      }
    }
  }
  const order = [0, 1, 2].sort((i, j) => a[j]![j]! - a[i]![i]!);
  return {
    values: order.map((i) => a[i]![i]!) as [number, number, number],
    vectors: order.map((i) => [v[0]![i]!, v[1]![i]!, v[2]![i]!] as [number, number, number]),
  };
}

export type Decomposition = { iso: number; clvd: number; dc: number; m0: number };

/**
 * Signed fractions with |iso| + |clvd| + dc = 1 (Vavryčuk 2015): M_ISO = tr/3, M_CLVD = 2/3 (M1 + M3 − 2 M2),
 * M_DC = (M1 − M3 − |M1 + M3 − 2 M2|) / 2 for eigenvalues M1 ≥ M2 ≥ M3.
 */
export function decompose(m: Ned): Decomposition {
  const [m1, m2, m3] = eigen(m).values;
  const iso = (m1 + m2 + m3) / 3;
  const clvd = (2 / 3) * (m1 + m3 - 2 * m2);
  const dc = (m1 - m3 - Math.abs(m1 + m3 - 2 * m2)) / 2;
  const total = Math.abs(iso) + Math.abs(clvd) + dc;
  if (total <= 0) return { iso: 0, clvd: 0, dc: 0, m0: 0 };
  return { iso: iso / total, clvd: clvd / total, dc: dc / total, m0: total };
}

/**
 * The Hudson et al. (1989) source-type plot: (u, v) in the skewed diamond with pure double couple at the origin,
 * +ISO at (0, 1), −ISO at (0, −1), the +CLVD (one large positive dipole) at (−1, 0), −CLVD at (1, 0), and a
 * tensile crack opening (λ = μ) at (−4/9, 5/9).
 */
export function hudson(m: Ned): { u: number; v: number; k: number; T: number } {
  const vals = eigen(m).values;
  const iso = (vals[0] + vals[1] + vals[2]) / 3;
  const dev = vals.map((x) => x - iso);
  const byAbs = [...dev].sort((a, b) => Math.abs(b) - Math.abs(a));
  const large = byAbs[0]!;
  const small = byAbs[2]!;
  const k = Math.abs(iso) + Math.abs(large) > 0 ? iso / (Math.abs(iso) + Math.abs(large)) : 0;
  const T = Math.abs(large) > 1e-15 ? (2 * small) / Math.abs(large) : 0;
  const tau = T * (1 - Math.abs(k));
  let u = tau;
  let v = k;
  if (tau > 0 && k > 0) {
    const f = tau < 4 * k ? 1 - tau / 2 : 1 - 2 * k;
    u = tau / f;
    v = k / f;
  } else if (tau < 0 && k < 0) {
    const f = tau > 4 * k ? 1 + tau / 2 : 1 + 2 * k;
    u = tau / f;
    v = k / f;
  }
  return { u, v, k, T };
}

/** The diamond's corners, clockwise from the top. */
export const HUDSON_FRAME: [number, number][] = [
  [0, 1],
  [4 / 3, 1 / 3],
  [0, -1],
  [-4 / 3, -1 / 3],
];

/** Reference source types on the Hudson plot. */
export const HUDSON_POINTS: { id: "iso+" | "iso-" | "clvd+" | "clvd-" | "dc" | "crack+" | "crack-"; u: number; v: number }[] = [
  { id: "iso+", u: 0, v: 1 },
  { id: "iso-", u: 0, v: -1 },
  { id: "clvd+", u: -1, v: 0 },
  { id: "clvd-", u: 1, v: 0 },
  { id: "dc", u: 0, v: 0 },
  { id: "crack+", u: -4 / 9, v: 5 / 9 },
  { id: "crack-", u: 4 / 9, v: -5 / 9 },
];

/** A small deterministic generator, so a figure of the uncertainty does not flicker between renders. */
function gaussian(seed: number): () => number {
  let s = seed >>> 0 || 1;
  const next = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s + 0.5) / 4294967296;
  };
  return () => Math.sqrt(-2 * Math.log(next())) * Math.cos(2 * Math.PI * next());
}

/** Tensors drawn around m with the given standard deviations (GCMT order, same scale): the uncertainty's cloud. */
export function perturbed(m: GcmtTensor, sigma: number[], n = 200, seed = 7): GcmtTensor[] {
  if (sigma.length !== 6 || sigma.every((s) => !s)) return [];
  const g = gaussian(seed);
  const keys = ["mrr", "mtt", "mpp", "mrt", "mrp", "mtp"] as const;
  return Array.from({ length: n }, () => {
    const out = { ...m };
    keys.forEach((k, i) => (out[k] = m[k] + (sigma[i] ?? 0) * g()));
    return out;
  });
}

/**
 * The lower hemisphere on an n × n grid (row 0 north, column 0 west): 1 compression, −1 dilatation, 0 outside the
 * circle. Drawn as the beachball's shading.
 */
export function radiationGrid(m: Ned, n: number): Int8Array {
  const out = new Int8Array(n * n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const x = (2 * (i + 0.5)) / n - 1;
      const y = 1 - (2 * (j + 0.5)) / n;
      const r = Math.hypot(x, y);
      if (r > 1) continue;
      const azimuth = Math.atan2(x, y) / rad;
      const takeoff = (2 * Math.asin(Math.min(1, r / Math.SQRT2))) / rad;
      out[j * n + i] = radiation(m, azimuth, takeoff) >= 0 ? 1 : -1;
    }
  }
  return out;
}

/** Share of the lower hemisphere in compression, 0 to 1 (1 for a pure explosion). */
export function compressionShare(grid: Int8Array): number {
  let c = 0;
  let all = 0;
  for (const v of grid) {
    if (v === 0) continue;
    all++;
    if (v > 0) c++;
  }
  return all ? c / all : 0;
}

/** Mw from a scalar moment in N·m (Hanks and Kanamori 1979, IASPEI). */
export const momentMagnitude = (m0: number) => (2 / 3) * (Math.log10(m0) - 9.1);

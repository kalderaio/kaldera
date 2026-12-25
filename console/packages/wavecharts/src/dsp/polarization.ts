/**
 * Particle motion of a three-component window: the components rotated to Z (up), N, E from their orientations,
 * the covariance matrix's eigen-decomposition, and from it rectilinearity, planarity, back-azimuth and incidence
 * (Jurkevics 1988). The back-azimuth assumes a P wave: upward first motion points away from the source.
 */

export type Orientation = { azimuth: number; dip: number };

export type Polarization = {
  /** Eigenvalues, largest first. */
  values: [number, number, number];
  /** The principal eigenvector as [z, n, e], z ≥ 0. */
  vector: [number, number, number];
  rectilinearity: number;
  planarity: number;
  /** Degrees clockwise from north, towards the source. */
  backAzimuth: number;
  /** Degrees from vertical. */
  incidence: number;
};

const rad = Math.PI / 180;

/** Unit vector [up, north, east] of a channel with SEED azimuth and dip (dip -90 points up). */
export function direction(o: Orientation): [number, number, number] {
  const d = o.dip * rad;
  const a = o.azimuth * rad;
  return [-Math.sin(d), Math.cos(d) * Math.cos(a), Math.cos(d) * Math.sin(a)];
}

function invert3(m: number[][]): number[][] | null {
  const [a, b, c] = m as [number[], number[], number[]];
  const det = a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) - a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!);
  if (Math.abs(det) < 1e-9) return null;
  const inv = [
    [b[1]! * c[2]! - b[2]! * c[1]!, a[2]! * c[1]! - a[1]! * c[2]!, a[1]! * b[2]! - a[2]! * b[1]!],
    [b[2]! * c[0]! - b[0]! * c[2]!, a[0]! * c[2]! - a[2]! * c[0]!, a[2]! * b[0]! - a[0]! * b[2]!],
    [b[0]! * c[1]! - b[1]! * c[0]!, a[1]! * c[0]! - a[0]! * c[1]!, a[0]! * b[1]! - a[1]! * b[0]!],
  ];
  return inv.map((r) => r.map((v) => v / det));
}

/**
 * Rotates three components (any order, with their orientations) to [Z, N, E]. Null when the orientations are not
 * independent (two parallel channels).
 */
export function toZne(traces: [ArrayLike<number>, ArrayLike<number>, ArrayLike<number>], o: [Orientation, Orientation, Orientation]): [Float64Array, Float64Array, Float64Array] | null {
  const inv = invert3(o.map(direction));
  if (!inv) return null;
  const n = Math.min(traces[0].length, traces[1].length, traces[2].length);
  const out: [Float64Array, Float64Array, Float64Array] = [new Float64Array(n), new Float64Array(n), new Float64Array(n)];
  for (let i = 0; i < n; i++) {
    const d0 = traces[0][i]!;
    const d1 = traces[1][i]!;
    const d2 = traces[2][i]!;
    for (let r = 0; r < 3; r++) out[r]![i] = inv[r]![0]! * d0 + inv[r]![1]! * d1 + inv[r]![2]! * d2;
  }
  return out;
}

/** Eigenvalues and eigenvectors of a symmetric 3×3 matrix (cyclic Jacobi), largest value first. */
export function eigenSym3(m: number[][]): { values: number[]; vectors: number[][] } {
  const a = m.map((r) => [...r]);
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 50; sweep++) {
    const off = Math.abs(a[0]![1]!) + Math.abs(a[0]![2]!) + Math.abs(a[1]![2]!);
    if (off < 1e-30 * (Math.abs(a[0]![0]!) + Math.abs(a[1]![1]!) + Math.abs(a[2]![2]!) + 1e-300)) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]] as const) {
      const apq = a[p]![q]!;
      if (apq === 0) continue;
      const theta = (a[q]![q]! - a[p]![p]!) / (2 * apq);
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
  return { values: order.map((i) => a[i]![i]!), vectors: order.map((i) => [v[0]![i]!, v[1]![i]!, v[2]![i]!]) };
}

/** The polarisation of Z, N, E samples (same rate and start). Null for fewer than three samples or no motion. */
export function polarization(z: ArrayLike<number>, n: ArrayLike<number>, e: ArrayLike<number>): Polarization | null {
  const len = Math.min(z.length, n.length, e.length);
  if (len < 3) return null;
  const xs = [z, n, e];
  const mean = xs.map((x) => {
    let s = 0;
    for (let i = 0; i < len; i++) s += x[i]!;
    return s / len;
  });
  const c = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < len; i++) {
    const d = [z[i]! - mean[0]!, n[i]! - mean[1]!, e[i]! - mean[2]!];
    for (let r = 0; r < 3; r++) for (let k = r; k < 3; k++) c[r]![k] = c[r]![k]! + d[r]! * d[k]!;
  }
  for (let r = 0; r < 3; r++) for (let k = 0; k < r; k++) c[r]![k] = c[k]![r]!;
  const { values, vectors } = eigenSym3(c.map((r) => r.map((v) => v / len)));
  const [l1, l2, l3] = values.map((v) => Math.max(0, v)) as [number, number, number];
  if (!(l1 > 0)) return null;
  let [vz, vn, ve] = vectors[0] as [number, number, number];
  if (vz < 0) [vz, vn, ve] = [-vz, -vn, -ve];
  const baz = ((Math.atan2(ve, vn) / rad + 180) % 360 + 360) % 360;
  return {
    values: [l1, l2, l3],
    vector: [vz, vn, ve],
    rectilinearity: 1 - (l2 + l3) / (2 * l1),
    planarity: l1 + l2 > 0 ? 1 - (2 * l3) / (l1 + l2) : 0,
    backAzimuth: baz,
    incidence: Math.acos(Math.min(1, vz)) / rad,
  };
}

/** At most `max` evenly spaced indices into a window of `n`, for drawing hodograms. */
export function strideOf(n: number, max: number): number {
  return Math.max(1, Math.ceil(n / max));
}

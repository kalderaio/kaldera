/** Weighted linear least squares through the normal equations, small dense problems only (a few parameters). */

export type LsqResult = { x: number[]; cov: number[][]; residuals: number[]; chi2: number; dof: number };

/** Solves A·x = b for a symmetric positive definite A by Gauss–Jordan with partial pivoting; null when singular. */
export function invert(a: number[][]): number[][] | null {
  const n = a.length;
  const m = a.map((row, i) => [...row, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r]![c]!) > Math.abs(m[p]![c]!)) p = r;
    if (Math.abs(m[p]![c]!) < 1e-12) return null;
    [m[c], m[p]] = [m[p]!, m[c]!];
    const piv = m[c]![c]!;
    for (let j = 0; j < 2 * n; j++) m[c]![j]! /= piv;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = m[r]![c]!;
      if (f === 0) continue;
      for (let j = 0; j < 2 * n; j++) m[r]![j]! -= f * m[c]![j]!;
    }
  }
  return m.map((row) => row.slice(n));
}

/** Rows of the design matrix, observations and their sigmas. */
export function lsq(rows: number[][], y: number[], sigma: number[]): LsqResult | null {
  const p = rows[0]?.length ?? 0;
  if (p === 0 || rows.length < p) return null;
  const n: number[][] = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  const u = new Array<number>(p).fill(0);
  rows.forEach((r, i) => {
    const w = 1 / (sigma[i]! * sigma[i]!);
    for (let a = 0; a < p; a++) {
      u[a]! += w * r[a]! * y[i]!;
      for (let b = a; b < p; b++) n[a]![b]! += w * r[a]! * r[b]!;
    }
  });
  for (let a = 0; a < p; a++) for (let b = 0; b < a; b++) n[a]![b] = n[b]![a]!;
  const cov = invert(n);
  if (!cov) return null;
  const x = cov.map((row) => row.reduce((s, v, j) => s + v * u[j]!, 0));
  const residuals = rows.map((r, i) => y[i]! - r.reduce((s, v, j) => s + v * x[j]!, 0));
  const chi2 = residuals.reduce((s, r, i) => s + (r / sigma[i]!) ** 2, 0);
  return { x, cov, residuals, chi2, dof: rows.length - p };
}

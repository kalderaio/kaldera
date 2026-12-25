/**
 * Thins a series for drawing when it has more points than pixels: per pixel column the first, last, lowest and
 * highest point (M4), so the drawn envelope, steps and spikes look the same as with every point. `keep` marks points
 * that are always drawn (outliers, provisional days).
 */
export function thin(idx: number[], px: (i: number) => number, val: (i: number) => number, pixels: number, keep?: (i: number) => boolean): number[] {
  if (idx.length <= Math.max(2, pixels) * 2) return idx;
  const out: number[] = [];
  let col = NaN;
  let first = -1;
  let last = -1;
  let lo = -1;
  let hi = -1;
  const flush = () => {
    if (first < 0) return;
    const set = [...new Set([first, lo, hi, last])].sort((a, b) => a - b);
    out.push(...set);
  };
  for (const i of idx) {
    if (keep?.(i)) {
      out.push(i);
      continue;
    }
    const c = Math.floor(px(i));
    if (c !== col) {
      flush();
      col = c;
      first = lo = hi = i;
    }
    last = i;
    if (val(i) < val(lo)) lo = i;
    if (val(i) > val(hi)) hi = i;
  }
  flush();
  return out.sort((a, b) => a - b);
}

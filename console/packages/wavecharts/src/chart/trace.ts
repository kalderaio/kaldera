/**
 * The trace shape: one zrender path per track, built straight from the worker's per-column min and max
 * (or the samples themselves when zoomed in). Columns are joined in order, entering each column at the end nearer
 * to where the previous one left, so the outline is continuous without doubling back. NaN breaks the line (a gap).
 */
import { Path, type PathProps } from "zrender";
import type { TraceView } from "../envelope";

export type TraceGeometry = {
  view: TraceView | null;
  /** Left edge of the plot and its width, CSS pixels. */
  left: number;
  width: number;
  /** Columns in the view (device pixels across the width). */
  columns: number;
  /** Vertical centre (CSS px) and the value drawn there. */
  cy: number;
  centre: number;
  /** CSS pixels per unit (values grow upwards). */
  k: number;
  /** Values beyond cy ± clip are drawn at the limit (Infinity: never). */
  clip: number;
};

type Ctx = { moveTo(x: number, y: number): void; lineTo(x: number, y: number): void };

/** Builds the outline into ctx (a zrender PathProxy or a canvas context). Exported for tests and benchmarks. */
export function buildTrace(ctx: Ctx, g: TraceGeometry): number {
  const v = g.view;
  if (!v || v.kind === "empty") return 0;
  const colW = g.width / g.columns;
  const lo = g.cy - g.clip;
  const hi = g.cy + g.clip;
  const y = (val: number) => {
    const p = g.cy - (val - g.centre) * g.k;
    return p < lo ? lo : p > hi ? hi : p;
  };
  let ops = 0;
  if (v.kind === "points") {
    let pen = false;
    for (let i = 0; i < v.x.length; i++) {
      const x = v.x[i]!;
      if (x !== x) {
        pen = false;
        continue;
      }
      const px = g.left + x * colW;
      const py = y(v.y[i]!);
      if (pen) ctx.lineTo(px, py);
      else ctx.moveTo(px, py);
      pen = true;
      ops++;
    }
    return ops;
  }
  const { min, max } = v;
  let pen = false;
  let last = 0;
  for (let c = 0; c < min.length; c++) {
    const a = min[c]!;
    if (a !== a) {
      pen = false;
      continue;
    }
    const x = g.left + (c + 0.5) * colW;
    const ya = y(a);
    const yb = y(max[c]!);
    // Enter at the end nearer the previous point.
    const first = Math.abs(ya - last) <= Math.abs(yb - last) ? ya : yb;
    const second = first === ya ? yb : ya;
    if (pen) ctx.lineTo(x, first);
    else ctx.moveTo(x, first);
    // A flat column still needs a visible tick: half a device pixel.
    ctx.lineTo(x, second === first ? second + 0.5 : second);
    last = second;
    pen = true;
    ops += 2;
  }
  return ops;
}

export class TraceShape extends Path<PathProps & { shape?: Partial<TraceGeometry> }> {
  declare shape: TraceGeometry;
  constructor(opts?: PathProps) {
    super(opts);
  }
  getDefaultShape(): TraceGeometry {
    return { view: null, left: 0, width: 0, columns: 1, cy: 0, centre: 0, k: 1, clip: Infinity };
  }
  buildPath(ctx: Ctx, shape: TraceGeometry): void {
    buildTrace(ctx, shape);
  }
}

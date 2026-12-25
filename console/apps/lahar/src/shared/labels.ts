export type SideLabel = { x: number; y: number; ax: number; ay: number; anchor: "start" | "end" };

/**
 * Labels for areas around a centre, set in the margins left and right of the drawing so they never cover it: each
 * goes to the side of the centre its area lies on, at its own height, then pushed apart to `gap` and kept between
 * `top` and `bottom`. A leader line joins (ax, ay) to the label.
 */
export function sideLabels(
  items: { id: string; ax: number; ay: number }[],
  o: { centreX: number; leftX: number; rightX: number; gap: number; top: number; bottom: number },
): Map<string, SideLabel> {
  const out = new Map<string, SideLabel>();
  for (const left of [true, false]) {
    const side = items.filter((it) => it.ax < o.centreX === left).sort((a, b) => a.ay - b.ay);
    const ys: number[] = [];
    for (const it of side) ys.push(Math.max(it.ay, (ys[ys.length - 1] ?? -Infinity) + o.gap, o.top));
    const over = (ys[ys.length - 1] ?? 0) - o.bottom;
    if (over > 0) for (let i = ys.length - 1; i >= 0; i--) ys[i] = Math.max(o.top, Math.min(ys[i]! - over, i + 1 < ys.length ? ys[i + 1]! - o.gap : Infinity));
    side.forEach((it, i) => out.set(it.id, { x: left ? o.leftX : o.rightX, y: ys[i]!, ax: it.ax, ay: it.ay, anchor: left ? "end" : "start" }));
  }
  return out;
}


type XY = { x: number; y: number };

/**
 * The top left corner for a w × h label near `tip`, inside `[x0, y0, x1, y1]`, that covers the fewest of `marks`;
 * among equals, the one nearest the tip.
 */
export function clearSpot(tip: XY, w: number, h: number, marks: XY[], [x0, y0, x1, y1]: [number, number, number, number]): XY {
  const PAD = 5; // half the size of the largest mark
  let best = { x: tip.x, y: tip.y, cost: Infinity };
  for (const gap of [6, 14, 24, 36])
    for (const dy of [gap, -gap - h, -h / 2])
      for (const dx of [-w / 2, gap, -gap - w]) {
        const x = Math.max(x0, Math.min(x1 - w, tip.x + dx));
        const y = Math.max(y0, Math.min(y1 - h, tip.y + dy));
        const hidden = marks.filter((p) => p.x > x - PAD && p.x < x + w + PAD && p.y > y - PAD && p.y < y + h + PAD).length;
        const cost = hidden * 1000 + Math.hypot(x + w / 2 - tip.x, y + h / 2 - tip.y);
        if (cost < best.cost) best = { x, y, cost };
      }
  return { x: best.x, y: best.y };
}

import { describe, expect, it } from "vitest";
import { thin } from "./downsample";

describe("thin", () => {
  const n = 10_000;
  const idx = Array.from({ length: n }, (_, i) => i);
  const y = idx.map((i) => Math.sin(i / 300) + (i === 5000 ? 50 : 0) + (i >= 7000 ? 10 : 0));

  it("leaves short series alone", () => {
    expect(thin(idx.slice(0, 100), (i) => i, (i) => y[i]!, 800)).toHaveLength(100);
  });

  it("keeps at most four points per pixel, with every spike, step and kept point", () => {
    const px = (i: number) => (i / n) * 500;
    const out = thin(idx, px, (i) => y[i]!, 500, (i) => i === 1234);
    expect(out.length).toBeLessThanOrEqual(500 * 4 + 1);
    expect(out).toContain(5000);
    expect(out).toContain(1234);
    expect(Math.max(...out.map((i) => y[i]!))).toBe(Math.max(...y));
    expect(out.some((i) => i >= 6990 && i < 7000)).toBe(true);
    expect(out.some((i) => i >= 7000 && i < 7010)).toBe(true);
    expect([...out].sort((a, b) => a - b)).toEqual(out);
  });
});

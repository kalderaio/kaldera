import { describe, expect, it } from "vitest";
import { clearSpot } from "./clearSpot";

const BOX: [number, number, number, number] = [0, 0, 300, 300];
const covers = (at: { x: number; y: number }, p: { x: number; y: number }) => p.x >= at.x && p.x <= at.x + 80 && p.y >= at.y && p.y <= at.y + 11;

describe("clearSpot", () => {
  it("keeps the label off its own line and off the data beside it", () => {
    const line = Array.from({ length: 21 }, (_, i) => ({ x: 200 - 5 * i, y: 50 + 3 * i }));
    const path = Array.from({ length: 40 }, (_, i) => ({ x: 220 - 5 * i, y: 50 + 1.6 * i }));
    const at = clearSpot({ x: 100, y: 110 }, 80, 11, [...line, ...path], BOX);
    expect([...line, ...path].some((p) => covers(at, p))).toBe(false);
  });

  it("stays inside the plot at a corner", () => {
    const at = clearSpot({ x: 298, y: 2 }, 80, 11, [{ x: 298, y: 2 }], BOX);
    expect(at.x).toBeLessThanOrEqual(220);
    expect(at.y).toBeGreaterThanOrEqual(0);
  });
});

import { describe, expect, it } from "vitest";
import { scrollToReveal, visibleRange } from "./virtual";

describe("visibleRange", () => {
  it("renders the rows in view plus overscan, clamped to the list", () => {
    expect(visibleRange(1000, 30, 0, 300, 5)).toEqual({ start: 0, end: 15 });
    expect(visibleRange(1000, 30, 3000, 300, 5)).toEqual({ start: 95, end: 115 });
    expect(visibleRange(1000, 30, 29_900, 300, 5)).toEqual({ start: 991, end: 1000 });
    expect(visibleRange(0, 30, 0, 300)).toEqual({ start: 0, end: 0 });
  });
});

describe("scrollToReveal", () => {
  it("scrolls the least needed to show a row, or not at all", () => {
    expect(scrollToReveal(5, 30, 0, 300)).toBeNull();
    expect(scrollToReveal(20, 30, 0, 300)).toBe(330);
    expect(scrollToReveal(2, 30, 300, 300)).toBe(60);
  });
});

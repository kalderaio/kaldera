import { describe, expect, it } from "vitest";
import { columnsFor, gridWindow, moveIndex, nearEnd } from "./grid";

describe("thumbnail grid windows", () => {
  it("fits columns of a minimum width, never fewer than two", () => {
    expect(columnsFor(1000, 160, 8)).toBe(6);
    expect(columnsFor(999, 160, 8)).toBe(5);
    expect(columnsFor(300, 160, 8)).toBe(2);
    expect(columnsFor(0, 160, 8)).toBe(2);
  });
  it("renders whole rows in view plus overscan, with the offset of the first", () => {
    const w = gridWindow(1000, 5, 100, 2000, 500, 2);
    expect(w).toEqual({ start: 90, end: 135, offset: 1800, total: 20_000, rows: 200 });
    expect(gridWindow(7, 3, 100, 0, 500)).toMatchObject({ start: 0, end: 7, rows: 3 });
    expect(gridWindow(0, 3, 100, 0, 500)).toMatchObject({ start: 0, end: 0, total: 0 });
  });
  it("asks for more as the window nears the end", () => {
    expect(nearEnd(gridWindow(100, 5, 100, 0, 500, 1), 100, 5)).toBe(false);
    expect(nearEnd(gridWindow(100, 5, 100, 1600, 500, 1), 100, 5)).toBe(true);
  });
  it("moves focus by arrows, pages and ends, within the list", () => {
    expect(moveIndex(7, "ArrowDown", 5, 20)).toBe(12);
    expect(moveIndex(17, "ArrowDown", 5, 20)).toBe(19);
    expect(moveIndex(2, "ArrowUp", 5, 20)).toBe(0);
    expect(moveIndex(0, "ArrowLeft", 5, 20)).toBe(0);
    expect(moveIndex(3, "End", 5, 20)).toBe(19);
    expect(moveIndex(3, "PageDown", 5, 40)).toBe(18);
    expect(moveIndex(3, "x", 5, 20)).toBeNull();
  });
});

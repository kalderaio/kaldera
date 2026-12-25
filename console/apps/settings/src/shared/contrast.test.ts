import { describe, expect, it } from "vitest";
import { labelColor, labelContrast } from "./contrast";

describe("label contrast", () => {
  it("rates white and dark text on a colour", () => {
    const c = labelContrast("#495057")!;
    expect(c.onWhite).toBeGreaterThan(7);
    expect(c.best).toBe("light");
    expect(c.ok).toBe(true);
  });

  it("picks dark text on a light colour", () => {
    expect(labelColor("#e8a400")).toBe("#0b0d11");
    expect(labelContrast("#e8a400")!.onWhite).toBeLessThan(3);
  });

  it("refuses what is not #rrggbb", () => {
    expect(labelContrast("red")).toBeNull();
    expect(labelContrast("#abc")).toBeNull();
  });
});

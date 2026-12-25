import { describe, expect, it } from "vitest";
import { closest } from "./media";
import type { Segment } from "./segments";

const seg = (start: string) => ({ sid: "s", start, end: start, format: "jpeg", size: 1, sha256: start, key: "", producer: "", received_at: null }) as Segment;

describe("nearest file", () => {
  it("takes the closer of the files before and after a moment, either may be missing", () => {
    const at = Date.parse("2026-12-05T10:00:00Z");
    const before = seg("2026-12-05T09:59:50Z");
    const after = seg("2026-12-05T10:00:20Z");
    expect(closest(at, before, after)).toBe(before);
    expect(closest(at, seg("2026-12-05T09:59:00Z"), after)).toBe(after);
    expect(closest(at, undefined, after)).toBe(after);
    expect(closest(at, before, undefined)).toBe(before);
    expect(closest(at, undefined, undefined)).toBeNull();
  });
});

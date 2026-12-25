import { describe, expect, it } from "vitest";
import { completenessSchema, segmentContentUrl, segmentFileName, segmentSchema } from "./segments";

describe("segment streams", () => {
  it("parses a file as the API sends it (size as a decimal string)", () => {
    const s = segmentSchema.parse({ sid: "FDSN:XX_ST01_GN_R_Y_X", start: "2026-11-27T19:00:00.000000Z", end: "2026-11-27T20:00:00.000000Z", format: "rinex3-obs", size: "184", sha256: "ab", key: "k", producer: "ST01", received_at: "2026-11-27T22:08:59.552000Z" });
    expect(s.size).toBe(184);
    expect(completenessSchema.parse({ sid: "x", interval_s: 3600, expected: 24, present: 24 }).missing).toEqual([]);
  });
  it("names a download by stream and hour, not by its hash", () => {
    expect(segmentFileName({ sid: "FDSN:XX_ST01_GN_R_Y_X", start: "2026-11-27T19:00:00.000000Z", format: "rinex3-obs" })).toBe("XX_ST01_GN_RYX_20261127T1900Z.rnx");
    expect(segmentFileName({ sid: "FDSN:XX_ST01__R_Y_X", start: "2026-11-27T19:00:00Z", format: "other" })).toBe("XX_ST01_RYX_20261127T1900Z.bin");
    expect(segmentContentUrl("FDSN:XX_ST01_GN_R_Y_X", "ab")).toBe("/api/data/v1/segments/content?sid=FDSN%3AXX_ST01_GN_R_Y_X&sha256=ab");
  });
});

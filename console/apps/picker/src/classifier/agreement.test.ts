import { describe, expect, it } from "vitest";
import { eventSchema } from "../api";
import { agreement, rowShare } from "./agreement";

let n = 0;
const ev = (type: string, suggested: string | null, status = "reviewed", over: Record<string, unknown> = {}) =>
  eventSchema.parse({
    id: `e${++n}`, volcano: "v", time: new Date(Date.UTC(2026, 10, 1) + n * 60_000).toISOString(), duration_s: 10, type, evaluation_mode: "manual", evaluation_status: status,
    created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z", version: 2,
    classification: suggested ? { suggested_type: suggested, confidence: 0.7, probabilities: {}, signal_class: "", features: {}, method: "rules", model: "", based_on_version: 1, at: "2026-11-01T00:00:00Z" } : null,
    ...over,
  });

describe("agreement", () => {
  const events = [
    ev("TA", "TA"), ev("TA", "TA"), ev("TA", "TB"), ev("TB", "TB"), ev("TC", "TX", "final"),
    // Not counted: unreviewed, no suggestion, still automatic, deleted.
    ev("TA", "TB", "confirmed"), ev("TA", null), ev("AUTO", "TA"), ev("TA", "TB", "reviewed", { deleted_at: "2026-11-02T00:00:00Z" }),
  ];
  const a = agreement(events, ["TB", "TA", "TC"]);

  it("counts only reviewed, typed events with a suggestion", () => {
    expect(a.n).toBe(5);
    expect(a.agree).toBe(3);
    expect(a.overall).toBeCloseTo(0.6);
  });
  it("orders rows by the vocabulary, with suggestion-only types as extra columns", () => {
    expect(a.rows).toEqual(["TB", "TA", "TC"]);
    expect(a.cols).toEqual(["TB", "TA", "TC", "TX"]);
    expect(a.counts).toEqual([
      [1, 0, 0, 0],
      [1, 2, 0, 0],
      [0, 0, 0, 1],
    ]);
  });
  it("gives agreement per type and the row-normalised share", () => {
    expect(a.perType.find((p) => p.type === "TA")).toMatchObject({ n: 3, agree: 2 });
    expect(rowShare(a, 1, 1)).toBeCloseTo(2 / 3);
    expect(rowShare(a, 2, 2)).toBe(0);
  });
  it("lists disagreements newest first", () => {
    expect(a.disagreements.map((e) => `${e.type}>${e.classification!.suggested_type}`)).toEqual(["TC>TX", "TA>TB"]);
  });
  it("has no overall agreement without counted events", () => {
    expect(agreement([ev("TA", null)]).overall).toBeNull();
  });
});

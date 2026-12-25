import { describe, expect, it } from "vitest";
import { linkedDays } from "./deepLink";

const NOW = Date.parse("2026-12-01T10:00:00Z");
const DAYS = [30, 90, 180];
const days = (q: string) => linkedDays(new URLSearchParams(q), NOW, DAYS);

describe("gas trends deep links", () => {
  it("keeps the page's own span first", () => {
    expect(days("days=180&start=2026-11-20T00:00:00Z&end=2026-11-21T00:00:00Z")).toBe(180);
    expect(days("")).toBeNull();
    expect(days("days=45")).toBeNull();
  });

  it("picks the shortest span reaching back to the link's start, at most the longest", () => {
    expect(days("start=2026-11-20T00:00:00Z&end=2026-11-21T00:00:00Z")).toBe(30);
    expect(days("start=2026-08-01T00:00:00Z&end=2026-09-01T00:00:00Z")).toBe(180);
    expect(days("start=2026-09-05T00:00:00Z&end=2026-12-01T00:00:00Z")).toBe(90);
    expect(days("start=2024-01-01T00:00:00Z&end=2024-02-01T00:00:00Z")).toBe(180);
  });

  it("ignores bad, reversed and future windows", () => {
    expect(days("start=last-week&end=2026-11-21T00:00:00Z")).toBeNull();
    expect(days("start=2026-11-21T00:00:00Z&end=2026-11-20T00:00:00Z")).toBeNull();
    expect(days("start=2027-01-01T00:00:00Z&end=2027-01-02T00:00:00Z")).toBeNull();
  });
});

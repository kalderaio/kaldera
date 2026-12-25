import { describe, expect, it } from "vitest";
import type { Storage, Store } from "@openkaldera/sdk";
import { compression, daysUntilFull, storeState, verdict } from "./model";

const GB = 1e9;
const store = (id: string, over: Partial<Store> = {}): Store => ({
  id,
  configured: true,
  error: null,
  bytes: 10 * GB,
  items: 100,
  growth_per_day: 1 * GB,
  disk: { name: "default", free: 500 * GB, total: 1000 * GB },
  by_day: [],
  parts: [],
  ...over,
});
const view = (stores: Store[]): Storage => ({ at: "2026-11-28T10:00:00Z", interval_seconds: 300, stores });

describe("store state", () => {
  it("counts the days left at the current growth", () => {
    expect(daysUntilFull(store("a"))).toBe(500);
    expect(daysUntilFull(store("a", { disk: null }))).toBeNull();
    expect(daysUntilFull(store("a", { growth_per_day: 0 }))).toBeNull();
  });

  it("is late with little room or under a month left, stopped when nearly full or under a week", () => {
    expect(storeState(store("a"))).toEqual({ status: "ok", issue: null });
    expect(storeState(store("a", { disk: { free: 150 * GB, total: 1000 * GB } }))).toEqual({ status: "late", issue: "low" });
    expect(storeState(store("a", { disk: { free: 50 * GB, total: 1000 * GB } }))).toEqual({ status: "stopped", issue: "critical" });
    expect(storeState(store("a", { growth_per_day: 25 * GB }))).toEqual({ status: "late", issue: "soon" });
    expect(storeState(store("a", { growth_per_day: 100 * GB }))).toEqual({ status: "stopped", issue: "urgent" });
  });

  it("is unknown when not measured or the measurement failed", () => {
    expect(storeState(store("a", { configured: false }))).toEqual({ status: "unknown", issue: "notMeasured" });
    expect(storeState(store("a", { error: "connection refused" }))).toEqual({ status: "unknown", issue: "error" });
  });
});

describe("verdict", () => {
  it("adds up what is measured and names the store closest to full", () => {
    const r = verdict(view([store("archive", { growth_per_day: 2 * GB }), store("clickhouse"), store("postgres", { configured: false })]));
    expect(r).toMatchObject({ kind: "ok", bytes: 20 * GB, stores: 2, growth: 3 * GB });
    if (r.kind === "ok") expect(r.tightest?.store.id).toBe("archive");
  });

  it("lists problems worst first, and leaves out stores that are not measured", () => {
    const r = verdict(view([store("registry", { error: "HTTP 503" }), store("clickhouse", { disk: { free: 50 * GB, total: 1000 * GB } }), store("postgres", { configured: false })]));
    expect(r.kind).toBe("problems");
    if (r.kind === "problems") {
      expect(r.status).toBe("stopped");
      expect(r.problems.map((p) => `${p.store.id}:${p.issue}`)).toEqual(["clickhouse:critical", "registry:error"]);
    }
    expect(verdict({ at: null, interval_seconds: 300, stores: [] })).toEqual({ kind: "measuring" });
  });
});

it("gives a table's compression ratio", () => {
  expect(compression({ bytes: 100, uncompressed: 800 })).toBe(8);
  expect(compression({ bytes: 100 })).toBeNull();
});

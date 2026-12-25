import { describe, expect, it } from "vitest";
import { chooseOrigin, isRelocated, median, originKind, originModel, originView, pairOrigins, preferenceOf, rankOrigins, selectOrigins } from "./origins";

const row = (id: string, method: string, extra: Partial<{ evaluation_mode: string; created_at: string; earth_model: string; preferred: boolean; depth_km: number }> = {}) => ({
  id,
  method,
  evaluation_mode: "automatic",
  created_at: "2026-11-01T00:00:00Z",
  earth_model: "",
  preferred: null as boolean | null,
  depth_km: 1,
  ...extra,
});

describe("origin methods", () => {
  it("classifies methods", () => {
    expect(originKind(row("a", "nonlinloc-volcano1-v1"))).toBe("layered");
    expect(originKind(row("a", "growclust-volcano1-v1"))).toBe("relocated");
    expect(originKind(row("a", "hypodd-x-v2"))).toBe("relocated");
    expect(originKind(row("a", "grid-l2-homogeneous-v1"))).toBe("homogeneous");
    expect(originKind(row("a", "something-else"))).toBe("other");
    expect(originKind(row("a", "growclust-volcano1-v1", { evaluation_mode: "manual" }))).toBe("manual");
    expect(isRelocated(row("a", "GrowClust-m-v1"))).toBe(true);
  });

  it("names the model from the origin, else from the method", () => {
    expect(originModel(row("a", "nonlinloc-volcano1-andesite-v1"))).toBe("volcano1-andesite");
    expect(originModel(row("a", "growclust-volcano1-v3"))).toBe("volcano1");
    expect(originModel(row("a", "nonlinloc-volcano1-v1", { earth_model: "volcano1-2026" }))).toBe("volcano1-2026");
    expect(originModel(row("a", "grid-l2-homogeneous-v1"))).toBe("");
  });

  it("reads the view from the URL, preferred by default", () => {
    expect(originView("compare")).toBe("compare");
    expect(originView("relocated")).toBe("relocated");
    expect(originView(null)).toBe("preferred");
    expect(originView("nonsense")).toBe("preferred");
  });

  it("uses the volcano's preference order, else the default", () => {
    expect(preferenceOf(null)).toEqual(["manual", "relocated", "absolute", "homogeneous"]);
    expect(preferenceOf({ id: "v", display_name: "V", timezone: "UTC", location: { preference: ["absolute", "relocated"] } })).toEqual(["absolute", "relocated"]);
  });
});

describe("choosing origins", () => {
  const grid = row("e1", "grid-l2-homogeneous-v1", { created_at: "2026-11-03T00:00:00Z" });
  const nll = row("e1", "nonlinloc-volcano1-v1", { created_at: "2026-11-01T00:00:00Z", depth_km: 2 });
  const rel = row("e1", "growclust-volcano1-v1", { created_at: "2026-11-02T00:00:00Z", depth_km: 2.4 });
  const manual = row("e1", "manual-v1", { evaluation_mode: "manual", created_at: "2026-10-01T00:00:00Z" });

  it("ranks manual, relocated, layered, homogeneous by default; newest first within a kind", () => {
    const newer = row("e1", "nonlinloc-other-v1", { created_at: "2026-11-05T00:00:00Z" });
    expect(rankOrigins([grid, nll, rel, manual, newer]).map((o) => o.method)).toEqual(["manual-v1", "growclust-volcano1-v1", "nonlinloc-other-v1", "nonlinloc-volcano1-v1", "grid-l2-homogeneous-v1"]);
  });

  it("follows a volcano's order, but an analyst's origin always wins", () => {
    expect(rankOrigins([grid, nll, rel, manual], ["absolute", "relocated"]).map((o) => o.method)).toEqual(["manual-v1", "nonlinloc-volcano1-v1", "growclust-volcano1-v1", "grid-l2-homogeneous-v1"]);
  });

  it("picks the preferred, absolute and relocated origin", () => {
    expect(chooseOrigin([grid, nll, rel], "preferred")?.method).toBe("growclust-volcano1-v1");
    expect(chooseOrigin([grid, nll, rel], "absolute")?.method).toBe("nonlinloc-volcano1-v1");
    expect(chooseOrigin([grid, nll], "relocated")).toBeNull();
    expect(chooseOrigin([grid], "absolute")?.method).toBe("grid-l2-homogeneous-v1");
  });

  it("trusts the server's preferred flag when it is given", () => {
    expect(chooseOrigin([grid, { ...nll, preferred: true }, rel], "preferred")?.method).toBe("nonlinloc-volcano1-v1");
  });

  it("keeps one row per event for a view", () => {
    const other = row("e2", "nonlinloc-volcano1-v1");
    expect(selectOrigins([grid, nll, rel, other], "relocated").map((o) => o.id)).toEqual(["e1"]);
    expect(selectOrigins([grid, nll, rel, other], "absolute").map((o) => `${o.id}:${o.method}`)).toEqual(["e1:nonlinloc-volcano1-v1", "e2:nonlinloc-volcano1-v1"]);
  });

  it("treats rows without a method (an older service) as absolute and never as relocated", () => {
    const old = row("e3", "");
    expect(selectOrigins([old], "preferred")).toHaveLength(1);
    expect(selectOrigins([old], "absolute")).toHaveLength(1);
    expect(selectOrigins([old], "relocated")).toHaveLength(0);
  });

  it("pairs each event's absolute origin with its relocated one", () => {
    const other = row("e2", "nonlinloc-volcano1-v1");
    const pairs = pairOrigins([grid, nll, rel, other]);
    expect(pairs.map((p) => [p.id, p.absolute.method, p.relocated?.method ?? null])).toEqual([
      ["e1", "nonlinloc-volcano1-v1", "growclust-volcano1-v1"],
      ["e2", "nonlinloc-volcano1-v1", null],
    ]);
  });

  it("does not pair an event that has only a relocated origin", () => {
    expect(pairOrigins([row("e4", "growclust-m-v1")])).toEqual([]);
  });

  it("takes the median", () => {
    expect(median([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
});

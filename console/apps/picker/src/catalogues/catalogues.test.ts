import { afterEach, describe, expect, it } from "vitest";
import { CATALOGUE_PERMISSIONS, catalogueResource, keepsOwner, rightsFrom, withCatalogue, type CatalogEvent } from "../api";
import { boxStats, histogram, pickDifferences, typeAgreement, unmatched } from "./compareData";
import { readStored, resolveCatalogue, storageKey, switchedSearch, volcanoesOf, writeStored } from "./current";
import { provenance } from "./EventCatalogue";

const held = (...perms: string[]) => (p: string) => perms.includes(p);

describe("catalogue rights", () => {
  it("follow IAM's answers, the broadest role naming the caller's", () => {
    expect(rightsFrom(held("events.catalogues.get"), false)).toMatchObject({ role: "viewer", read: true, pick: false, review: false, manage: false });
    expect(rightsFrom(held("events.catalogues.get", "events.events.create"), false)).toMatchObject({ role: "analyst", pick: true, review: false });
    expect(rightsFrom(held("events.catalogues.get", "events.events.create", "events.catalogues.review"), false)).toMatchObject({ role: "reviewer", pick: true, review: true, manage: false });
    expect(rightsFrom(held(...CATALOGUE_PERMISSIONS), false)).toMatchObject({ role: "owner", read: true, pick: true, review: true, manage: true });
    expect(rightsFrom(held(), false)).toMatchObject({ role: null, read: false, pick: false });
  });

  it("an archived catalogue is read-only, still managed by its owners", () => {
    expect(rightsFrom(held(...CATALOGUE_PERMISSIONS), true)).toMatchObject({ read: true, pick: false, review: false, manage: true });
  });

  it("carries whether the answers are still pending", () => {
    expect(rightsFrom(held(), false, true)).toMatchObject({ pending: true, read: false });
  });

  it("asks about the catalogue by its full name", () => {
    expect(catalogueResource("interns-2026")).toBe("//events.openkaldera.org/catalogues/interns-2026");
    expect(catalogueResource({ id: "x", name: "//events.openkaldera.org/catalogues/x" })).toBe("//events.openkaldera.org/catalogues/x");
  });

  it("keeps an owner outside main", () => {
    const now = Date.parse("2026-12-01T00:00:00Z");
    expect(keepsOwner("main", [], now)).toBe(true);
    expect(keepsOwner("t", [{ role: "analyst", expires_at: null }], now)).toBe(false);
    expect(keepsOwner("t", [{ role: "owner", expires_at: "2026-11-30T00:00:00Z" }], now)).toBe(false);
    expect(keepsOwner("t", [{ role: "owner", expires_at: "2027-01-01T00:00:00Z" }], now)).toBe(true);
  });

  it("names the catalogue on a query unless it is main", () => {
    expect(withCatalogue(new URLSearchParams(), "main").toString()).toBe("");
    expect(withCatalogue(new URLSearchParams("a=1"), "interns").toString()).toBe("a=1&catalogue=interns");
  });
});

describe("the current catalogue", () => {
  afterEach(() => localStorage.clear());

  it("comes from the URL, else the person's last choice, else main", () => {
    expect(resolveCatalogue("interns", "study", null)).toBe("interns");
    expect(resolveCatalogue(null, "study", null)).toBe("study");
    expect(resolveCatalogue(null, null, null)).toBe("main");
  });

  it("falls back to main once the list shows the catalogue is not readable", () => {
    expect(resolveCatalogue("gone", null, ["main", "interns"])).toBe("main");
    expect(resolveCatalogue("interns", null, ["main", "interns"])).toBe("interns");
  });

  it("is remembered per person, and main is not stored", () => {
    writeStored("ana@obs", "interns");
    writeStored("budi@obs", "study");
    expect(readStored("ana@obs")).toBe("interns");
    expect(readStored("budi@obs")).toBe("study");
    expect(localStorage.getItem(storageKey("ana@obs"))).toBe("interns");
    writeStored("ana@obs", "main");
    expect(readStored("ana@obs")).toBeNull();
  });

  it("switching sets the URL (main leaves it out) and drops an open event and page", () => {
    expect(switchedSearch(new URLSearchParams("range=7d&event=e1&page=3"), "interns").toString()).toBe("range=7d&catalogue=interns");
    expect(switchedSearch(new URLSearchParams("catalogue=interns&range=7d"), "main").toString()).toBe("range=7d");
  });

  it("limits the volcanoes to the catalogue's", () => {
    const vs = [{ id: "volcano1" }, { id: "volcano3" }] as Parameters<typeof volcanoesOf>[0];
    expect(volcanoesOf(vs, { volcanoes: [] }).map((v) => v.id)).toEqual(["volcano1", "volcano3"]);
    expect(volcanoesOf(vs, { volcanoes: ["volcano3"] }).map((v) => v.id)).toEqual(["volcano3"]);
    expect(volcanoesOf(vs, { volcanoes: ["unknown"] }).map((v) => v.id)).toEqual(["volcano1", "volcano3"]);
  });
});

describe("provenance", () => {
  it("a copy names its source; an event in main names the catalogue it was proposed from", () => {
    const d = { catalogue: "main", event: "e1", version: 3 };
    expect(provenance({ catalogue: "interns", derived_from: d })?.kind).toBe("copied");
    expect(provenance({ catalogue: "main", derived_from: { ...d, catalogue: "interns" } })).toEqual({ kind: "proposed", catalogue: "interns", event: "e1", version: 3 });
    expect(provenance({ catalogue: "main", derived_from: null })).toBeNull();
  });
});

describe("compare chart data", () => {
  const ev = (id: string, picks: [string, string, string][], type = "VTA", time = "2026-11-20T00:00:00Z") =>
    ({ id, type, time, picks: picks.map(([sid, phase, at]) => ({ sid, phase, time: at })) }) as unknown as CatalogEvent;

  it("type agreement keeps only the types that occur and counts the diagonal", () => {
    const m = typeAgreement({ labels: ["VTA", "VTB", "LF"], matrix: [[5, 1, 0], [2, 3, 0], [0, 0, 0]] });
    expect(m.rows).toEqual(["VTA", "VTB"]);
    expect(m.counts).toEqual([[5, 1], [2, 3]]);
    expect(m).toMatchObject({ agree: 8, n: 11 });
  });

  it("pick differences pair the same stream and phase, here minus main", () => {
    const here = [ev("h1", [["ST01", "P", "2026-11-20T00:00:00.100Z"], ["ST02", "S", "2026-11-20T00:00:02.000Z"]])];
    const main = [ev("m1", [["ST01", "P", "2026-11-20T00:00:00.000Z"], ["ST02", "S", "2026-11-20T00:00:02.250Z"], ["ST03", "P", "2026-11-20T00:00:00.500Z"]])];
    const d = pickDifferences([{ left: "h1", right: "m1", dt_s: 0.1, left_type: "VTA", right_type: "VTA" }], here, main);
    expect(d.P).toEqual([0.1]);
    expect(d.S).toEqual([-0.25]);
  });

  it("histogram bins are symmetric about zero and outliers land in the end bins", () => {
    const bins = histogram([-0.03, 0.01, 0.02, 5], 0.05, 0.1);
    expect(bins.map((b) => [b.from, b.to])).toEqual([[-0.1, -0.05], [-0.05, 0], [0, 0.05], [0.05, 0.1]]);
    expect(bins.map((b) => b.count)).toEqual([0, 1, 2, 1]);
    expect(histogram([])).toEqual([]);
  });

  it("box statistics are the quartiles and the 5th and 95th percentiles", () => {
    expect(boxStats([1, 2, 3, 4, 5])).toMatchObject({ q1: 2, median: 3, q3: 4 });
    expect(boxStats([])).toBeNull();
  });

  it("unmatched events from both sides, newest first, with what is known of them", () => {
    const rows = unmatched({ only_left: ["h2"], only_right: ["m9"] }, [ev("h2", [], "VTB", "2026-11-19T00:00:00Z")], [ev("m9", [], "LF", "2026-11-21T00:00:00Z")]);
    expect(rows).toEqual([
      { id: "m9", where: "main", time: "2026-11-21T00:00:00Z", type: "LF" },
      { id: "h2", where: "here", time: "2026-11-19T00:00:00Z", type: "VTB" },
    ]);
  });
});


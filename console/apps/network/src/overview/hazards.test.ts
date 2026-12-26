import { describe, expect, it } from "vitest";
import type { HazardMap, NetworkDocument } from "@openkaldera/registry";
import { zoneContents, zoneOfSite } from "./hazards";

const box = (r: number): [number, number][] => [[-r, -r], [r, -r], [r, r], [-r, r], [-r, -r]];
const map: HazardMap = { title: "t", source: "s", issued: "2026-01-01", zones: [{ name: "III", meaning: "", color: "#c62828", areas: [[box(1)]] }, { name: "II", meaning: "", color: "#ef6c00", areas: [[box(2)]] }] };
const site = (id: string, placement: unknown, over = {}) => ({ id, kind: "station", code: id, display_name: id, placement, ...over });
const geo = (lon: number, lat: number) => ({ kind: "geo", lon, lat });
const doc = {
  sites: [site("in", geo(0, 0)), site("edge", geo(1.5, 0)), site("out", geo(5, 0)), site("far", geo(-5, 0)), site("hidden", { kind: "redacted" }), site("old", geo(0, 0), { retired_at: "2026-01-01T00:00:00Z" })],
  links: [{ id: "through", from_site_id: "out", to_site_id: "far" }, { id: "touch", from_site_id: "edge", to_site_id: "out" }, { id: "unknown", from_site_id: "hidden", to_site_id: "in" }],
} as unknown as NetworkDocument;

describe("places and links in the hazard zones", () => {
  it("lists each once, under the most dangerous zone, without hidden or retired places", () => {
    expect(zoneContents(doc, map).map((z) => [z.zone, z.sites, z.links])).toEqual([["III", ["in"], ["through"]], ["II", ["edge"], ["touch"]]]);
  });
  it("names the zone of one place", () => {
    expect(zoneOfSite(doc, "edge", [map])).toBe("II");
    expect(zoneOfSite(doc, "out", [map])).toBeNull();
    expect(zoneOfSite(doc, "hidden", [map])).toBeNull();
  });
});

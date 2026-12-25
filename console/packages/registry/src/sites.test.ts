import { describe, expect, it } from "vitest";
import { byRole, dependents, routeOf, siteLabel, siteLocation } from "./sites";
import type { NetworkDocument, Site } from "./schema";

const geo = { kind: "geo" as const, lon: 100.4, lat: -7.5 };
const site = (s: Partial<Site> & Pick<Site, "id" | "kind" | "display_name">): Site => ({
  name: "", station_name: "", roles: [], parent_id: "", owner_unit_id: "", monitors: [], network_code: "", code: "", disciplines: [], plan: null,
  placement: geo, classification: "restricted", planned_only: false, ...s,
});

const doc = {
  sites: [
    site({ id: "office", kind: "office", display_name: "Kantor", roles: ["operations-centre", "data-centre"] }),
    site({ id: "room", kind: "room", display_name: "Server room", parent_id: "office" }),
    site({ id: "alpha", kind: "post", display_name: "Pos Alpha", roles: ["staffed-post", "telemetry-hub"] }),
    site({ id: "bravo", kind: "post", display_name: "Pos Bravo", roles: ["staffed-post", "telemetry-hub"] }),
    site({ id: "st01", kind: "station", display_name: "Summit", code: "ST01", roles: ["instrument-host"] }),
    site({ id: "st04", kind: "station", display_name: "North", code: "ST04", roles: ["instrument-host"] }),
  ],
  links: [
    { id: "l1", kind: "radio", from_site_id: "st01", to_site_id: "alpha" },
    { id: "l2", kind: "radio", from_site_id: "st04", to_site_id: "bravo" },
    { id: "l3", kind: "radio", from_site_id: "bravo", to_site_id: "alpha" },
    { id: "l4", kind: "radio", from_site_id: "alpha", to_site_id: "office" },
  ],
} as unknown as NetworkDocument;

describe("sites", () => {
  it("follows a two-hop route to the operations centre", () => {
    expect(routeOf(doc, "st04").map((s) => s.id)).toEqual(["st04", "bravo", "alpha", "office"]);
  });
  it("lists the sites that depend on a post", () => {
    expect(dependents(doc, "alpha").map((s) => s.id).sort()).toEqual(["bravo", "st01", "st04"]);
    expect(dependents(doc, "bravo").map((s) => s.id)).toEqual(["st04"]);
  });
  it("stops on a loop", () => {
    const looped = { ...doc, links: [...doc.links.filter((l) => l.id !== "l4"), { id: "x", kind: "lan", from_site_id: "alpha", to_site_id: "bravo" }] } as NetworkDocument;
    expect(routeOf(looped, "st04").map((s) => s.id)).toEqual(["st04", "bravo", "alpha"]);
  });
  it("labels stations by code and rooms with their building", () => {
    expect(siteLabel(doc.sites[4]!)).toBe("ST01");
    expect(siteLocation(doc, "room")).toBe("Server room · Kantor");
  });
  it("groups by role without rooms", () => {
    const g = byRole(doc);
    expect(g.get("telemetry-hub")?.map((s) => s.id)).toEqual(["alpha", "bravo"]);
    expect([...g.values()].flat().some((s) => s.kind === "room")).toBe(false);
  });
});

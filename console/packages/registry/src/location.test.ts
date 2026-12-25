import { describe, expect, it } from "vitest";
import type { NetworkDocument } from "./schema";
import { bearing, compass, distance, fromSummit, locate, neighbours, summitFor } from "./location";

const geo = (lon: number, lat: number, elevation_m?: number) => ({ kind: "geo" as const, lon, lat, elevation_m });
const doc = {
  volcanoes: [{ id: "volcano1", name: "Volcano 1", placement: geo(100.4457, -7.5407, 2930) }],
  sites: [
    { id: "office", kind: "office", name: "Kantor", placement: geo(100.37, -7.78), monitors: ["volcano1"] },
    { id: "room", kind: "room", name: "Server room", parent_id: "office", placement: { kind: "local", x: 2, y: 3 }, plan: { width_m: 6, depth_m: 4 } },
    { id: "post-b", kind: "post", name: "Alpha", placement: geo(100.41, -7.52) },
    { id: "post-k", kind: "post", name: "Charlie", placement: geo(100.43, -7.60) },
    { id: "st01", kind: "station", name: "Summit west", code: "ST01", placement: geo(100.4368, -7.5462, 2410), monitors: ["volcano1"] },
    { id: "st02", kind: "station", name: "Hidden", code: "ST02", placement: { kind: "redacted" }, monitors: ["volcano1"] },
  ],
  links: [{ id: "l1", from_site_id: "st01", to_site_id: "post-b", kind: "radio" }],
  assets: [
    { id: "a-room", site_id: "room", placement: { kind: "room", x: 1.5, y: 2 } },
    { id: "a-st", site_id: "st01", placement: { kind: "local", x: 0, y: 0 } },
    { id: "a-store", placement: { kind: "storage", store: "Shelf 4" } },
    { id: "a-hidden", site_id: "st02", placement: { kind: "local" } },
  ],
} as unknown as NetworkDocument;

describe("locate", () => {
  it("places sites, volcanoes and assets at a site on the map", () => {
    expect(locate(doc, { type: "site", id: "st01" })).toMatchObject({ kind: "geo", at: { lon: 100.4368, lat: -7.5462 }, elevation: 2410 });
    expect(locate(doc, { type: "volcano", id: "volcano1" })).toMatchObject({ kind: "geo", elevation: 2930 });
    expect(locate(doc, { type: "asset", id: "a-st" })).toMatchObject({ kind: "geo", site: { id: "st01" } });
  });
  it("puts rooms and assets in rooms on the floor plan of their building", () => {
    expect(locate(doc, { type: "site", id: "room" })).toMatchObject({ kind: "room", room: { id: "room" }, building: { id: "office" }, x: null });
    expect(locate(doc, { type: "asset", id: "a-room" })).toMatchObject({ kind: "room", room: { id: "room" }, x: 1.5, y: 2 });
  });
  it("never invents a point for a redacted placement, and handles storage and unknown ids", () => {
    expect(locate(doc, { type: "site", id: "st02" })).toEqual({ kind: "restricted" });
    expect(locate(doc, { type: "asset", id: "a-hidden" })).toEqual({ kind: "restricted" });
    expect(locate(doc, { type: "asset", id: "a-store" })).toEqual({ kind: "storage", store: "Shelf 4" });
    expect(locate(doc, { type: "site", id: "nope" })).toEqual({ kind: "none" });
  });
});

describe("distance and bearing from the summit", () => {
  it("measures great-circle distance and an 8-point direction", () => {
    const summit = { lon: 100.4457, lat: -7.5407 };
    const st01 = { lon: 100.4368, lat: -7.5462 };
    expect(distance(summit, st01)).toBeGreaterThan(1100);
    expect(distance(summit, st01)).toBeLessThan(1200);
    expect(compass(bearing(summit, st01))).toBe("SW");
    expect(compass(0)).toBe("N");
    expect(compass(359)).toBe("N");
    expect(compass(90)).toBe("E");
    expect(fromSummit(summit, st01)).toMatchObject({ direction: "SW" });
    expect(fromSummit(summit, summit)).toBeNull();
  });
  it("finds the site's own volcano, or the nearest one", () => {
    const at = { lon: 100.4368, lat: -7.5462 };
    expect(summitFor(doc, at, doc.sites[4]!)?.id).toBe("volcano1");
    expect(summitFor(doc, at, null)?.id).toBe("volcano1");
  });
});

describe("neighbours", () => {
  it("shows the volcano, the station's hub, and the nearest other post", () => {
    const n = neighbours(doc, { lon: 100.4368, lat: -7.5462 }, doc.sites[4]!, doc.volcanoes[0]!);
    expect(n.volcano?.id).toBe("volcano1");
    expect(n.hub?.id).toBe("post-b");
    expect(n.post?.id).toBe("post-k"); // the nearest post that is not already the hub
  });
});

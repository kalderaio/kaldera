import { describe, expect, it } from "vitest";
import { hazardMapSchema, MAX_POINTS, pointCount, readZoneFile, simplify, zoneAt, zoneOnPath, zonesFrom, type Position, type ZoneFile } from "./model";

const box = (r: number): Position[] => [[100 - r, -7 - r], [100 + r, -7 - r], [100 + r, -7 + r], [100 - r, -7 + r], [100 - r, -7 - r]];
const feature = (zone: string, coordinates: unknown, type = "Polygon") => ({ type: "Feature", properties: { ID: `${zone}-${JSON.stringify(coordinates).length}`, ZONE: zone }, geometry: { type, coordinates } });
const collection = (features: unknown[], extra = {}) => JSON.stringify({ type: "FeatureCollection", features, ...extra });
const read = (text: string) => readZoneFile(text) as ZoneFile;

describe("reading a zone file", () => {
  it("groups areas by the attribute that names the zone, the most dangerous first", () => {
    const f = read(collection([feature("Zone I", [box(0.3)]), feature("Zone III", [box(0.1)]), feature("Zone II", [[box(0.2)], [box(0.05)]], "MultiPolygon")]));
    expect(f.field).toBe("ZONE");
    const zones = zonesFrom(f, f.field, "?");
    expect(zones.map((z) => [z.name, z.areas.length])).toEqual([["Zone III", 1], ["Zone II", 2], ["Zone I", 1]]);
    expect(hazardMapSchema.safeParse({ title: "t", source: "s", issued: "2026-01-01", zones }).success).toBe(true);
  });

  it("closes open outlines and drops heights", () => {
    const f = read(JSON.stringify({ type: "Polygon", coordinates: [box(0.1).slice(0, 4).map((p) => [...p, 900])] }));
    expect(f.features[0]!.areas[0]![0]).toEqual(box(0.1));
  });

  it("says what is wrong instead of drawing it in the wrong place", () => {
    expect(readZoneFile("PK\u0003")).toBe("notJson");
    expect(readZoneFile("[]")).toBe("notGeoJson");
    expect(readZoneFile(collection([{ type: "Feature", geometry: { type: "Point", coordinates: [100, -7] } }]))).toBe("noAreas");
    expect(readZoneFile(collection([feature("I", [[[438000, 9160000], [439000, 9160000], [439000, 9161000], [438000, 9160000]]])]))).toBe("notWgs84");
    expect(readZoneFile(collection([feature("I", [box(0.1)])], { crs: { properties: { name: "urn:ogc:def:crs:EPSG::32749" } } }))).toBe("notWgs84");
    expect(readZoneFile(collection(Array.from({ length: 13 }, (_, i) => feature(`v${i}`, [box(0.1 + i / 100)]))))).toBe("tooMany");
  });

  it("leaves a small file as it is, and thins a large one within the distance it states", () => {
    const small = [{ name: "a", meaning: "", color: "#000000", areas: [[box(0.1)]] }];
    expect(simplify(small)).toEqual({ zones: small, metres: 0 });
    const ring: Position[] = Array.from({ length: 30_000 }, (_, i) => [100 + 0.1 * Math.cos((i / 30_000) * 2 * Math.PI), -7 + 0.1 * Math.sin((i / 30_000) * 2 * Math.PI)]);
    ring.push([...ring[0]!]);
    const out = simplify([{ ...small[0]!, areas: [[ring]] }]);
    expect(out.metres).toBe(5);
    expect(pointCount(out.zones)).toBeLessThan(MAX_POINTS);
    const r = out.zones[0]!.areas[0]![0]!;
    expect(r[0]).toEqual(r.at(-1));
    for (let i = 1; i < r.length; i++) {
      const mid = Math.hypot((r[i]![0] + r[i - 1]![0]) / 2 - 100, (r[i]![1] + r[i - 1]![1]) / 2 + 7);
      expect((0.1 - mid) * 111_320).toBeLessThan(5.5);
    }
  });
});

describe("what a zone holds", () => {
  const map = { title: "t", source: "s", issued: "2026-01-01", zones: [
    { name: "III", meaning: "", color: "#000000", areas: [[box(0.1)]] },
    { name: "II", meaning: "", color: "#000000", areas: [[box(0.3), box(0.2)]] },
  ] };
  it("takes the most dangerous zone, and respects holes", () => {
    expect(zoneAt(map, { lon: 100, lat: -7 })?.name).toBe("III");
    expect(zoneAt(map, { lon: 100.25, lat: -7 })?.name).toBe("II");
    expect(zoneAt(map, { lon: 100.15, lat: -7 })).toBeNull();
  });
  it("finds a path that crosses a zone with both ends outside", () => {
    expect(zoneOnPath(map, { lon: 99, lat: -7.02 }, { lon: 101, lat: -7.01 })?.name).toBe("III");
    expect(zoneOnPath(map, { lon: 99, lat: -6 }, { lon: 101, lat: -6 })).toBeNull();
  });
});

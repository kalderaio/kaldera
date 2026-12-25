import { describe, expect, it } from "vitest";
import { layoutTopology } from "./topology";
import type { NetworkDocument } from "./schema";

const geo = { kind: "geo", lon: 1, lat: 1 };
const base = { parent_id: "", owner_unit_id: "u", monitors: ["v"], network_code: "", code: "", disciplines: [], plan: null, placement: geo, classification: "restricted", planned_only: false };
const doc = {
  organization: { id: "org", name: "Org" },
  units: [{ id: "u", name: "Obs", kind: "observatory", organization_id: "org", volcano_ids: ["v"] }],
  volcanoes: [{ id: "v", name: "V", gvp_number: "1", country: "X", type: "T", placement: geo, classification: "public" }],
  networks: [{ id: "n", code: "XX", name: "N", organization_id: "org", volcano_ids: ["v"], classification: "internal" }],
  sites: [
    { ...base, id: "o", kind: "office", name: "Office", roles: ["operations-centre"] },
    { ...base, id: "r", kind: "room", name: "Room", roles: [], parent_id: "o", plan: { floor: "1", width_m: 2, depth_m: 2, use: "" } },
    { ...base, id: "p", kind: "post", name: "Post", roles: ["staffed-post", "telemetry-hub"] },
    { ...base, id: "s1", kind: "station", name: "A", code: "ST01", network_code: "XX", roles: ["instrument-host"] },
    { ...base, id: "s2", kind: "station", name: "B", code: "ST02", network_code: "XX", roles: ["instrument-host"], planned_only: true },
  ],
  instruments: [{ id: "i1", site_id: "s1", kind: "seismometer", model: "M", serial: "1", placement: { kind: "local", x: 0, y: 0 } }],
  sensor_channels: [{ id: "c1", instrument_id: "i1", location: "00", code: "HHZ", unit: "count", sample_rate_hz: 100, telemetry_channel_id: "seismic-rms" }],
  links: [
    { id: "l1", kind: "radio", from_site_id: "s1", to_site_id: "p" },
    { id: "l2", kind: "radio", from_site_id: "p", to_site_id: "o" },
  ],
  assets: [],
} as unknown as NetworkDocument;

describe("layoutTopology", () => {
  const out = layoutTopology(doc);

  it("places every object in its layer", () => {
    const col = (id: string) => out.nodes.find((n) => n.id === id)?.column;
    expect(col("org")).toBe(0);
    expect(col("u")).toBe(0);
    expect(col("n")).toBe(1);
    expect(col("o")).toBe(2);
    expect(col("p")).toBe(2);
    expect(col("v")).toBe(1);
    expect(col("s1")).toBe(2);
    expect(col("i1")).toBe(3);
    expect(col("c1")).toBe(4);
  });

  it("never stacks two objects in the same slot", () => {
    const seen = new Set<string>();
    for (const n of out.nodes) {
      const key = `${n.column}:${n.row}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
  });

  it("only draws edges between objects that exist", () => {
    const ids = new Set(out.nodes.map((n) => n.id));
    for (const e of out.edges) {
      expect(ids.has(e.from)).toBe(true);
      expect(ids.has(e.to)).toBe(true);
    }
  });

  it("is deterministic for the same document", () => {
    expect(layoutTopology(doc)).toEqual(out);
  });

  it("draws the route station → post → office", () => {
    expect(out.edges.some((e) => e.kind === "linked" && e.from === "s1" && e.to === "p")).toBe(true);
    expect(out.edges.some((e) => e.kind === "linked" && e.from === "p" && e.to === "o")).toBe(true);
  });

  it("orders places office, post, station and leaves rooms to the floor plan", () => {
    const places = out.nodes.filter((n) => n.column === 2).sort((a, b) => a.row - b.row).map((n) => n.id);
    expect(places).toEqual(["o", "p", "s1", "s2"]);
  });
});

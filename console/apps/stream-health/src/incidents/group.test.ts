import { describe, expect, it } from "vitest";
import type { TrackedIncident } from "@openkaldera/sdk";
import { groupIncidents, stationOf } from "./group";

const inc = (id: string, layer: string, reason: string, opened = "2026-11-28T04:00:00Z", kind = "channel"): TrackedIncident => ({
  key: `${kind}/${id}`,
  root: { id, kind, layer },
  reason,
  evidence: [],
  impacted: [],
  owner: "",
  opened_at: opened,
  last_seen: opened,
  resolved_at: null,
});

describe("groupIncidents", () => {
  const dead = "sensor disconnected";
  const open = [
    inc("FDSN:XX_ST02_00_H_H_Z", "field-infrastructure", dead, "2026-11-28T04:10:00Z"),
    inc("FDSN:XX_ST01_00_H_H_E", "field-infrastructure", dead),
    inc("FDSN:XX_ST01_00_H_H_Z", "field-infrastructure", dead, "2026-11-28T03:00:00Z"),
    inc("seedlink", "applications", "down", "2026-11-28T05:00:00Z", "service"),
    inc("XX.GW1", "connectivity", "uplink lost", "2026-11-28T05:00:00Z", "gateway"),
  ];

  it("gathers one group per layer and reason, lowest layer first", () => {
    const g = groupIncidents(open);
    expect(g.map((x) => [x.layer, x.incidents.length])).toEqual([
      ["field-infrastructure", 3],
      ["connectivity", 1],
      ["applications", 1],
    ]);
    expect(g[0]!.oldest).toBe("2026-11-28T03:00:00Z");
    expect(g[0]!.stations).toEqual([
      { station: "ST01", count: 2 },
      { station: "ST02", count: 1 },
    ]);
    expect(g[0]!.incidents.map((i) => i.root.id)).toEqual(["FDSN:XX_ST01_00_H_H_E", "FDSN:XX_ST01_00_H_H_Z", "FDSN:XX_ST02_00_H_H_Z"]);
  });

  it("filters by layer", () => {
    expect(groupIncidents(open, "connectivity").map((x) => x.reason)).toEqual(["uplink lost"]);
    expect(groupIncidents(open, "streams")).toEqual([]);
  });

  it("names the station of a SID, else the resource", () => {
    expect(stationOf(open[0]!)).toBe("ST02");
    expect(stationOf(open[3]!)).toBe("seedlink");
  });
});

import { describe, expect, it } from "vitest";
import { healthReportSchema, incidentsByLayer, toColumns } from "./waveforms";

describe("health", () => {
  const sample = {
    at: "2026-11-28T00:00:00Z",
    healthy: false,
    incidents_by_layer: { connectivity: 1, "data-services": 1 },
    incidents: [],
    open: [
      { key: "service/wavearchive", owner: "platform", opened_at: "2026-11-27T23:50:00Z", last_seen: "2026-11-28T00:00:00Z", root: { id: "wavearchive", kind: "service", layer: "data-services" }, reason: "down", evidence: [], impacted: [] },
      { key: "post/site-pos-alpha", owner: "network", opened_at: "2026-11-27T23:00:00Z", last_seen: "2026-11-28T00:00:00Z", root: { id: "site-pos-alpha", kind: "post", layer: "connectivity" }, reason: "every station behind the post is silent", evidence: ["ST01 silent", "ST04 silent"], impacted: [{ id: "ST01", kind: "station", layer: "field-infrastructure" }] },
    ],
    streams: [{ sid: "FDSN:XX_ST01_00_H_H_Z", gateway_last_end: "2026-11-27T23:00:00Z", stops_at: "gateway", root_cause: "post/site-pos-alpha" }],
  };
  it("parses the contract, with absent lists as empty", () => {
    const h = healthReportSchema.parse({ ...sample, incidents: null });
    expect(h.incidents).toEqual([]);
    expect(h.streams[0]!.stops_at).toBe("gateway");
    expect(h.open[1]!.evidence).toHaveLength(2);
  });
  it("groups open incidents by layer, lowest first", () => {
    const groups = incidentsByLayer(healthReportSchema.parse(sample).open);
    expect(groups.map((g) => g.layer)).toEqual(["connectivity", "data-services"]);
  });
});

describe("toColumns", () => {
  it("converts points to typed columns and gaps to seconds", () => {
    const c = toColumns({
      sid: "s", kind: "waveform", sample_rate: 100, start: "", end: "", decimated: true,
      points: [{ t: "2026-11-28T00:00:00Z", min: -1, max: 2 }, { t: "2026-11-28T00:00:01Z", min: 0, max: 3 }],
      gaps: [{ start: "2026-11-28T00:00:01Z", end: "2026-11-28T00:00:05Z" }],
    });
    expect(Array.from(c.t)).toEqual([1795824000, 1795824001]);
    expect(Array.from(c.max)).toEqual([2, 3]);
    expect(c.gaps[0]).toEqual({ start: 1795824001, end: 1795824005 });
  });
});

describe("parseStationSites", () => {
  it("reads Site/Name per NET.STA from StationXML", async () => {
    const { parseStationSites } = await import("./waveforms");
    const xml = `<?xml version="1.0"?><FDSNStationXML xmlns="http://www.fdsn.org/xml/station/1"><Network code="XX"><Station code="ST01"><Site><Name>Dev station 1</Name></Site></Station><Station code="GWA"><Site><Name>Gateway A canary</Name></Site></Station></Network></FDSNStationXML>`;
    expect([...parseStationSites(xml)]).toEqual([["XX.ST01", "Dev station 1"], ["XX.GWA", "Gateway A canary"]]);
  });
});

describe("qc", () => {
  it("parses NDJSON minutes, skipping bad lines, and orders flags fault > warning > info", async () => {
    const { parseMinutes, sortFlags, worstSeverity } = await import("./qc");
    const text = '{"sid":"a","minute":"2026-11-28T00:01:00Z","expected":6000,"samples":5990,"rms":12}\n{bad\n{"sid":"a","minute":"2026-11-28T00:00:00Z","expected":6000,"samples":6000,"rms":10}\n';
    expect(parseMinutes(text).map((m) => m.samples)).toEqual([6000, 5990]);
    const flags = [
      { kind: "noise-high", severity: "info", since: "2026-11-28T00:00:00Z" },
      { kind: "flatline", severity: "fault", since: "2026-11-28T00:05:00Z" },
      { kind: "latency", severity: "warning", since: "2026-11-28T00:01:00Z" },
    ];
    expect(sortFlags(flags).map((f) => f.kind)).toEqual(["flatline", "latency", "noise-high"]);
    expect(worstSeverity(flags)).toBe("fault");
    expect(worstSeverity([{ severity: "info" }])).toBe("info");
    expect(worstSeverity([])).toBeNull();
  });
});

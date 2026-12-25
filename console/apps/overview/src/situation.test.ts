import { describe, expect, it } from "vitest";
import type { HealthReport, TrackedIncident } from "@openkaldera/sdk";
import type { NetworkDocument } from "@openkaldera/registry";
import { incidentSpans, layerStates, lowestFault, siteStates, stationStates, streamState, verdict } from "./situation";

const NOW = Date.parse("2026-11-28T00:10:00Z");
const iso = (s: number) => new Date(NOW - s * 1000).toISOString();
const st = (sta: string, cha: string, archiveAgo: number | null, stops?: "gateway" | "ingest" | "archive", loc = "00") => ({
  sid: `FDSN:XX_${sta}_${loc}_${cha.split("").join("_")}`,
  gateway_last_end: archiveAgo === null ? null : iso(archiveAgo),
  ingest_last_end: archiveAgo === null ? null : iso(archiveAgo),
  archive_last_end: archiveAgo === null ? null : iso(archiveAgo),
  stops_at: stops ?? null,
  root_cause: stops ? "post/site-pos-alpha" : null,
  quality: [] as { kind: string; severity: string; since: string; detail: string }[],
});
const incident = (layer: string, id: string, openedAgo: number, resolvedAgo?: number): TrackedIncident => ({
  key: `post/${id}`,
  owner: "network",
  opened_at: iso(openedAgo),
  last_seen: iso(1),
  resolved_at: resolvedAgo === undefined ? null : iso(resolvedAgo),
  root: { id, kind: "post", layer },
  reason: "every station behind the post is silent",
  evidence: [],
  impacted: [],
});
const report = (streams: ReturnType<typeof st>[], open: TrackedIncident[] = []): HealthReport => ({
  at: iso(0),
  healthy: open.length === 0,
  incidents_by_layer: {},
  incidents: [],
  open,
  streams,
});

describe("stream and station states", () => {
  it("is stopped when the health service says the stream stops at a hop, otherwise ages by its archive data", () => {
    expect(streamState(st("ST01", "HHZ", 2), NOW)).toBe("ok");
    expect(streamState(st("ST01", "HHZ", 60), NOW)).toBe("late");
    expect(streamState(st("ST01", "HHZ", 2, "archive"), NOW)).toBe("stopped");
    expect(streamState(st("ST01", "HHZ", null), NOW)).toBe("unknown");
  });
  it("takes each station's worst stream, ignoring derived (RSAM, spectral) and log streams", () => {
    const m = stationStates(report([st("ST01", "HHZ", 2), st("ST01", "HHN", 300), st("ST01", "UXZ", 9999, undefined, "RS"), st("ST01", "UXA", 9999, undefined, "SS"), st("ST02", "HHZ", 1), st("ST02", "LOG", 9999, undefined, "")]), NOW);
    expect(m.get("XX.ST01")).toMatchObject({ status: "stopped", streams: 2, age: 2 });
    expect(m.get("XX.ST02")).toMatchObject({ status: "ok", streams: 1 });
  });
});

describe("layers", () => {
  it("marks the layer an incident is rooted in, and names the lowest one", () => {
    const r = report([], [incident("data-services", "wavearchive", 60), incident("connectivity", "site-pos-alpha", 120)]);
    expect(layerStates(r).map((l) => [l.layer, l.open])).toEqual([
      ["field-infrastructure", 0],
      ["connectivity", 1],
      ["acquisition", 0],
      ["streams", 0],
      ["data-services", 1],
      ["applications", 0],
    ]);
    expect(lowestFault(r)).toBe("connectivity");
    expect(lowestFault(report([]))).toBeNull();
  });
});

describe("sites", () => {
  const doc = {
    sites: [
      { id: "office", kind: "office" },
      { id: "post-a", kind: "post" },
      { id: "post-b", kind: "post" },
      { id: "s1", kind: "station", network_code: "XX", code: "ST01" },
      { id: "s2", kind: "station", network_code: "XX", code: "ST02" },
      { id: "s3", kind: "station", network_code: "XX", code: "ST03" },
      { id: "s9", kind: "station", network_code: "XX", code: "ST09", planned_only: true },
    ],
    links: [
      { from_site_id: "s1", to_site_id: "post-a" },
      { from_site_id: "s2", to_site_id: "post-a" },
      { from_site_id: "s3", to_site_id: "post-b" },
      { from_site_id: "post-a", to_site_id: "office" },
      { from_site_id: "post-b", to_site_id: "post-a" },
    ],
  } as unknown as NetworkDocument;
  it("colours a post by the worst station behind it, through relays, and leaves planned stations out", () => {
    const r = report([st("ST01", "HHZ", 1), st("ST02", "HHZ", 1), st("ST03", "HHZ", 500)]);
    const m = siteStates(doc, stationStates(r, NOW), r);
    expect(m.get("post-b")!.status).toBe("stopped");
    expect(m.get("post-a")!.status).toBe("stopped"); // ST03 relays through post-b then post-a
    expect(m.get("s1")!.status).toBe("ok");
    expect(m.has("s9")).toBe(false);
    expect(m.get("office")!.status).toBe("ok");
  });
  it("marks a station with no stream unknown, and the office stopped on a platform incident", () => {
    const r = report([st("ST01", "HHZ", 1)], [incident("acquisition", "gw-dev-a", 30)]);
    const m = siteStates(doc, stationStates(r, NOW), r);
    expect(m.get("s2")!.status).toBe("unknown");
    expect(m.get("office")!.status).toBe("stopped");
  });
});

describe("verdict", () => {
  it("is blind when any station has no current data, late when only late or incidents", () => {
    expect(verdict(report([st("ST01", "HHZ", 1)]), stationStates(report([st("ST01", "HHZ", 1)]), NOW))).toMatchObject({ status: "ok", blind: 0 });
    const blind = report([st("ST01", "HHZ", 1), st("ST02", "HHZ", 1, "gateway")], [incident("connectivity", "p", 9)]);
    expect(verdict(blind, stationStates(blind, NOW))).toMatchObject({ status: "stopped", stations: 2, blind: 1, open: 1, lowest: "connectivity" });
    const late = report([st("ST01", "HHZ", 45)]);
    expect(verdict(late, stationStates(late, NOW)).status).toBe("late");
    expect(verdict(report([]), new Map()).status).toBe("unknown");
  });
});

describe("incident spans", () => {
  it("keeps open incidents and those resolved in the last 24 h, newest first", () => {
    const spans = incidentSpans([incident("connectivity", "a", 600)], [incident("acquisition", "b", 7200, 3600), incident("acquisition", "c", 200_000, 100_000)], NOW);
    expect(spans.map((s) => [s.incident.root.id, s.open, s.end === null])).toEqual([
      ["a", true, true],
      ["b", false, false],
    ]);
  });
});

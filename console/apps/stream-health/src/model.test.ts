import { describe, expect, it } from "vitest";
import type { HealthReport, StreamHealth, TrackedIncident } from "@openkaldera/sdk";
import { flagCounts, flagNote, hopParts, ladder, matrixOf, streamFlags, streamStatus, verdict } from "./model";

const AT = Date.parse("2026-11-28T00:10:00Z");
const iso = (s: number) => new Date(AT - s * 1000).toISOString();
const stream = (sid: string, g: number | null, i: number | null, a: number | null, stops?: "gateway" | "ingest" | "archive"): StreamHealth => ({
  sid,
  gateway_last_end: g === null ? null : iso(g),
  ingest_last_end: i === null ? null : iso(i),
  archive_last_end: a === null ? null : iso(a),
  stops_at: stops ?? null,
  root_cause: stops ? "service/wavearchive" : null,
  quality: [],
});
const incident = (layer: string, id: string, ago: number): TrackedIncident => ({
  key: `service/${id}`,
  owner: "platform",
  opened_at: iso(ago),
  last_seen: iso(1),
  resolved_at: null,
  root: { id, kind: "service", layer },
  reason: "not responding",
  evidence: [],
  impacted: [],
});
const report = (streams: StreamHealth[], open: TrackedIncident[] = []): HealthReport => ({ at: iso(0), healthy: open.length === 0, incidents_by_layer: {}, incidents: [], open, streams });

describe("hops", () => {
  it("marks the hop where a stream stops, greys the hops after it, and ages the hops before it", () => {
    const s = stream("FDSN:XX_ST01_00_H_H_Z", 2, 3, 400, "archive");
    expect(hopParts(s, AT).map((p) => [p.hop, p.status])).toEqual([["gateway", "ok"], ["ingest", "ok"], ["archive", "stopped"]]);
    const g = stream("FDSN:XX_ST01_00_H_H_Z", 500, 500, 500, "gateway");
    expect(hopParts(g, AT).map((p) => p.status)).toEqual(["stopped", "unknown", "unknown"]);
    expect(streamStatus(g, AT)).toBe("stopped");
  });
  it("ages a stream that does not stop by its slowest hop, and a hop with no data is unknown", () => {
    expect(streamStatus(stream("FDSN:XX_ST01_00_H_H_Z", 1, 2, 45), AT)).toBe("late");
    expect(hopParts(stream("FDSN:XX_ST01_00_H_H_Z", 1, null, null), AT).map((p) => p.status)).toEqual(["ok", "unknown", "unknown"]);
  });
});

describe("matrix", () => {
  it("groups streams by station and LOC.CHA, verticals first", () => {
    const m = matrixOf(report([stream("FDSN:XX_ST02_00_H_H_N", 1, 1, 1), stream("FDSN:XX_ST01_00_H_H_Z", 1, 1, 1), stream("FDSN:XX_ST01_RS_U_X_Z", 1, 1, 1), stream("FDSN:XX_ST01__L_O_G", 1, 1, 1)]));
    expect(m.rows.map((r) => r.key)).toEqual(["XX.ST01", "XX.ST02"]);
    expect(m.columns).toEqual(["00.HHZ", "RS.UXZ", "00.HHN", "LOG"]);
    expect(m.cells.get("XX.ST01|00.HHZ")?.sid).toBe("FDSN:XX_ST01_00_H_H_Z");
  });
});

describe("ladder and verdict", () => {
  it("lists every layer bottom up with its incidents, and counts where streams stop", () => {
    const r = report(
      [stream("FDSN:XX_ST01_00_H_H_Z", 1, 1, 500, "archive"), stream("FDSN:XX_ST02_00_H_H_Z", 1, 1, 1), stream("FDSN:XX_ST03_00_H_H_Z", 1, 1, 50)],
      [incident("data-services", "wavearchive", 300)],
    );
    expect(ladder(r).map((x) => [x.layer, x.incidents.length])).toEqual([
      ["field-infrastructure", 0],
      ["connectivity", 0],
      ["acquisition", 0],
      ["streams", 0],
      ["data-services", 1],
      ["applications", 0],
    ]);
    expect(verdict(r, AT)).toMatchObject({ status: "stopped", total: 3, arriving: 2, stopped: 1, late: 1, byHop: { gateway: 0, ingest: 0, archive: 1 }, lowest: "data-services" });
    expect(verdict(report([stream("FDSN:XX_ST01_00_H_H_Z", 1, 1, 2)]), AT).status).toBe("ok");
    expect(verdict(report([]), AT).status).toBe("unknown");
  });
});

describe("quality flags", () => {
  const f = (kind: string, severity: string, ago: number) => ({ kind, severity, since: iso(ago), detail: "" });
  it("joins the health report's quality with QC's flags, each kind once, faults first", () => {
    const s = { ...stream("FDSN:XX_ST01_00_H_H_Z", 2, 2, 3), quality: [f("latency", "warning", 300), f("noise-high", "info", 60)] };
    const qc = { streams: [{ sid: s.sid, flags: [f("flatline", "fault", 1200), f("latency", "warning", 400)] }], gps: [], soh: [], limits: null };
    const flags = streamFlags(s, qc);
    expect(flags.map((x) => x.kind)).toEqual(["flatline", "latency", "noise-high"]);
    expect(flags[1]!.since).toBe(iso(400));
    expect(flagNote(flags)).toBe("fault");
    expect(flagNote([])).toBeNull();
    const r = report([s, { ...stream("FDSN:XX_ST02_00_H_H_Z", 2, 2, 3), quality: [f("noise-high", "info", 5)] }, stream("FDSN:XX_ST03_00_H_H_Z", 2, 2, 3)]);
    expect(flagCounts(r, qc)).toEqual({ fault: 1, warning: 0, info: 1 });
  });
});

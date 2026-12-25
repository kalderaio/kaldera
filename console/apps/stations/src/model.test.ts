import { describe, expect, it } from "vitest";
import type { HealthReport, StationRow, StreamHealth } from "@openkaldera/sdk";
import type { NetworkDocument } from "@openkaldera/registry";
import { appendSample, batteryState, countdown, remoteLive, fullLogsLeft, hourCells, hourWindow, missingRuns, downsample, heartbeatState, massComponents, massState, segments, stationViews, verdict, type Sample } from "./model";

const NOW = Date.parse("2026-11-28T00:10:00Z");
const iso = (s: number) => new Date(NOW - s * 1000).toISOString();
const agent = (id: string, seenAgo: number, status: StationRow["status"] = "online", pending = 0): StationRow => ({
  station_id: id,
  name: "",
  status,
  last_seen: status === "never_seen" ? "0001-01-01T00:00:00Z" : iso(seenAgo),
  pending_bytes: pending,
  agent_version: "0.1.0",
  desired_version: 1,
  channels: [],
  sample_interval_ms: 500,
});
const stream = (sta: string, cha: string, ago: number, stops?: "gateway"): StreamHealth => ({ sid: `FDSN:XX_${sta}_00_${cha.split("").join("_")}`, gateway_last_end: iso(ago), ingest_last_end: iso(ago), archive_last_end: iso(ago), stops_at: stops ?? null, root_cause: null, quality: [] });
const report = (streams: StreamHealth[]): HealthReport => ({ at: iso(0), healthy: true, incidents_by_layer: {}, incidents: [], open: [], streams });
const doc = {
  sites: [
    { id: "s1", kind: "station", code: "ST01", network_code: "XX" },
    { id: "s3", kind: "station", code: "ST03", network_code: "XX" },
    { id: "s9", kind: "station", code: "ST09", network_code: "XX", planned_only: true },
    { id: "p", kind: "post" },
  ],
} as unknown as NetworkDocument;

describe("heartbeat", () => {
  it("is unknown when never connected, and ages at the heartbeat thresholds", () => {
    expect(heartbeatState(agent("ST02", 0, "never_seen"), NOW)).toBe("unknown");
    expect(heartbeatState(agent("ST01", 5), NOW)).toBe("ok");
    expect(heartbeatState(agent("ST01", 120), NOW)).toBe("late");
    expect(heartbeatState(agent("ST01", 900, "offline"), NOW)).toBe("stopped");
  });
});

describe("station views", () => {
  it("joins registry, agents and health by station code, and leaves planned stations out", () => {
    const v = stationViews(doc, [agent("ST01", 3, "online", 2048), agent("ST02", 0, "never_seen")], report([stream("ST01", "HHZ", 2), stream("ST03", "HHZ", 600, "gateway")]), NOW);
    expect(v.map((x) => [x.code, x.agentState, x.dataState, x.state])).toEqual([
      ["ST01", "ok", "ok", "ok"],
      ["ST02", "unknown", null, "unknown"],
      ["ST03", null, "stopped", "stopped"],
    ]);
    expect(v[0]!.site?.id).toBe("s1");
    expect(v[0]!.dataAge).toBe(2);
  });
  it("gives a verdict: stopped stations are loud, never-connected agents are not", () => {
    const ok = stationViews(doc, [agent("ST01", 3)], report([stream("ST01", "HHZ", 2), stream("ST03", "HHZ", 2)]), NOW);
    expect(verdict(ok)).toMatchObject({ status: "ok", total: 2, sending: 2, agents: 1, agentsUp: 1 });
    const bad = stationViews(doc, [agent("ST01", 3, "online", 500)], report([stream("ST01", "HHZ", 2), stream("ST03", "HHZ", 600, "gateway")]), NOW);
    expect(verdict(bad)).toMatchObject({ status: "stopped", sending: 1, backlog: 500 });
    expect(verdict([]).status).toBe("unknown");
  });
  it("judges a station by what is known: an agent that never connected does not hide its streaming data", () => {
    const v = stationViews(doc, [agent("ST03", 0, "never_seen")], report([stream("ST03", "HHZ", 2)]), NOW);
    const st03 = v.find((x) => x.code === "ST03")!;
    expect([st03.agentState, st03.dataState, st03.state]).toEqual(["unknown", "ok", "ok"]);
  });
});

describe("quality and links", () => {
  it("raises a station to stopped on a QC fault and late on a warning, but never on information", () => {
    const qc = {
      streams: [
        { sid: "FDSN:XX_ST01_00_H_H_Z", last: null, baseline_rms: 10, latency_p95: 1, flags: [{ kind: "noise-high", severity: "info", since: iso(60), detail: "RMS 7× baseline" }] },
        { sid: "FDSN:XX_ST03_00_H_H_Z", last: null, baseline_rms: 10, latency_p95: 1, flags: [{ kind: "flatline", severity: "fault", since: iso(600), detail: "" }, { kind: "latency", severity: "warning", since: iso(60), detail: "" }] },
      ],
      gps: [{ station: "XX_ST03", locked: false, since: iso(900), text: "GPS unlocked" }],
      soh: [],
      limits: null,
    };
    const v = stationViews(doc, [], report([stream("ST01", "HHZ", 2), stream("ST03", "HHZ", 2)]), NOW, qc);
    expect(v.map((x) => [x.code, x.qualityState, x.state])).toEqual([["ST01", "ok", "ok"], ["ST03", "stopped", "stopped"]]);
    expect(v[1]!.flags.map((f) => f.kind)).toEqual(["flatline", "latency"]);
    expect(v[1]!.gps?.locked).toBe(false);
  });
  it("names the failed radio link a station is behind", () => {
    const r = report([stream("ST01", "HHZ", 600, "gateway")]);
    r.open = [{ key: "link/alpha-st01", owner: "network", opened_at: iso(300), last_seen: iso(1), resolved_at: null, root: { id: "link-st01", kind: "link", layer: "connectivity" }, reason: "probe loss 100%", evidence: [], impacted: [{ id: "ST01", kind: "station", layer: "field-infrastructure" }] }];
    const v = stationViews(doc, [], r, NOW);
    expect(v[0]!.link?.root.id).toBe("link-st01");
    expect(v[1]!.link).toBeNull();
  });
});

describe("session history", () => {
  it("keeps 30 minutes of samples, ignores repeats, and merges equal states into segments", () => {
    let h: Sample[] = [];
    const add = (s: number, state: Sample["state"]) => (h = appendSample(h, { at: NOW + s * 1000, state, pending: s }));
    add(0, "ok");
    add(5, "ok");
    add(5, "ok");
    add(10, "late");
    add(15, "ok");
    expect(h).toHaveLength(4);
    expect(segments(h, NOW + 20_000).map((x) => [x.state, x.start - NOW, x.end === null ? null : x.end - NOW])).toEqual([
      ["ok", 0, 10_000],
      ["late", 10_000, 15_000],
      ["ok", 15_000, null],
    ]);
    add(40 * 60, "ok");
    expect(h).toHaveLength(1);
  });
});

describe("state of health", () => {
  const soh = (station: string, battery: number | null, flags: { kind: string; severity: string }[] = []) => ({
    station: `XX_${station}`,
    at: iso(10),
    battery_v: battery,
    temperature_c: 28,
    mass_position_pct: { Z: -4, N: 0, E: 2 },
    flags: flags.map((f) => ({ ...f, since: iso(60), detail: "" })),
  });
  it("takes the battery state from QC's flag only, and judges mass positions only against QC's limit", () => {
    const flag = (severity: string) => [{ kind: "battery-low", severity, since: iso(60), detail: "" }];
    expect(batteryState({ battery_v: 11.3, flags: flag("fault") })).toBe("stopped");
    expect(batteryState({ battery_v: 11.9, flags: flag("warning") })).toBe("late");
    // No flag, no judgement of the voltage here: QC owns the limits.
    expect(batteryState({ battery_v: 11.0, flags: [] })).toBe("ok");
    expect(batteryState({ battery_v: null, flags: [] })).toBe("unknown");
    expect([10, -49, 51, -80].map((p) => massState(p, 50))).toEqual(["ok", "ok", "late", "late"]);
    expect(massState(80, null)).toBeNull();
    expect(massComponents({ E: 1, Z: 2, N: 3 }).map((m) => m.component)).toEqual(["Z", "N", "E"]);
  });
  it("makes a battery fault a station that needs action, even with data flowing", () => {
    const qc = { streams: [], gps: [], soh: [soh("ST01", 11.3, [{ kind: "battery-low", severity: "fault" }]), soh("ST03", 12.6)], limits: null };
    const v = stationViews(doc, [], report([stream("ST01", "HHZ", 2), stream("ST03", "HHZ", 2)]), NOW, qc);
    const st01 = v.find((x) => x.code === "ST01")!;
    expect(st01.sohState).toBe("stopped");
    expect(st01.state).toBe("stopped");
    expect(st01.sohFlags[0]!.kind).toBe("battery-low");
    expect(v.find((x) => x.code === "ST03")!.state).toBe("ok");
    // A low voltage without a QC flag is not judged here: one source of truth for the limits.
    expect(stationViews(doc, [], report([]), NOW, { streams: [], gps: [], soh: [soh("ST01", 11.0)], limits: null }).find((x) => x.code === "ST01")!.sohState).toBe("ok");
  });
  it("draws long histories as bucket means", () => {
    const s = Array.from({ length: 1000 }, (_, i) => ({ at: i, battery_v: i % 2 ? 13 : 12, temperature_c: null, mass: {} }));
    const d = downsample(s, (x) => x.battery_v, 100);
    expect(d).toHaveLength(100);
    expect(d[0]).toBeCloseTo(12.5);
    expect(downsample(s, (x) => x.temperature_c, 100).every((x) => x === null)).toBe(true);
  });
});

describe("segment files", () => {
  it("covers the last complete hours, and marks the hours the API lists as missing", () => {
    const now = Date.parse("2026-11-27T22:43:00Z");
    const w = hourWindow(now, 4);
    expect(w).toEqual({ from: "2026-11-27T18:00:00.000Z", to: "2026-11-27T22:00:00.000Z" });
    const cells = hourCells(w.from, w.to, ["2026-11-27T18:00:00Z", "2026-11-27T19:00:00.000Z"]);
    expect(cells.map((c) => c.present)).toEqual([false, false, true, true]);
    expect(missingRuns(cells)).toEqual([{ start: Date.parse("2026-11-27T18:00:00Z"), end: Date.parse("2026-11-27T20:00:00Z"), hours: 2 }]);
    expect(missingRuns(hourCells(w.from, w.to, []))).toEqual([]);
  });
});

describe("full logs countdown", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  it("counts down only while the request runs", () => {
    expect(fullLogsLeft(null, now)).toBeNull();
    expect(fullLogsLeft({ until: "2026-11-29T11:59:59Z" }, now)).toBeNull();
    expect(fullLogsLeft({ until: "2026-11-29T12:15:00Z" }, now)).toBe(15 * 60_000);
  });
  it("shows minutes and seconds, and hours when there are any", () => {
    expect(countdown(245_000)).toBe("4:05");
    expect(countdown(999)).toBe("0:01");
    expect(countdown(3729_000)).toBe("1:02:09");
    expect(countdown(2 * 3600_000)).toBe("2:00:00");
  });
});

describe("remote access state", () => {
  const st = (state: "off" | "joining" | "connected" | "failed" | "refused", session_id = "ss-1") => ({ state, session_id, until: "", detail: "", host_key: "" });
  it("waits until the station reports the session", () => {
    expect(remoteLive("ss-1", null)).toBe("waiting");
    expect(remoteLive("ss-1", st("off", ""))).toBe("waiting");
    expect(remoteLive("ss-1", st("connected", "ss-0"))).toBe("waiting");
  });
  it("follows the station's state for the session", () => {
    expect(remoteLive("ss-1", st("joining"))).toBe("joining");
    expect(remoteLive("ss-1", st("connected"))).toBe("connected");
    expect(remoteLive("ss-1", st("failed"))).toBe("failed");
    expect(remoteLive("ss-1", st("refused"))).toBe("refused");
  });
});

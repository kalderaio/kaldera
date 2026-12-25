import { describe, expect, it } from "vitest";
import type { NetworkDocument } from "@openkaldera/registry";
import { networkDocSchema } from "@openkaldera/registry";
import fixtures from "../../../../src/test/fixtures/demo.json";
import type { Snapshot, Timeline } from "../api/schemas";
import { FALLBACK_NETWORK } from "../mock/fallback";
import { availability, conditionAt, diffConditions, stateAt, transitions } from "./asof";
import { areaByQuality, azimuthalGap, coverageCells, eventEffect, gridAround, quality } from "./coverage";
import { actBy, crossing, daily, fitLine, forecastSeries } from "./forecast";
import { buildGraph, gatewayId, hostId, powerId, upstreamOf } from "./graph";
import { channelsLost, propagate, singlePoints } from "./impact";

const DAY = 86_400_000;
const demo = networkDocSchema.parse((fixtures as Record<string, unknown>)["/api/registry/v1/network"]) as NetworkDocument;
const streams = (st: string) => ["Z", "N", "E"].map((c) => `FDSN:XX_${st}_00_H_H_${c}`);
const both = ["ST01", "ST02", "ST03", "ST04", "ST05", "ST06"];
const gateways = [
  { id: "gw-a", name: "", stations: both, streams: both.flatMap(streams) },
  { id: "gw-b", name: "", stations: both, streams: both.flatMap(streams) },
];

describe("dependency graph", () => {
  const g = buildGraph(demo, gateways);
  it("makes a node per station, place, link, power supply and gateway, with the station's channels", () => {
    const st = g.nodes.find((n) => n.id === "ST01")!;
    expect(st.kind).toBe("station");
    expect(st.channels).toEqual(streams("ST01").sort());
    expect(g.nodes.some((n) => n.id === "link-st01" && n.kind === "link")).toBe(true);
    expect(g.nodes.some((n) => n.id === powerId("site-pos-alpha") && n.kind === "power")).toBe(true);
    expect(g.nodes.filter((n) => n.kind === "gateway")).toHaveLength(2);
  });
  it("hangs links off the end nearer the office", () => {
    expect(g.edges).toContainEqual({ from: "ST01", to: "link-st01", role: "telemetry", group: "telemetry" });
    expect(g.edges).toContainEqual({ from: "link-st01", to: "site-pos-alpha", role: "relay", group: "relay" });
    expect(g.edges).toContainEqual({ from: "site-pos-alpha", to: "link-alpha", role: "uplink", group: "uplink" });
  });
  it("lists a station's whole chain upstream", () => {
    const up = upstreamOf(g, "ST04");
    expect(up).toEqual(expect.arrayContaining(["link-st04", "site-pos-alpha", "link-alpha", "site-kantor-main", powerId("site-kantor-main"), gatewayId("gw-a")]));
  });
});

describe("impact propagation", () => {
  const g = buildGraph(demo, gateways);
  it("takes down everything behind a failed post", () => {
    const fx = propagate(g, ["site-pos-alpha"]);
    expect(fx.get("ST01")).toEqual({ effect: "down", path: ["ST01", "link-st01", "site-pos-alpha"] });
    expect(fx.get("ST04")?.effect).toBe("down");
    expect(fx.get("ST03")).toBeUndefined();
    expect(channelsLost(g, fx)).toHaveLength(6);
  });
  it("only degrades what has an alternative", () => {
    const fx = propagate(g, [gatewayId("gw-a")]);
    expect(fx.get("ST01")).toEqual({ effect: "degraded", path: ["ST01", gatewayId("gw-a")] });
    expect([...fx.values()].some((e) => e.effect === "down" && e.path.length > 1)).toBe(false);
    const both = propagate(g, [gatewayId("gw-a"), gatewayId("gw-b")]);
    expect(g.nodes.filter((n) => n.kind === "station").every((s) => both.get(s.id)?.effect === "down")).toBe(true);
  });
  it("loses every station when the office loses power", () => {
    const fx = propagate(g, [powerId("site-kantor-main")]);
    expect(g.nodes.filter((n) => n.kind === "station").every((s) => fx.get(s.id)?.effect === "down")).toBe(true);
  });
  it("does not let a cycle hold itself down", () => {
    const cyc = { generated_at: "", nodes: ["a", "b", "c"].map((id) => ({ ...g.nodes[0]!, id })), edges: [{ from: "a", to: "b", role: "relay" as const, group: "x" }, { from: "b", to: "a", role: "relay" as const, group: "x" }, { from: "b", to: "c", role: "power" as const, group: "p" }] };
    expect(propagate(cyc, []).size).toBe(0);
    expect(propagate(cyc, ["c"]).get("a")?.effect).toBe("down");
  });
  it("finds the single points of failure, the biggest first", () => {
    const spof = singlePoints(g);
    expect(spof[0]!.stations).toBe(6);
    expect(spof.find((s) => s.id === gatewayId("gw-a"))).toBeUndefined();
    expect(spof.find((s) => s.id === "link-st03")?.stations).toBe(1);
  });
  it("treats acquisition hosts as alternatives and builds on any registry", () => {
    const withHosts = buildGraph({ ...demo, assets: [...demo.assets, { id: "pc", name: "", asset_tag: "PC", kind: "edge-computer", model: "", serial: "", lifecycle: "installed", site_id: "site-pos-alpha", placement: { kind: "local" }, os: "" }], acquisitions: [{ id: "a", name: "", display_name: "", instrument_ids: ["ins-st01-seis"], host_asset_id: "pc", method: "agent-driver", station_code: "", protocol: "tcp", endpoint: "", link_ids: [], output: "platform", output_detail: "", software: "", state: "managed", notes: "" }] }, gateways);
    expect(propagate(withHosts, [hostId("pc")]).get("ST01")?.effect).toBe("down");
    expect(buildGraph(FALLBACK_NETWORK, []).nodes.filter((n) => n.kind === "station")).toHaveLength(6);
  });
});

describe("as-of reconstruction", () => {
  const key = (at: string, c: "ok" | "down"): Snapshot => ({ at, live: false, nodes: [{ id: "ST01", condition: c, reasons: [], metrics: null, reported: null, desired: null }] });
  it("applies the changes after the keyframe up to the time, and none after", () => {
    const frames = [key("2026-01-01T00:00:00Z", "ok"), key("2026-01-02T00:00:00Z", "ok")];
    const changes = [
      { at: "2026-01-01T05:00:00Z", node_id: "ST01", condition: "down" as const, reasons: ["link-down"] },
      { at: "2026-01-02T03:00:00Z", node_id: "ST01", condition: "down" as const, reasons: ["power-out"] },
      { at: "2026-01-02T04:00:00Z", node_id: "ST01", condition: "ok" as const },
      { at: "2026-01-02T03:30:00Z", node_id: "ST02", metrics: { battery_v: 12.1 } },
    ];
    expect(stateAt(frames, changes, "2026-01-01T06:00:00Z").get("ST01")?.reasons).toEqual(["link-down"]);
    expect(stateAt(frames, changes, "2026-01-02T01:00:00Z").get("ST01")?.condition).toBe("ok");
    const mid = stateAt(frames, changes, "2026-01-02T03:45:00Z");
    expect(mid.get("ST01")).toMatchObject({ condition: "down", reasons: ["power-out"] });
    expect(mid.get("ST02")?.metrics?.battery_v).toBe(12.1);
    expect(stateAt(frames, changes, "2026-01-02T05:00:00Z").get("ST01")).toMatchObject({ condition: "ok", reasons: [] });
  });
  const tl: Timeline = { from: "2026-01-01T00:00:00Z", to: "2026-01-01T05:00:00Z", step_s: 3600, times: [0, 1, 2, 3, 4, 5].map((h) => `2026-01-01T0${h}:00:00.000Z`), nodes: { ST01: "ooxxdo", ST02: "oooooo" } };
  it("reads a timeline at any time and lists its transitions", () => {
    expect(conditionAt(tl, "ST01", Date.parse("2026-01-01T02:30:00Z"))).toBe("down");
    expect(conditionAt(tl, "ST01", Date.parse("2027-01-01T00:00:00Z"))).toBe("ok");
    expect(transitions(tl).map((t) => `${t.at.slice(11, 13)} ${t.from}>${t.to}`)).toEqual(["02 ok>down", "04 down>degraded", "05 degraded>ok"]);
    expect(availability("ooxx").down).toBe(0.5);
  });
  it("diffs two states", () => {
    expect(diffConditions(key("a", "ok").nodes, key("b", "down").nodes)).toEqual([{ id: "ST01", from: "ok", to: "down" }]);
  });
});

describe("coverage", () => {
  const ring = [0, 90, 180, 270].map((a) => ({ lon: 100 + 0.05 * Math.sin((a * Math.PI) / 180), lat: -7.5 + 0.05 * Math.cos((a * Math.PI) / 180) }));
  it("scores a cell by station count and azimuthal gap", () => {
    expect(azimuthalGap([0, 90, 180, 270])).toBe(90);
    expect(azimuthalGap([10])).toBe(360);
    expect(quality(4, 90)).toBe(3);
    expect(quality(4, 200)).toBe(2);
    expect(quality(2, 90)).toBe(1);
    expect(quality(0, 360)).toBe(0);
  });
  it("shrinks the located area when stations are lost", () => {
    const g = gridAround(ring, 6, 20);
    const before = areaByQuality(g, coverageCells(g, ring, 10));
    const after = areaByQuality(g, coverageCells(g, ring.slice(1), 10));
    expect(before.good).toBeGreaterThan(0);
    expect(after.good).toBe(0);
    expect(after.good + after.fair).toBeLessThan(before.good + before.fair);
  });
  it("judges an event by its picks, or by distance without them", () => {
    const st = new Map(ring.map((p, i) => [`S${i}`, p]));
    const picked = eventEffect({ id: "e", name: "", time: "", magnitude: 1, lon: 100, lat: -7.5, picked: ["S0", "S1", "S2", "S3"] }, st, new Set(["S1"]));
    expect(picked).toMatchObject({ basis: "picks", stations_before: 4, stations_after: 3, locatable_before: true, locatable_after: false, lost_stations: ["S1"] });
    expect(eventEffect({ id: "e", name: "", time: "", magnitude: 1, lon: 100, lat: -7.5, picked: [] }, st, new Set()).basis).toBe("estimated");
  });
});

describe("forecasts", () => {
  const now = Date.parse("2026-12-05T00:00:00Z");
  const series = Array.from({ length: 20 }, (_, i) => ({ t: now - (19 - i) * DAY, v: 12.5 - 0.02 * i }));
  it("fits a line and finds when it crosses a limit", () => {
    const f = fitLine(series)!;
    expect(f.slope * DAY).toBeCloseTo(-0.02, 6);
    expect(f.r2).toBeCloseTo(1, 6);
    const v0 = 12.5 - 0.02 * 19;
    expect((crossing(f, 12.0, "falling", now)! - now) / DAY).toBeCloseTo((v0 - 12.0) / 0.02, 3);
    expect(crossing(f, 13, "rising", now)).toBeNull();
    expect(crossing(f, 12.3, "falling", now)).toBe(now);
  });
  it("takes a nearly flat trend as never crossing, whatever date the arithmetic gives", () => {
    const flat = fitLine(series.map((p, i) => ({ ...p, v: 12.6 - i * 1e-9 })))!;
    expect(flat.slope).toBeLessThan(0);
    expect(crossing(flat, 12, "falling", now)).toBeNull();
  });
  it("projects with a band that widens and a confidence that falls with distance", () => {
    const noisy = series.map((p, i) => ({ ...p, v: p.v + (i % 2 ? 0.01 : -0.01) }));
    const r = forecastSeries(noisy, { warning: 12, fault: 11.5, direction: "falling", now, horizonDays: 30 })!;
    const near = r.projection[1]!;
    const far = r.projection[30]!;
    expect(far.hi - far.lo).toBeGreaterThan(near.hi - near.lo);
    expect(r.crossesWarning).not.toBeNull();
    expect(r.crossesFault! > r.crossesWarning!).toBe(true);
    expect(r.confidence).toBeGreaterThan(0.5);
    expect(r.confidence).toBeLessThanOrEqual(1);
  });
  it("takes the nightly minimum and acts a lead time before the crossing", () => {
    const hours = Array.from({ length: 48 }, (_, i) => ({ t: now + i * 3_600_000, v: i % 24 }));
    expect(daily(hours, "min").map((d) => d.v)).toEqual([0, 0]);
    expect(daily(hours, "max").map((d) => d.v)).toEqual([23, 23]);
    expect(actBy(now + 10 * DAY, now, 3)).toBe(now + 7 * DAY);
    expect(actBy(now + DAY, now, 3)).toBe(now);
  });
});

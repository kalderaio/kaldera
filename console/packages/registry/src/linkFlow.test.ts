import { describe, expect, it } from "vitest";
import type { GatewayReport } from "@openkaldera/sdk";
import { flowProblems, linkFlows, stationArrivals } from "./linkFlow";
import type { LinkProbe } from "./linkProbes";
import type { NetworkDocument } from "./schema";

const NOW = Date.parse("2026-11-28T00:10:00Z");
const ago = (s: number) => new Date(NOW - s * 1000).toISOString();
const station = (n: string) => ({ id: `s${n}`, kind: "station", code: `ST0${n}`, roles: [], planned_only: false });
const link = (id: string, from: string, to: string) => ({ id, kind: "radio", from_site_id: from, to_site_id: to });
const doc = {
  sites: [
    { id: "office", kind: "office", code: "", roles: ["operations-centre"], planned_only: false },
    { id: "post", kind: "post", code: "", roles: [], planned_only: false },
    station("1"),
    station("2"),
    { ...station("3"), planned_only: true },
  ],
  links: [link("l1", "s1", "post"), link("l2", "s2", "post"), link("l3", "s3", "post"), link("up", "post", "office")],
} as unknown as NetworkDocument;
const probe = (status: LinkProbe["status"], loss = 0): LinkProbe => ({ status, rttMs: 10, loss, since: null, gateways: ["g"], target: null });
const flows = (probes: Record<string, LinkProbe>, arrivals: Record<string, boolean>) => linkFlows(doc, new Map(Object.entries(probes)), new Map(Object.entries(arrivals)));
const kinds = (m: ReturnType<typeof flows>) => Object.fromEntries([...m].map(([id, f]) => [id, f.flow]));
const report = (sid: string, arrived: number, received = 2) =>
  ({ id: "g", online: true, received_at: ago(received), status: { streams: [{ sid, last_arrival: ago(arrived) }] } }) as unknown as GatewayReport;

describe("station arrivals", () => {
  it("counts a station's own reports or a stream at a gateway", () => {
    const m = stationArrivals([{ station_id: "ST01", status: "offline" }, { station_id: "ST02", status: "offline" }, { station_id: "ST03", status: "never_seen" }], [report("FDSN:XX_ST01_00_H_H_Z", 3)], NOW);
    expect([...m]).toEqual([["ST01", true], ["ST02", false]]);
  });

  it("sees a stream stop, and learns nothing from a gateway that stopped reporting", () => {
    expect(stationArrivals([], [report("FDSN:XX_ST01_00_H_H_Z", 60)], NOW).get("ST01")).toBe(false);
    expect(stationArrivals([], [report("FDSN:XX_ST01_00_H_H_Z", 60, 60)], NOW).has("ST01")).toBe(false);
  });
});

describe("link flows", () => {
  it("flow only while data arrives, not because a probe answers", () => {
    expect(kinds(flows({ l1: probe("ok"), up: probe("ok") }, {}))).toEqual({ l1: null, l2: null, l3: null, up: null });
    expect(kinds(flows({}, { ST01: true, ST02: false }))).toEqual({ l1: "flowing", l2: "silent", l3: null, up: "flowing" });
  });

  it("tell a broken link from a silent one, a lossy one and a failing probe", () => {
    const m = flows({ l1: probe("ok", 0.2), l2: probe("stopped"), up: probe("stopped") }, { ST01: true, ST02: false });
    expect(m.get("l1")).toMatchObject({ flow: "weak", reason: "loss" });
    expect(m.get("l2")).toMatchObject({ flow: "down", missing: ["ST02"] });
    expect(flows({ up: probe("stopped") }, { ST01: true }).get("up")).toMatchObject({ flow: "weak", reason: "probeOnly" });
  });

  it("list the shared cause once instead of every silent link behind it", () => {
    expect(flowProblems(flows({ up: probe("stopped") }, { ST01: false, ST02: false })).map((p) => p.id)).toEqual(["up"]);
    expect(flowProblems(flows({}, { ST01: true, ST02: false })).map((p) => p.id)).toEqual(["l2"]);
    expect(flowProblems(flows({}, { ST01: true, ST02: true }))).toEqual([]);
  });
});

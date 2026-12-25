import { describe, expect, it } from "vitest";
import type { GatewayReport } from "@openkaldera/sdk";
import { appendLinkSample, appendPoll, beginFromInput, beginToInput, coverage, fdsnSid, lossPercent, probeState, seedlinkProblem, sortLinks, splitCodes, gatewayState, groupCounters, isSid, mappingState, problems, streamKey, suggestSid, unmappedOf, validCodes, withoutStream, withStream, rates, sawRestart, topology, verdict, type Poll, type SourceStatus } from "./model";

const NOW = Date.parse("2026-11-28T00:10:00Z");
const iso = (secondsAgo: number) => new Date(NOW - secondsAgo * 1000).toISOString();
const source = (over: Partial<SourceStatus> = {}): SourceStatus => ({
  id: "scream",
  kind: "scream",
  addr: "10.0.0.5:1567",
  mapped_streams: 3,
  connected: true,
  since: iso(600),
  message: "",
  last_packet: iso(1),
  lag_seconds: 1,
  packets: 100,
  gaps: 0,
  lost: 0,
  name: "scream-office",
  last_seq: 100,
  pending_recovery: 0,
  server: "",
  stations: [],
  ...over,
});
const stream = (sid: string, arrivalAgo = 1, latency = 0.5) => ({ sid, records: 10, samples: 1000, last_end: iso(arrivalAgo + latency), last_arrival: iso(arrivalAgo), latency_seconds: latency });

function report(id: string, over: Partial<GatewayReport["status"]> = {}, online = true, receivedAgo = 2): GatewayReport {
  return {
    id,
    name: "",
    online,
    received_at: iso(receivedAgo),
    desired_version: "",
    status: {
      gateway_id: id,
      desired_version: "",
      sources: [source()],
      conditions: [
        { type: "PlatformReachable", status: true, reason: "", cause: "", layer: "", message: "", since: iso(600) },
        { type: "ScreamConnected", status: true, reason: "", cause: "", layer: "", message: "", since: iso(600) },
      ],
      counters: {},
      buffer_pending_bytes: 0,
      streams: [stream("FDSN:XX_ST01_00_H_H_Z"), stream("FDSN:XX_ST01_00_H_H_N"), stream("FDSN:XX_ST02_00_H_H_Z")],
      unmapped: [],
      status_text: {},
      links: [],
      ...over,
    },
  };
}
const down = (type: string, reason: string, layer: string) => ({ type, status: false, reason, cause: "acquisitionServers/10.0.0.5:1567", layer, message: "connection refused", since: iso(120) });

describe("gateway states", () => {
  it("is ok when reporting with every condition true; stopped when not reporting or Scream! is unreachable", () => {
    expect(gatewayState(report("a"), NOW)).toBe("ok");
    expect(gatewayState(report("a", {}, false, 120), NOW)).toBe("stopped");
    expect(gatewayState(report("a", {}, true, 45), NOW)).toBe("stopped"); // a report older than 30 s
    const noScream = report("a", { conditions: [down("ScreamConnected", "ConnectFailed", "acquisition")] });
    expect(gatewayState(noScream, NOW)).toBe("stopped");
  });
  it("is late (buffering, nothing lost) when the platform is unreachable or the backlog is large", () => {
    expect(gatewayState(report("a", { conditions: [down("PlatformReachable", "UploadFailed", "data-services")] }), NOW)).toBe("late");
    expect(gatewayState(report("a", { buffer_pending_bytes: 5_000_000 }), NOW)).toBe("late");
  });
});

describe("topology", () => {
  it("groups gateways under their Scream! server and puts the failed condition's reason and layer on the link", () => {
    const b = report("gw-b", {
      sources: [source({ connected: false, message: "connection reset" })],
      conditions: [down("ScreamConnected", "ConnectionLost", "acquisition"), { type: "PlatformReachable", status: true, reason: "", cause: "", layer: "", message: "", since: iso(1) }],
    });
    const other = report("gw-c", { sources: [source({ addr: "10.0.1.9:1567" })], buffer_pending_bytes: 2048 });
    const t = topology([report("gw-a"), b, other], NOW);
    expect(t.nodes.filter((n) => n.kind === "server").map((n) => n.detail)).toEqual(["10.0.0.5:1567", "10.0.1.9:1567"]);
    const bLink = t.links.find((l) => l.to === "gw:gw-b")!;
    expect(bLink).toMatchObject({ from: "server:10.0.0.5:1567", status: "stopped", note: { kind: "condition", reason: "ConnectionLost", layer: "acquisition" } });
    expect(t.links.find((l) => l.from === "gw:gw-c")!.note).toEqual({ kind: "backlog", bytes: 2048 });
    // The first server is still reachable through gw-a.
    expect(t.nodes.find((n) => n.id === "server:10.0.0.5:1567")!.status).toBe("ok");
  });
  it("shows pending recovery on the Scream! link", () => {
    const t = topology([report("gw-a", { sources: [source({ pending_recovery: 12 })] })], NOW);
    expect(t.links[0]).toMatchObject({ status: "late", note: { kind: "recovery", count: 12 } });
  });
  it("draws one server per source address of any kind, each link from its source's own health", () => {
    const sl = source({ id: "office-sl", kind: "seedlink", addr: "10.0.0.7:18000", name: "", last_seq: null, connected: false, message: "station refused", server: "SeedLink v3.1", stations: [{ station: "XX_SL01", seq: null, last_packet: null, refused: true }] });
    const r = report("gw-a", {
      sources: [source(), sl],
      conditions: [
        { type: "ScreamConnected", status: true, reason: "", cause: "", layer: "", message: "", since: iso(600) },
        { type: "PlatformReachable", status: true, reason: "", cause: "", layer: "", message: "", since: iso(600) },
        { ...down("SeedLinkConnected", "Refused", "acquisition"), cause: "acquisitionServers/10.0.0.7:18000" },
      ],
    });
    const t = topology([r, report("gw-b")], NOW);
    expect(t.nodes.filter((n) => n.kind === "server").map((n) => [n.detail, n.sourceKind, n.status])).toEqual([
      ["10.0.0.5:1567", "scream", "ok"],
      ["10.0.0.7:18000", "seedlink", "stopped"],
    ]);
    expect(t.links.find((l) => l.from === "server:10.0.0.7:18000")).toMatchObject({ to: "gw:gw-a", status: "stopped", note: { kind: "condition", reason: "Refused" } });
    expect(t.links.filter((l) => l.from === "server:10.0.0.5:1567").map((l) => l.status)).toEqual(["ok", "ok"]);
    expect(t.nodes.find((n) => n.id === "gw:gw-a")!.detail).toBe("10.0.0.5:1567, 10.0.0.7:18000");
    // A failed SeedLink source stops the gateway like a failed Scream! source, and is listed as a problem.
    expect(gatewayState(r, NOW)).toBe("stopped");
    expect(problems([r], NOW).map((p) => p.type)).toEqual(["SeedLinkConnected"]);
  });
});

describe("problems and verdict", () => {
  it("lists every false condition and every silent gateway; one healthy gateway keeps the verdict at late", () => {
    const rs = [report("gw-a"), report("gw-b", { conditions: [down("ScreamConnected", "ConnectFailed", "acquisition")] }, true)];
    expect(problems(rs, NOW).map((p) => [p.gatewayId, p.type, p.layer])).toEqual([["gw-b", "ScreamConnected", "acquisition"]]);
    expect(verdict(rs, NOW)).toMatchObject({ status: "late", online: 2, total: 2, readingFrom: 1, problems: 1 });
    expect(verdict([report("gw-a"), report("gw-b")], NOW)).toMatchObject({ status: "ok", readingFrom: 2, problems: 0 });
    expect(verdict([report("gw-a", {}, false, 300)], NOW).status).toBe("stopped");
    expect(verdict([], NOW).status).toBe("unknown");
  });
});

describe("coverage", () => {
  it("groups streams by station and channel, verticals first, with one part per gateway", () => {
    const c = coverage([report("gw-a"), report("gw-b")], NOW);
    expect(c.rows.map((r) => r.key)).toEqual(["XX.ST01", "XX.ST02"]);
    expect(c.columns).toEqual(["00.HHZ", "00.HHN"]);
    const cell = c.cells.get("XX.ST01|00.HHZ")!;
    expect(cell.parts.map((p) => [p.gatewayId, p.status])).toEqual([["gw-a", "ok"], ["gw-b", "ok"]]);
    expect(cell.code).toBe("XX.ST01.00.HHZ");
    expect(c.cells.get("XX.ST02|00.HHN")).toBeUndefined(); // ST02 has no N
  });
  it("shows at once when one gateway lacks a stream the other has, and classifies by data age", () => {
    const a = report("gw-a", { streams: [stream("FDSN:XX_ST01_00_H_H_Z", 1, -0.8), stream("FDSN:XX_ST02_00_H_H_Z", 20)] });
    const b = report("gw-b", { streams: [stream("FDSN:XX_ST01_00_H_H_Z", 45)] });
    const c = coverage([a, b], NOW);
    const st01 = c.cells.get("XX.ST01|00.HHZ")!;
    expect(st01.parts.map((p) => p.status)).toEqual(["ok", "stopped"]); // negative latency is fine; 45 s silent is stale
    expect(st01.status).toBe("ok"); // the archive has a good copy
    const st02 = c.cells.get("XX.ST02|00.HHZ")!;
    expect(st02.missingOn).toEqual(["gw-b"]);
    expect(st02.parts.map((p) => p.status)).toEqual(["late", "unknown"]);
  });
  it("measures stream age within the report, so a report polled late does not make streams late", () => {
    const r = report("gw-a", { streams: [{ ...stream("FDSN:XX_ST01_00_H_H_Z"), last_arrival: iso(9) }] }, true, 8);
    // Arrived 1 s before the report was taken; the report is 8 s old. Fresh, not 9 s late.
    expect(coverage([r], NOW).cells.get("XX.ST01|00.HHZ")!.parts[0]!.status).toBe("ok");
  });

  it("keeps each gateway's own canary out of the grid instead of flagging it missing elsewhere", () => {
    const a = report("gw-a", { streams: [stream("FDSN:XX_ST01_00_H_H_Z"), stream("FDSN:XX_GWA__L_Y_C", 8)] });
    const b = report("gw-b", { streams: [stream("FDSN:XX_ST01_00_H_H_Z"), stream("FDSN:XX_GWB__L_Y_C", 8)] });
    const c = coverage([a, b], NOW);
    expect(c.rows.map((r) => r.key)).toEqual(["XX.ST01"]);
    expect(c.perGateway.map((p) => [p.gatewayId, p.sid, p.status])).toEqual([["gw-a", "FDSN:XX_GWA__L_Y_C", "ok"], ["gw-b", "FDSN:XX_GWB__L_Y_C", "ok"]]);
    // A seismic stream on one gateway only is still a coverage gap.
    const c2 = coverage([a, report("gw-b", { streams: [] })], NOW);
    expect(c2.cells.get("XX.ST01|00.HHZ")!.missingOn).toEqual(["gw-b"]);
  });

  it("scales linearly with streams (150 → 1,500), and stays far inside a frame at 150", () => {
    const many = (id: string, n: number) =>
      report(id, { streams: Array.from({ length: n }, (_, i) => stream(`FDSN:XX_S${String(Math.floor(i / 3)).padStart(4, "0")}_00_H_H_${"ZNE"[i % 3]}`)) });
    const small = [many("gw-a", 150), many("gw-b", 150)];
    const large = [many("gw-a", 1500), many("gw-b", 1500)];
    const c = coverage(small, NOW);
    expect(c.rows).toHaveLength(50);
    expect(c.cells.size).toBe(150);
    expect(coverage(large, NOW).cells.size).toBe(1500);
    // Properties, not a tight wall-clock bound: 10× the streams costs about 10× the time (quadratic work would be
    // about 100×), and the real cost (well under 5 ms at 150) is far below the generous bound.
    const tSmall = Math.max(0.05, medianMs(() => coverage(small, NOW), 7));
    const tLarge = medianMs(() => coverage(large, NOW), 7);
    expect(tLarge / tSmall).toBeLessThan(40);
    expect(tSmall).toBeLessThan(500);
  });
});


/** Median wall-clock time of `runs` calls, in ms: one slow run on a loaded machine does not decide the result. */
function medianMs(fn: () => void, runs = 5): number {
  const times: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    fn();
    times.push(performance.now() - t0);
  }
  return times.sort((a, b) => a - b)[Math.floor(runs / 2)]!;
}

describe("rates from polls", () => {
  const poll = (s: number, counters: Record<string, number>): Poll => ({ at: NOW + s * 1000, counters });
  it("computes per-second rates from successive polls and ignores a repeated report", () => {
    let h: Poll[] = [];
    h = appendPoll(h, poll(0, { records_uploaded: 100 }));
    h = appendPoll(h, poll(5, { records_uploaded: 150 }));
    h = appendPoll(h, poll(5, { records_uploaded: 150 })); // same report polled twice
    h = appendPoll(h, poll(10, { records_uploaded: 250 }));
    expect(rates(h, "records_uploaded").map((r) => r.perSecond)).toEqual([10, 20]);
  });
  it("treats a counter going down as a restart: that interval counts the new value only", () => {
    const h = [poll(0, { records_uploaded: 9000, upload_failures: 3 }), poll(5, { records_uploaded: 40, upload_failures: 0 }), poll(10, { records_uploaded: 90, upload_failures: 0 })];
    expect(rates(h, "records_uploaded").map((r) => r.perSecond)).toEqual([8, 10]);
    expect(rates(h, "upload_failures").map((r) => r.perSecond)).toEqual([0, 0]);
    expect(sawRestart(h)).toBe(true);
  });
  it("does not treat a Scream! sequence reset as a restart", () => {
    const h = [poll(0, { records_uploaded: 10, sequence_resets: 1 }), poll(5, { records_uploaded: 20, sequence_resets: 2 })];
    expect(rates(h, "records_uploaded")[0]!.perSecond).toBe(2);
    expect(sawRestart(h)).toBe(false);
  });
  it("keeps only the last 15 minutes and returns null for an interval with no time or a missing counter", () => {
    let h: Poll[] = [];
    for (let s = 0; s <= 20 * 60; s += 60) h = appendPoll(h, poll(s, { records_uploaded: s }));
    expect((h[h.length - 1]!.at - h[0]!.at) / 60_000).toBe(15);
    expect(rates([poll(0, {}), poll(5, { records_uploaded: 1 })], "records_uploaded")[0]!.perSecond).toBeNull();
  });
});

describe("counters and mapping", () => {
  it("groups counters by meaning and keeps unknown ones under Other", () => {
    const g = groupCounters({ records_uploaded: 5, gaps_detected: 1, packets_live: 9, new_thing: 2 });
    expect(g.map((x) => [x.key, x.items.map(([k]) => k)])).toEqual([
      ["received", ["packets_live"]],
      ["upload", ["records_uploaded"]],
      ["integrity", ["gaps_detected"]],
      ["other", ["new_thing"]],
    ]);
  });
});

describe("stream mapping", () => {
  const mapped = [
    { system_id: "DL2401", stream_id: "ST01Z2", sid: "FDSN:XX_ST01_00_H_H_Z" },
    { system_id: "DL2401", stream_id: "ST0100", sid: "FDSN:XX_ST01__L_O_G" },
  ];
  it("suggests a SID from the streams mapped on the same digitiser", () => {
    expect(suggestSid("scream", mapped, { system_id: "DL2401", stream_id: "ST01N2" })).toBe("FDSN:XX_ST01_00_H_H_N");
    expect(suggestSid("scream", mapped, { system_id: "DL2401", stream_id: "ST01Z2" })).toBe("");
    expect(suggestSid("scream", [mapped[0]!], { system_id: "DL2401", stream_id: "ST0100" })).toBe("FDSN:XX_ST01__L_O_G");
    expect(suggestSid("scream", mapped, { system_id: "DL2499", stream_id: "XTRAZ2" })).toBe("");
  });
  it("adds, replaces and removes a stream, keeping the list sorted", () => {
    const added = withStream("scream", mapped, { system_id: "dl2400", stream_id: "st00z2", sid: " FDSN:XX_ST00_00_H_H_Z " });
    expect(added[0]).toEqual({ system_id: "DL2400", stream_id: "ST00Z2", sid: "FDSN:XX_ST00_00_H_H_Z" });
    expect(withStream("scream", added, { system_id: "DL2400", stream_id: "ST00Z2", sid: "FDSN:XX_ST00_10_H_H_Z" })).toHaveLength(3);
    expect(withoutStream("scream", added, "DL2400/ST00Z2")).toEqual(withStream("scream", mapped, mapped[0]!));
  });
  it("keys, maps and suggests SeedLink streams by their SEED codes", () => {
    const sl = [{ network: "XX", station: "SL01", location: "00", channel: "HHZ", sid: "FDSN:XX_SL01_00_H_H_Z" }];
    expect(streamKey("seedlink", sl[0]!)).toBe("XX.SL01.00.HHZ");
    expect(streamKey("scream", mapped[0]!)).toBe("DL2401/ST01Z2");
    expect(suggestSid("seedlink", sl, { network: "XX", station: "SL01", location: "00", channel: "HHN" })).toBe("FDSN:XX_SL01_00_H_H_N");
    expect(suggestSid("seedlink", sl, { network: "XX", station: "SL01", location: "", channel: "HHZ" })).toBe("FDSN:XX_SL01__H_H_Z");
    expect(fdsnSid({ network: "XX", station: "SL01", location: "", channel: "HZ" })).toBe("");
    // A "--" location is blank; codes are uppercased; only the SeedLink codes are kept.
    const added = withStream("seedlink", sl, { network: "xx", station: "sl02", location: "--", channel: "ehz", system_id: "", sid: "FDSN:XX_SL02__E_H_Z" });
    expect(added.map((x) => streamKey("seedlink", x))).toEqual(["XX.SL01.00.HHZ", "XX.SL02..EHZ"]);
    expect(added[1]).toEqual({ network: "XX", station: "SL02", location: "", channel: "EHZ", sid: "FDSN:XX_SL02__E_H_Z" });
    expect(withoutStream("seedlink", added, "XX.SL01.00.HHZ")).toEqual([added[1]]);
    expect(validCodes("seedlink", { network: "XX", station: "SL01", location: "", channel: "HHZ" })).toBe(true);
    expect(validCodes("seedlink", { network: "XXX", station: "SL01", location: "0", channel: "HHZ" })).toBe(false);
    expect(validCodes("scream", { system_id: "DL2401", stream_id: "ST01Z2" })).toBe(true);
  });
  it("lists each source's own unmapped streams", () => {
    const u = (source: string, extra: object) => ({ source, system_id: "", stream_id: "", network: "", station: "", location: "", channel: "", kind: "data", sample_rate: 100, blocks: 1, first: iso(9), last: iso(1), ...extra });
    const r = report("gw-a", { unmapped: [u("scream", { system_id: "DL2401", stream_id: "ST01N2" }), u("office-sl", { network: "XX", station: "SL01", channel: "HHZ" }), u("", { system_id: "DL2402", stream_id: "ST02Z2" })] });
    expect(unmappedOf(r, { id: "office-sl", kind: "seedlink" }).map((x) => x.station)).toEqual(["SL01"]);
    expect(unmappedOf(r, { id: "scream", kind: "scream" }).map((x) => x.system_id)).toEqual(["DL2401", "DL2402"]);
  });
  it("checks a SeedLink request and reads the begin time as UTC", () => {
    expect(splitCodes(" xx_sl01, XX_SL02  00HH? ")).toEqual(["XX_SL01", "XX_SL02", "00HH?"]);
    expect(seedlinkProblem({ stations: [], select: [], begin: "" })).toBe("stationsEmpty");
    expect(seedlinkProblem({ stations: ["XX_SL*"], select: [], begin: "" })).toBe("stationsInvalid");
    expect(seedlinkProblem({ stations: ["XX_SL01"], select: ["00HHZZZ"], begin: "" })).toBe("selectInvalid");
    expect(seedlinkProblem({ stations: ["XX_SL01"], select: ["00HH?", "!LOG", "HHZ.D"], begin: "2026-12-01T00:00:00Z" })).toBeNull();
    expect(beginFromInput("2026-12-01T06:30")).toBe("2026-12-01T06:30:00Z");
    expect(beginFromInput("")).toBe("");
    expect(beginToInput("2026-12-01T06:30:00Z")).toBe("2026-12-01T06:30");
  });
  it("accepts only FDSN source identifiers", () => {
    expect(isSid("FDSN:XX_ST01_00_H_H_Z")).toBe(true);
    expect(isSid("FDSN:XX_ST01__L_O_G")).toBe(true);
    expect(isSid("XX.ST01.00.HHZ")).toBe(false);
    expect(isSid("FDSN:XX_ST01_00_HHZ")).toBe(false);
  });
  it("is applied when the gateway reports the registry's version", () => {
    const r = report("gw-a", { desired_version: "v2" });
    expect(mappingState({ ...r, desired_version: "v2" })).toBe("applied");
    expect(mappingState({ ...r, desired_version: "v3" })).toBe("pending");
    expect(mappingState({ ...r, desired_version: "" })).toBe("unregistered");
  });
});

describe("radio links", () => {
  const link = (id: string, up: boolean) => ({ link_id: id, target: "10.0.0.1", up, since: null, rtt_ms: 12, loss: 0.02, signal: null });
  it("is down (stopped) when the far end does not answer, and lists down links first", () => {
    expect(probeState(link("a", true))).toBe("ok");
    expect(probeState(link("b", false))).toBe("stopped");
    expect(sortLinks([link("a", true), link("c", false), link("b", false)]).map((l) => l.link_id)).toEqual(["b", "c", "a"]);
  });
  it("reads loss strictly as a fraction, so a bad value shows up", () => {
    expect(lossPercent(0.02)).toBeCloseTo(2);
    expect(lossPercent(35)).toBe(3500);
    expect(lossPercent(null)).toBeNull();
  });
  it("keeps one RTT sample per report, over a window", () => {
    const h1 = appendLinkSample([], { at: 1000, rtt: { a: 10 } });
    expect(appendLinkSample(h1, { at: 1000, rtt: { a: 11 } })).toBe(h1);
    expect(appendLinkSample(h1, { at: 1000 + 31 * 60_000, rtt: { a: 12 } })).toHaveLength(1);
  });
});

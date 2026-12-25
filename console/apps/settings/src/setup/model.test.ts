import { describe, expect, it } from "vitest";
import type { GatewayReport } from "@openkaldera/sdk";
import { connectionChecks, deviceUrls, gatewayFile, inventoryStation, mergedSource, positionProblems, serverAddress, stationProblems, withMonitoring, withoutStreams, type StationForm } from "./model";

const FORM: StationForm = { network: "XX", code: "ST01", name: "North flank", lat: "-7,54", lon: "100.44", elevation: "2400", location: "00", channels: "hhz, HHN HHE", rate: "100", gain: "", since: "2026-12-01" };
const SID = "FDSN:XX_ST01_00_H_H_Z";

describe("station", () => {
  it("names what is wrong, field by field", () => {
    expect(stationProblems(FORM)).toEqual({});
    expect(stationProblems({ ...FORM, network: "XXX", channels: "HHN", rate: "0", gain: "x" })).toEqual({ network: "badNetwork", channels: "needVertical", rate: "badRate", gain: "badGain" });
    expect(positionProblems({ lat: "", lon: "181", elevation: "0" })).toEqual({ lat: "badLat", lon: "badLon" });
  });

  it("is written with its channels' orientation and an RSAM stream", () => {
    const s = inventoryStation({ ...FORM, gain: "8e8" });
    expect(s.latitude).toBe(-7.54);
    expect(s.streams.map((x) => [x.sid, x.kind, x.azimuth_deg, x.dip_deg])).toEqual([
      [SID, "waveform", 0, -90],
      ["FDSN:XX_ST01_00_H_H_N", "waveform", 0, 0],
      ["FDSN:XX_ST01_00_H_H_E", "waveform", 90, 0],
      ["FDSN:XX_ST01_RS_U_X_Z", "scalar", 0, -90],
    ]);
    expect(s.streams[0]).toMatchObject({ gain: 8e8, gain_unit: "M/S", start: "2026-12-01T00:00:00Z" });
    expect(inventoryStation(FORM).streams[0]).not.toHaveProperty("gain");
  });
});

describe("gateway", () => {
  it("completes an address with the usual port and refuses nonsense", () => {
    expect(serverAddress("192.0.2.10", "seedlink")).toBe("192.0.2.10:18000");
    expect(serverAddress("data.example.org:1500", "scream")).toBe("data.example.org:1500");
    for (const bad of ["", "http://x", "a b", "host:99999", "host:"]) expect(serverAddress(bad, "seedlink")).toBe("");
  });

  const stream = (station: string, sid: string) => ({ network: "XX", station, location: "00", channel: "HHZ", sid });
  const OTHER = "FDSN:XX_ST02_00_H_H_Z";
  const old = { id: "seedlink", kind: "seedlink", streams: [stream("ST02", OTHER), stream("OLD", SID)], seedlink: { stations: ["XX_ST02", "XX_OLD", "YY_SEEN"], select: ["00HH?"], begin: "" } } as never;

  it("changes one station of a source and keeps the rest", () => {
    const s = mergedSource(old, "seedlink", [stream("ST01", SID)], [SID]);
    expect(s.streams.map((x) => x.station)).toEqual(["ST02", "ST01"]);
    expect(s.seedlink).toEqual({ select: ["00HH?"], stations: ["XX_ST02", "YY_SEEN", "XX_ST01"] });
    expect(mergedSource(undefined, "scream", [{ system_id: "AB", stream_id: "AB12Z2", sid: SID }], [SID])).toEqual({ kind: "scream", streams: [{ system_id: "AB", stream_id: "AB12Z2", sid: SID }] });
  });

  it("empties a source that carried nothing else", () => {
    expect(withoutStreams(old, [SID])).toMatchObject({ streams: [{ sid: OTHER }], seedlink: { stations: ["XX_ST02", "YY_SEEN"] } });
    expect(withoutStreams(old, [SID, OTHER])).toBeNull();
  });

  it("writes the file the gateway reads", () => {
    expect(deviceUrls("localhost")).toBeNull();
    const u = deviceUrls("console.example.org")!;
    expect(JSON.parse(gatewayFile({ id: "gateway-1", sources: [{ id: "seedlink", kind: "seedlink", addr: "a:1" }], ...u }))).toMatchObject({ gateway_id: "gateway-1", data_dir: "/var/lib/kaldera/gateway-1", ingest_url: "https://ingest.example.org", fleet_url: "https://device.example.org" });
  });
});

describe("connection check", () => {
  const report = (source: object = {}, status: object = {}, over: object = {}): GatewayReport =>
    ({
      id: "gateway-1", online: true, desired_version: "v2",
      status: { desired_version: "v2", sources: [{ id: "seedlink", connected: true, message: "", stations: [], ...source }], conditions: [], streams: [{ sid: SID }], unmapped: [], ...status },
      ...over,
    }) as never;
  const last = (r: GatewayReport | undefined, arrived = false) => connectionChecks(r, "seedlink", [SID], arrived).at(-1);

  it("stops at the first hop that fails", () => {
    expect(last(undefined)).toMatchObject({ state: "wait", reason: "gatewayNever" });
    expect(last(report({}, {}, { online: false }))).toMatchObject({ state: "bad", reason: "gatewaySilent" });
    expect(last(report({ id: "other" }))).toMatchObject({ state: "bad", reason: "configNoSource" });
    expect(last(report({}, { desired_version: "v1" }))).toMatchObject({ state: "wait", reason: "configWait" });
    expect(last(report({}, { conditions: [{ type: "DesiredStateApplied", status: false, reason: "NotRegistered", message: "" }] }))).toMatchObject({ state: "wait", reason: "configWait" });
    expect(connectionChecks(report({ connected: false, message: "dial tcp 192.0.2.1:18000: connect: connection refused" }), "seedlink", [SID], false).map((c) => c.name)).toEqual(["gateway", "config", "server"]);
  });

  it.each([
    ["dial tcp 192.0.2.1:18000: connect: connection refused", "serverRefusedPort"],
    ["dial tcp 192.0.2.1:18000: i/o timeout", "serverTimeout"],
    ["dial tcp: lookup data.example.org: no such host", "serverNoHost"],
    ["dial tcp 192.0.2.1:18000: connect: no route to host", "serverUnreachable"],
    ["seedlink: the server refused every station", "serverNoStation"],
    ["EOF", "serverOther"],
  ])("explains %s", (message, reason) => expect(last(report({ connected: false, message }))?.reason).toBe(reason));

  it("tells silence from data under other codes", () => {
    expect(last(report({}, { streams: [] }))).toMatchObject({ state: "wait", reason: "packetsWait" });
    const unmapped = [{ source: "seedlink", system_id: "", stream_id: "", network: "YY", station: "ST01", location: "", channel: "HHZ" }];
    expect(last(report({}, { streams: [], unmapped }))).toMatchObject({ state: "bad", reason: "packetsUnmapped", detail: "YY.ST01.--.HHZ" });
  });

  it("ends with what the platform stored", () => {
    const uplink = (message: string) => report({}, { conditions: [{ type: "PlatformReachable", status: false, reason: "UploadFailed", message }] });
    expect(last(uplink("uplink: 403 forbidden"))?.reason).toBe("platformSignIn");
    expect(last(uplink("connection reset"))?.reason).toBe("platformOther");
    expect(last(report())).toMatchObject({ state: "wait", reason: "platformWait" });
    expect(connectionChecks(report(), "seedlink", [SID], true).every((c) => c.state === "ok")).toBe(true);
  });
});

describe("monitoring", () => {
  it("asks for no more stations than there are, and keeps what was tuned", () => {
    const one = withMonitoring({ asl: { q: 50 } }, ["XX.ST01"], "EHZ", { rsam: true, detector: false });
    expect(one).toMatchObject({ stations: ["XX.ST01"], rsam: { enabled: true, input_channel: "EHZ" }, asl: { q: 50 } });
    expect(one).not.toHaveProperty("detector");
    expect(withMonitoring(one, ["XX.ST02", "XX.ST03"], "EHZ", { rsam: true, detector: true }).detector).toEqual({ enabled: true, channel: "EHZ", min_stations: 3 });
    const more = withMonitoring({ ...one, detector: { enabled: false, channel: "HHZ", min_stations: 2 } }, ["XX.ST02", "XX.ST01"], "EHZ", { rsam: true, detector: true });
    expect(more.stations).toEqual(["XX.ST01", "XX.ST02"]);
    expect(more.detector).toEqual({ enabled: true, channel: "HHZ", min_stations: 2 });
  });
});

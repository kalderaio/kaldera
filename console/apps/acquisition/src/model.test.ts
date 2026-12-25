import { describe, expect, it } from "vitest";
import { networkDocSchema, type Acquisition, type LinkProbe } from "@openkaldera/registry";
import type { FleetStation, GatewayReport } from "@openkaldera/sdk";
import { agentSupportPending, byComputer, chainOf, countHealth, gapsOf, gatewayFor, healthOf, sidStation, stateCounts, verdictOf, type Live } from "./model";

const NOW = Date.parse("2026-11-29T00:00:00Z");
const acq = (over: Partial<Acquisition>): Acquisition => ({
  id: "a", name: "", display_name: "A", instrument_ids: ["ins-1"], host_asset_id: "pc-1", method: "agent-driver", station_code: "ST01", protocol: "modbus-tcp",
  endpoint: "", link_ids: [], output: "platform", output_detail: "", software: "", state: "managed", notes: "", ...over,
});
const station = (id: string, over: Partial<FleetStation> = {}): FleetStation => ({
  station_id: id, name: "", status: "online", last_seen: new Date(NOW - 5000).toISOString(), pending_bytes: 0, agent_version: "0.2.0", desired_version: 1,
  channels: [], sample_interval_ms: 1000, platform: "linux-arm64", flavor: "standard", components: [{ name: "modbus", ok: true, detail: "" }], update: null, programs: [], ...over,
});
const gateway = (id: string, over: { online?: boolean; ago?: number; sids?: string[]; down?: boolean } = {}): GatewayReport =>
  ({
    id, received_at: new Date(NOW - (over.ago ?? 2) * 1000).toISOString(), online: over.online ?? true,
    status: { gateway_id: id, conditions: [{ type: "ScreamConnected", status: !over.down }], streams: (over.sids ?? []).map((sid) => ({ sid })), links: [] },
  }) as unknown as GatewayReport;
const probe = (status: LinkProbe["status"]): LinkProbe => ({ status, rttMs: null, loss: null, since: null, gateways: ["gw"], target: null });
const live = (over: Partial<Live> = {}): Live => ({ stations: new Map([["ST01", station("ST01")]]), gateways: [], probes: new Map(), now: NOW, ...over });

describe("health", () => {
  it("is healthy when the agent reports and its components are fine", () => {
    expect(healthOf(acq({}), live())).toBe("healthy");
  });
  it("fails when the agent is offline, never seen or a link is down", () => {
    expect(healthOf(acq({}), live({ stations: new Map([["ST01", station("ST01", { status: "offline" })]]) }))).toBe("failing");
    expect(healthOf(acq({ station_code: "ST09" }), live())).toBe("failing");
    expect(healthOf(acq({ link_ids: ["l1"] }), live({ probes: new Map([["l1", probe("stopped")]]) }))).toBe("failing");
    expect(healthOf(acq({ link_ids: ["l1"] }), live({ probes: new Map([["l1", probe("unknown")]]) }))).toBe("healthy");
  });
  it("is degraded when a component fails", () => {
    expect(healthOf(acq({}), live({ stations: new Map([["ST01", station("ST01", { components: [{ name: "modbus", ok: false, detail: "timeout" }] })]]) }))).toBe("degraded");
  });
  it("never calls a legacy script healthy", () => {
    expect(healthOf(acq({ method: "legacy-script", state: "legacy", output: "database" }), live())).toBe("unmonitored");
  });
  it("is unknown without access to the agents, and planned before it runs", () => {
    expect(healthOf(acq({}), live({ stations: null }))).toBe("unknown");
    expect(healthOf(acq({ state: "planned", station_code: "ST09" }), live())).toBe("planned");
  });
  it("follows the gateway that reports as the station or carries its streams", () => {
    const a = acq({ method: "gateway", protocol: "scream" });
    expect(healthOf(a, live({ gateways: [gateway("gw-a", { sids: ["FDSN:XX_ST01_00_H_H_Z"] })] }))).toBe("healthy");
    expect(healthOf(a, live({ gateways: [gateway("gw-a", { sids: ["FDSN:XX_ST01_00_H_H_Z"], ago: 120 })] }))).toBe("failing");
    expect(healthOf(a, live({ gateways: [gateway("gw-a", { sids: ["FDSN:XX_ST01_00_H_H_Z"], down: true })] }))).toBe("degraded");
    expect(healthOf(a, live({ gateways: [] }))).toBe("failing");
    expect(gatewayFor("ST01", [gateway("ST01"), gateway("gw-b", { sids: ["FDSN:XX_ST01_00_H_H_Z"] })])?.id).toBe("ST01");
    expect(sidStation("FDSN:XX_ST01_00_H_H_Z")).toBe("ST01");
  });
});

describe("verdict and progress", () => {
  const acqs = [
    acq({ id: "1" }),
    acq({ id: "2", station_code: "ST09" }),
    acq({ id: "3", method: "legacy-script", state: "legacy", output: "database" }),
    acq({ id: "4", state: "migrating" }),
    acq({ id: "5", state: "retired" }),
  ];
  it("counts acquisitions in use, worst first", () => {
    const v = verdictOf(countHealth(acqs, live()));
    expect(v.total).toBe(4);
    expect(v.status).toBe("stopped");
    expect(v.parts).toEqual([{ health: "failing", count: 1 }, { health: "unmonitored", count: 1 }, { health: "healthy", count: 2 }]);
    expect(verdictOf(countHealth([], live())).status).toBe("unknown");
    expect(verdictOf(countHealth([acq({ method: "legacy-script", state: "legacy" })], live())).status).toBe("late");
  });
  it("counts states for the migration bar, leaving retired out", () => {
    expect(stateCounts(acqs)).toEqual({ managed: 2, migrating: 1, legacy: 1, planned: 0 });
  });
});

const doc = networkDocSchema.parse({
  organization: { id: "o", display_name: "O" },
  instruments: [
    { id: "ins-1", site_id: "st", kind: "tiltmeter", model: "T", serial: "1", placement: { kind: "local" } },
    { id: "ins-2", site_id: "st", kind: "weather", model: "W", serial: "2", placement: { kind: "local" } },
  ],
  links: [{ id: "l1", kind: "radio", from_site_id: "st", to_site_id: "post" }],
  assets: [
    { id: "pc-1", asset_tag: "AST-1", kind: "edge-computer", model: "PC", serial: "", lifecycle: "installed", placement: { kind: "local" }, os: "linux" },
    { id: "pc-2", asset_tag: "AST-2", kind: "edge-computer", model: "PC", serial: "", lifecycle: "installed", placement: { kind: "local" }, os: "windows" },
    { id: "pc-3", asset_tag: "AST-3", kind: "edge-computer", model: "PC", serial: "", lifecycle: "decommissioned", placement: { kind: "local" } },
  ],
});

describe("computers and gaps", () => {
  const acqs = [
    acq({ id: "ok", display_name: "B" }),
    acq({ id: "bad", display_name: "A", station_code: "ST09", host_asset_id: "pc-2" }),
    acq({ id: "old", display_name: "C", instrument_ids: ["ins-2"], state: "retired" }),
    acq({ id: "db", display_name: "D", method: "legacy-script", state: "legacy", output: "database", output_detail: "pg telemetry.raw" }),
  ];
  it("groups by computer, worst first, and flags Windows", () => {
    const g = byComputer(doc, acqs, live());
    expect(g.map((x) => x.hostId)).toEqual(["pc-2", "pc-1"]);
    expect(g[1]!.acquisitions.map((a) => a.id)).toEqual(["db", "ok"]);
    expect(g[1]!.stations).toEqual(["ST01"]);
    expect(agentSupportPending(g[0]!.asset)).toBe(true);
    expect(agentSupportPending(g[1]!.asset)).toBe(false);
  });
  it("finds unread instruments, idle computers and scripts to migrate", () => {
    const g = gapsOf(doc, acqs);
    expect(g.instruments.map((i) => i.id)).toEqual(["ins-2"]);
    expect(g.computers.map((c) => c.id)).toEqual([]);
    expect(gapsOf(doc, [acqs[0]!]).computers.map((c) => c.id)).toEqual(["pc-2"]);
    expect(g.toMigrate.map((a) => a.id)).toEqual(["db"]);
  });
  it("colours each hop of the chain", () => {
    const c = chainOf(doc, acq({ link_ids: ["l1"] }), live({ probes: new Map([["l1", probe("ok")]]) }));
    expect([c.instrumentStatus, c.links[0]!.status, c.computerStatus, c.destination.status]).toEqual(["ok", "ok", "ok", "ok"]);
    const legacy = chainOf(doc, acq({ method: "legacy-script", state: "legacy", output: "database", output_detail: "pg" }), live());
    expect([legacy.instrumentStatus, legacy.computerStatus, legacy.destination.status, legacy.destination.detail]).toEqual(["unknown", "unknown", "unknown", "pg"]);
  });
});

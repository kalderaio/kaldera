import { describe, expect, it } from "vitest";
import { fleetStationSchema, isActiveRollout, releasesResponseSchema, rolloutSchema, rolloutsResponseSchema } from "./fleet";

const release = {
  name: "//fleet.openkaldera.org/flavors/standard/releases/0.2.0/platforms/linux-arm64",
  flavor: "standard",
  version: "0.2.0",
  platform: "linux-arm64",
  sha256: "9f".repeat(32),
  size: 8_123_456,
  signature: "c2lnbmF0dXJl",
  url: "/v1/releases/standard/0.2.0/linux-arm64",
  uploaded_at: "2026-11-28T09:00:00Z",
  uploaded_by: "admin@kaldera.local",
};

const rollout = {
  id: "ro-1",
  version: "0.2.0",
  state: "halted",
  halt_reason: "ST03 rolled back: health check failed",
  soak_minutes: 30,
  timeout_minutes: 60,
  rings: [
    { name: "canary", stations: ["ST01"], state: "passed", started_at: "2026-11-28T10:00:00Z", passed_at: "2026-11-28T10:35:00Z" },
    { name: "wave 1", stations: ["ST02", "ST03"], state: "failed", started_at: "2026-11-28T10:35:00Z", passed_at: null },
    { name: "wave 2", stations: ["ST04"], state: "pending", started_at: null, passed_at: null },
  ],
  stations: [
    { station_id: "ST01", ring: 0, platform: "linux-arm64", from_version: "0.1.0", version: "0.2.0", update_state: "confirmed", online: true, healthy: true, passed: true, detail: "" },
    { station_id: "ST03", ring: 1, platform: "linux-armv7", from_version: "0.1.0", version: "0.1.0", update_state: "rolled_back", online: true, healthy: true, passed: false, detail: "health check failed" },
  ],
  created_at: "2026-11-28T10:00:00Z",
  created_by: "admin@kaldera.local",
  updated_at: "2026-11-28T10:50:00Z",
};

describe("fleet schemas", () => {
  it("reads a release list", () => {
    const r = releasesResponseSchema.parse({ releases: [release] });
    expect(r.releases[0]).toEqual(release);
    expect(releasesResponseSchema.parse({ releases: null }).releases).toEqual([]);
  });
  it("reads a rollout with its rings and stations", () => {
    const r = rolloutSchema.parse(rollout);
    expect(r.rings.map((x) => x.state)).toEqual(["passed", "failed", "pending"]);
    expect(r.rings[2]!.started_at).toBeNull();
    expect(r.stations[1]).toMatchObject({ update_state: "rolled_back", from_version: "0.1.0" });
    expect(isActiveRollout(r)).toBe(true);
    expect(rolloutsResponseSchema.parse({ rollouts: [rollout] }).rollouts).toHaveLength(1);
  });
  it("fills fields a new rollout leaves out", () => {
    const r = rolloutSchema.parse({ id: "ro-2", version: "0.3.0", state: "running", rings: null, stations: null });
    expect(r).toMatchObject({ halt_reason: "", rings: [], stations: [], created_at: null, soak_minutes: 0 });
    const s = rolloutSchema.parse({ ...rollout, stations: [{ station_id: "ST09" }] }).stations[0]!;
    expect(s).toMatchObject({ update_state: "", online: false, passed: false, ring: 0 });
  });
  it("refuses an unknown rollout or ring state", () => {
    expect(rolloutSchema.safeParse({ ...rollout, state: "exploded" }).success).toBe(false);
    expect(rolloutSchema.safeParse({ ...rollout, rings: [{ name: "canary", stations: [], state: "weird" }] }).success).toBe(false);
  });
  it("reads a station's platform and update state, and works without them", () => {
    const base = { station_id: "ST01", status: "online", last_seen: "2026-11-28T10:00:00Z", pending_bytes: 0, agent_version: "0.2.0", desired_version: 3, channels: [], sample_interval_ms: 1000 };
    expect(fleetStationSchema.parse(base)).toMatchObject({ platform: "", update: null });
    const s = fleetStationSchema.parse({ ...base, platform: "linux-arm64", update: { target: "0.2.0", state: "trial", since: "2026-11-28T10:01:00Z" } });
    expect(s.update).toEqual({ target: "0.2.0", state: "trial", detail: "", since: "2026-11-28T10:01:00Z" });
  });
});

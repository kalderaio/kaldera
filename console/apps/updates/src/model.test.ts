import { describe, expect, it } from "vitest";
import { programSchema, rolloutSchema, type FleetStation, type Program, type Release, type Rollout, type RolloutStation, type StationProgram } from "@openkaldera/sdk";
import { configEnvName, countProgramMarks, groupReleases, missingBuilds, programMark, programReleaseInUse, programStations, programVersions, programsStatus, programsVerdict, releaseFor, rolloutSubject, validateConfig, versionsForPlatform, parseWaves, progressOf, ringLabel, ringSizes, ringStations, rolloutKey, rolloutStatus, rolloutVerdict, stationMark, verdictKey, versionInUse } from "./model";

const st = (over: Partial<RolloutStation> = {}): RolloutStation => ({
  station_id: "ST01",
  ring: 0,
  platform: "linux-arm64",
  from_version: "0.1.0",
  version: "0.1.0",
  update_state: "",
  online: true,
  healthy: true,
  passed: false,
  detail: "",
  ...over,
});

const rollout = (over: Partial<Rollout> = {}): Rollout =>
  rolloutSchema.parse({
    id: "r1",
    version: "0.2.0",
    state: "running",
    rings: [
      { name: "canary", stations: ["ST01"], state: "passed" },
      { name: "wave 1", stations: ["ST02", "ST03"], state: "updating" },
    ],
    stations: [
      { station_id: "ST01", ring: 0, version: "0.2.0", update_state: "confirmed", online: true, healthy: true, passed: true },
      { station_id: "ST02", ring: 1, version: "0.1.0", update_state: "downloading", online: true, healthy: true, passed: false },
    ],
    created_at: "2026-11-28T10:00:00Z",
    updated_at: "2026-11-28T11:00:00Z",
    ...over,
  });

describe("stationMark", () => {
  it("marks a station that rolled back, refused or failed as failed, even when offline", () => {
    for (const s of ["rolled_back", "refused", "failed"]) expect(stationMark(st({ update_state: s, online: false }), "0.2.0")).toBe("failed");
  });
  it("marks a passed station done", () => {
    expect(stationMark(st({ version: "0.2.0", update_state: "confirmed", passed: true }), "0.2.0")).toBe("done");
  });
  it("marks an offline station offline before anything else it is doing", () => {
    expect(stationMark(st({ update_state: "trial", online: false }), "0.2.0")).toBe("offline");
  });
  it("soaks a confirmed, healthy station on the target, and flags an unhealthy one", () => {
    expect(stationMark(st({ version: "0.2.0", update_state: "confirmed" }), "0.2.0")).toBe("soaking");
    expect(stationMark(st({ version: "0.2.0", update_state: "confirmed", healthy: false }), "0.2.0")).toBe("unhealthy");
  });
  it("counts downloading and trial as updating, and a station not started as waiting", () => {
    expect(stationMark(st({ update_state: "downloading" }), "0.2.0")).toBe("updating");
    expect(stationMark(st({ update_state: "trial", version: "0.2.0" }), "0.2.0")).toBe("updating");
    expect(stationMark(st(), "0.2.0")).toBe("waiting");
  });
  it("soaks a station that already ran the target before the rollout reached it", () => {
    expect(stationMark(st({ version: "0.2.0" }), "0.2.0")).toBe("soaking");
  });
});

describe("rings", () => {
  it("names canary and waves, and keeps any other name", () => {
    expect(ringLabel({ name: "canary" })).toEqual({ key: "ringCanary" });
    expect(ringLabel({ name: "wave 2" })).toEqual({ key: "ringWave", n: 2 });
    expect(ringLabel({ name: "lab" })).toEqual({ key: null, text: "lab" });
  });
  it("lists a ring's stations, waiting for those without a row", () => {
    const list = ringStations(rollout(), 1);
    expect(list.map((s) => s.station_id)).toEqual(["ST02", "ST03"]);
    expect(stationMark(list[1]!, "0.2.0")).toBe("offline");
    expect(list[1]!.update_state).toBe("");
  });
  it("counts progress over every ring's stations", () => {
    expect(progressOf(rollout())).toEqual({ passed: 1, total: 3, ringsPassed: 1, rings: 2 });
  });
});

describe("verdict", () => {
  it("says there are no rollouts", () => {
    const v = rolloutVerdict([]);
    expect(v.kind).toBe("none");
    expect(verdictKey(v)).toBe("verdictNone");
  });
  it("leads with the rollout in progress, whatever its age", () => {
    const list = [rollout({ id: "new", state: "completed" }), rollout({ id: "old", state: "halted", halt_reason: "ST02 rolled back" })];
    const v = rolloutVerdict(list);
    expect(v.kind).toBe("halted");
    expect(verdictKey(v)).toBe("verdictHalted");
    if (v.kind === "halted") expect(v.rollout.id).toBe("old");
    expect(verdictKey(rolloutVerdict([rollout({ state: "paused" })]))).toBe("verdictPaused");
    expect(verdictKey(rolloutVerdict([rollout()]))).toBe("verdictRunning");
  });
  it("is idle with the latest completed rollout, skipping aborted ones", () => {
    const v = rolloutVerdict([rollout({ id: "a", state: "aborted" }), rollout({ id: "c", state: "completed" })]);
    expect(v).toMatchObject({ kind: "idle", last: { id: "c" } });
    expect(verdictKey(v)).toBe("verdictIdle");
    expect(verdictKey(rolloutVerdict([rollout({ state: "aborted" })]))).toBe("verdictIdleNever");
  });
  it("is loud only when halted", () => {
    expect(rolloutStatus("halted")).toBe("stopped");
    expect(rolloutStatus("paused")).toBe("late");
    expect(rolloutStatus("running")).toBe("ok");
    expect(rolloutStatus("none")).toBe("unknown");
    expect(rolloutKey({ state: "aborted" })).toBe("verdictAborted");
  });
});

describe("waves", () => {
  it("reads ascending percentages ending at 100", () => {
    expect(parseWaves("10, 50, 100")).toEqual([10, 50, 100]);
    expect(parseWaves("25% 100%")).toEqual([25, 100]);
    expect(parseWaves("100")).toEqual([100]);
  });
  it("refuses lists that do not end at 100, go down, or leave the range", () => {
    for (const s of ["", "50", "50, 25, 100", "0, 100", "10, 150", "a, 100", "50, 50, 100"]) expect(parseWaves(s)).toBeNull();
  });
  it("previews ring sizes: canary, then cumulative waves of the rest, rounded up", () => {
    expect(ringSizes(10, 2, [25, 100])).toEqual([
      { name: "canary", n: 0, size: 2 },
      { name: "wave", n: 1, size: 2 },
      { name: "wave", n: 2, size: 6 },
    ]);
    expect(ringSizes(5, 0, [100]).map((r) => r.size)).toEqual([5]);
    expect(ringSizes(21, 1, [10, 50, 100]).map((r) => r.size)).toEqual([1, 2, 8, 10]);
  });
  it("keeps every station in exactly one ring", () => {
    for (const total of [0, 1, 3, 7, 40]) for (const canary of [0, 1, 3]) {
      const sizes = ringSizes(total, canary, [10, 50, 100]);
      expect(sizes.reduce((n, r) => n + r.size, 0)).toBe(total);
    }
  });
});

const release = (version: string, platform: string, flavor = "standard"): Release => ({ name: `//fleet.openkaldera.org/flavors/${flavor}/releases/${version}/platforms/${platform}`, flavor, version, platform, sha256: "ab".repeat(32), size: 1, signature: "", url: "", uploaded_at: "2026-11-28T00:00:00Z", uploaded_by: "admin" });
const station = (id: string, agent_version: string, platform = "linux-arm64", flavor = "standard"): FleetStation =>
  ({ station_id: id, name: "", status: "online", last_seen: "", pending_bytes: 0, agent_version, desired_version: 1, channels: [], sample_interval_ms: 1000, platform, flavor, components: [], update: null, programs: [] }) as FleetStation;

describe("releases", () => {
  it("groups builds by version and puts each station under the version it runs", () => {
    const { versions, other } = groupReleases(
      [release("0.2.0", "linux-armv7"), release("0.2.0", "linux-arm64"), release("0.1.0", "linux-arm64")],
      [station("ST01", "0.2.0"), station("ST02", "0.1.0"), station("ST03", "0.0.9"), station("ST04", "")],
    );
    expect(versions.map((v) => v.version)).toEqual(["0.2.0", "0.1.0"]);
    expect(versions[0]!.builds.map((b) => b.platform)).toEqual(["linux-arm64", "linux-armv7"]);
    expect(versions[0]!.stations.map((s) => s.station_id)).toEqual(["ST01"]);
    expect(other.map((s) => s.station_id)).toEqual(["ST03"]);
  });
  it("keeps a custom agent's versions and stations apart from the standard agent's", () => {
    const { versions, other } = groupReleases(
      [release("0.2.0", "linux-arm64"), release("0.2.0", "linux-arm64", "counter")],
      [station("ST01", "0.2.0"), station("ST02", "0.2.0", "linux-arm64", "counter"), station("ST03", "0.1.0", "linux-arm64", "counter")],
    );
    expect(versions.map((v) => v.key)).toEqual(["0.2.0", "counter 0.2.0"]);
    expect(versions.map((v) => v.stations.map((s) => s.station_id))).toEqual([["ST01"], ["ST02"]]);
    expect(other.map((s) => s.station_id)).toEqual(["ST03"]);
    expect(rolloutSubject({ program: "", flavor: "counter", version: "0.2.0" })).toBe("counter 0.2.0");
    expect(versionInUse("0.2.0", [rollout({ state: "running", flavor: "counter" })])).toBe(false);
    expect(versionInUse("0.2.0", [rollout({ state: "running", flavor: "counter" })], "", "counter")).toBe(true);
  });
  it("finds platforms a version has no build for", () => {
    const stations = [station("ST01", "0.1.0"), station("ST02", "0.1.0", "linux-armv6"), station("ST03", "0.1.0", "")];
    expect(missingBuilds(stations, [release("0.2.0", "linux-arm64")], "0.2.0")).toEqual([{ platform: "linux-armv6", stations: ["ST02"] }]);
  });
  it("protects a version an unfinished rollout uses", () => {
    expect(versionInUse("0.2.0", [rollout({ state: "halted" })])).toBe(true);
    expect(versionInUse("0.2.0", [rollout({ state: "completed" })])).toBe(false);
  });
});

const prel = (version: string, platform: string, command: string[] = ["python3", "main.py"]) => ({ program: "so2-sensor", version, platform, sha256: "cd".repeat(32), size: 10, command, uploaded_at: "2026-11-28T00:00:00Z" });
const program = (over: Partial<{ releases: unknown[]; stations: string[]; id: string }> = {}): Program =>
  programSchema.parse({ id: "so2-sensor", name: "//fleet.openkaldera.org/programs/so2-sensor", releases: [prel("1.2.0", "linux-arm64"), prel("1.10.0", "any"), prel("1.2.0", "linux-armv7")], stations: [], ...over });
const ps = (over: Partial<StationProgram> = {}): StationProgram => ({ name: "so2-sensor", version: "1.2.0", target: "1.2.0", run: "running", update: "", restarts: 0, detail: "", since: null, ...over });
const withProgram = (id: string, status: StationProgram | null, over: Partial<FleetStation> = {}): FleetStation => ({ ...station(id, "0.2.0"), programs: status ? [status] : [], ...over });

describe("programs", () => {
  it("orders versions newest first, numerically", () => {
    const v = programVersions(program());
    expect(v.map((g) => g.version)).toEqual(["1.10.0", "1.2.0"]);
    expect(v[1]!.platforms).toEqual(["linux-arm64", "linux-armv7"]);
    expect(v[0]!.command).toEqual(["python3", "main.py"]);
  });
  it("offers a station only versions with a build for its platform or for any", () => {
    const p = program({ releases: [prel("1.0.0", "linux-arm64"), prel("1.1.0", "linux-armv7"), prel("0.9.0", "any")] });
    expect(versionsForPlatform(p, "linux-arm64")).toEqual(["1.0.0", "0.9.0"]);
    expect(versionsForPlatform(p, "linux-amd64")).toEqual(["0.9.0"]);
    expect(versionsForPlatform(p, "")).toEqual(["0.9.0"]);
    expect(versionsForPlatform(program({ releases: [prel("1.0.0", "linux-arm64")] }), "linux-armv6")).toEqual([]);
  });
  it("prefers the station's own platform build over the one for any", () => {
    const p = program({ releases: [prel("1.0.0", "any"), prel("1.0.0", "linux-arm64")] });
    expect(releaseFor(p, "1.0.0", "linux-arm64")?.platform).toBe("linux-arm64");
    expect(releaseFor(p, "1.0.0", "linux-armv7")?.platform).toBe("any");
    expect(releaseFor(p, "2.0.0", "linux-arm64")).toBeNull();
  });
  it("classifies a program's state on a station", () => {
    const on = { status: "online" as const };
    expect(programMark(on, ps())).toBe("running");
    expect(programMark(on, ps({ update: "confirmed" }))).toBe("running");
    expect(programMark(on, ps({ update: "trial" }))).toBe("updating");
    expect(programMark(on, ps({ update: "downloading", run: "running", version: "1.1.0" }))).toBe("updating");
    expect(programMark(on, ps({ version: "1.1.0" }))).toBe("updating");
    expect(programMark(on, ps({ run: "backoff", restarts: 4 }))).toBe("failing");
    for (const u of ["rolled_back", "refused", "failed"]) expect(programMark(on, ps({ update: u }))).toBe("failing");
    expect(programMark(on, ps({ run: "absent", version: "" }))).toBe("absent");
    expect(programMark(on, undefined)).toBe("absent");
    expect(programMark({ status: "offline" }, ps({ run: "backoff" }))).toBe("offline");
    expect(programMark(undefined, undefined)).toBe("offline");
  });
  it("joins assigned stations with what their agents report", () => {
    const p = program({ stations: ["ST02", "ST01", "ST09"] });
    const rows = programStations(p, [withProgram("ST01", ps()), withProgram("ST02", ps({ run: "backoff" }))]);
    expect(rows.map((r) => [r.id, r.mark])).toEqual([["ST01", "running"], ["ST02", "failing"], ["ST09", "offline"]]);
    expect(countProgramMarks(rows)).toMatchObject({ running: 1, failing: 1, offline: 1, updating: 0, absent: 0 });
  });
  it("sums up programs: distinct stations, failing first", () => {
    const stations = [withProgram("ST01", ps({ run: "backoff" })), withProgram("ST02", ps()), withProgram("ST03", ps({ name: "tilt", update: "trial" }))];
    const v = programsVerdict([program({ stations: ["ST01", "ST02"] }), program({ id: "tilt", stations: ["ST02", "ST03"] })], stations);
    expect(v).toEqual({ programs: 2, stations: 3, failing: 1, updating: 1 });
    expect(programsStatus(v)).toBe("stopped");
    expect(programsStatus({ programs: 0, failing: 0 })).toBe("unknown");
    expect(programsStatus({ programs: 2, failing: 0 })).toBe("ok");
  });
  it("protects a release a station is given or an unfinished rollout uses", () => {
    const p = program({ releases: [prel("1.0.0", "any"), prel("1.0.0", "linux-arm64"), prel("0.9.0", "linux-arm64")], stations: ["ST01"] });
    const stations = [withProgram("ST01", ps({ version: "1.0.0", target: "1.0.0" }))];
    expect(programReleaseInUse(p, { version: "1.0.0", platform: "linux-arm64" }, stations, [])).toBe("assigned");
    expect(programReleaseInUse(p, { version: "1.0.0", platform: "any" }, stations, [])).toBeNull();
    expect(programReleaseInUse(p, { version: "0.9.0", platform: "linux-arm64" }, stations, [])).toBeNull();
    expect(programReleaseInUse(p, { version: "0.9.0", platform: "linux-arm64" }, stations, [rollout({ program: "so2-sensor", version: "0.9.0", state: "paused" })])).toBe("rollout");
    expect(programReleaseInUse(p, { version: "0.9.0", platform: "linux-arm64" }, stations, [rollout({ version: "0.9.0", state: "paused" })])).toBeNull();
  });
  it("keeps agent and program rollouts apart", () => {
    expect(versionInUse("0.2.0", [rollout({ program: "so2-sensor", state: "running" })])).toBe(false);
    expect(versionInUse("0.2.0", [rollout({ program: "so2-sensor", state: "running" })], "so2-sensor")).toBe(true);
    expect(rolloutSubject({ program: "so2-sensor", version: "1.2.0" })).toBe("so2-sensor 1.2.0");
    expect(rolloutSubject({ program: "", version: "0.2.0" })).toBe("0.2.0");
    expect(rollout().program).toBe("");
  });
  it("treats a build for any platform as covering every station", () => {
    expect(missingBuilds([station("ST01", "", "linux-armv6")], [prel("1.0.0", "any")], "1.0.0")).toEqual([]);
  });
});

describe("program configuration", () => {
  it("accepts upper-case keys and ignores empty rows", () => {
    const r = validateConfig([{ key: "SAMPLE_RATE", value: "10" }, { key: "", value: "" }, { key: "PORT_2", value: "" }]);
    expect(r.errors).toEqual([null, null, null]);
    expect(r.config).toEqual({ SAMPLE_RATE: "10", PORT_2: "" });
    expect(configEnvName("SAMPLE_RATE")).toBe("KALDERA_CONFIG_SAMPLE_RATE");
  });
  it("mirrors the service's checks", () => {
    const r = validateConfig([
      { key: "", value: "x" },
      { key: "lower", value: "" },
      { key: "HAS-DASH", value: "" },
      { key: "A".repeat(65), value: "" },
      { key: "OK", value: "" },
      { key: "OK", value: "again" },
      { key: "BIG", value: "é".repeat(2049) },
      { key: "FITS", value: "x".repeat(4096) },
    ]);
    expect(r.errors).toEqual(["keyMissing", "keyInvalid", "keyInvalid", "keyInvalid", null, "keyDuplicate", "valueTooLong", null]);
    expect(r.config).toBeNull();
  });
  it("allows at most 50 keys", () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `K${i}`, value: "" }));
    expect(validateConfig(rows(50)).tooMany).toBe(false);
    const over = validateConfig(rows(51));
    expect(over.tooMany).toBe(true);
    expect(over.config).toBeNull();
  });
});

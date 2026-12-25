import type { Freshness } from "@openkaldera/ui";
import type { Release } from "@openkaldera/sdk";
import { STANDARD_FLAVOR, isActiveRollout, type FleetStation, type Program, type ProgramRelease, type Ring, type Rollout, type RolloutStation, type StationProgram } from "@openkaldera/sdk";

/** What a station's dot shows: one state per station, worst first. */
export type StationMark = "failed" | "offline" | "unhealthy" | "updating" | "soaking" | "done" | "waiting";
export const STATION_MARKS: StationMark[] = ["failed", "offline", "unhealthy", "updating", "soaking", "done", "waiting"];

const FAILED_STATES = new Set(["rolled_back", "refused", "failed"]);

export function stationMark(s: Pick<RolloutStation, "update_state" | "online" | "healthy" | "passed" | "version">, target: string): StationMark {
  if (FAILED_STATES.has(s.update_state)) return "failed";
  if (s.passed) return "done";
  if (!s.online) return "offline";
  const onTarget = s.version === target;
  if (s.update_state === "confirmed" || (s.update_state === "" && onTarget)) {
    if (!onTarget) return "updating";
    return s.healthy ? "soaking" : "unhealthy";
  }
  if (s.update_state === "") return "waiting";
  return "updating";
}

export function countMarks(stations: RolloutStation[], target: string): Record<StationMark, number> {
  const out = Object.fromEntries(STATION_MARKS.map((m) => [m, 0])) as Record<StationMark, number>;
  for (const s of stations) out[stationMark(s, target)]++;
  return out;
}

/** A ring's stations in the order the ring lists them; a station the rollout has no row for yet is waiting. */
export function ringStations(r: Rollout, index: number): RolloutStation[] {
  const ring = r.rings[index];
  if (!ring) return [];
  const byId = new Map(r.stations.map((s) => [s.station_id, s]));
  return ring.stations.map(
    (id) => byId.get(id) ?? { station_id: id, ring: index, platform: "", from_version: "", version: "", update_state: "", online: false, healthy: false, passed: false, detail: "" },
  );
}

/** The server names rings "canary", "wave 1", "wave 2"…; anything else is shown as it comes. */
export function ringLabel(ring: Pick<Ring, "name">): { key: "ringCanary" } | { key: "ringWave"; n: number } | { key: null; text: string } {
  if (ring.name === "canary") return { key: "ringCanary" };
  const m = /^wave (\d+)$/.exec(ring.name);
  if (m) return { key: "ringWave", n: Number(m[1]) };
  return { key: null, text: ring.name };
}

export type Progress = { passed: number; total: number; ringsPassed: number; rings: number };

export function progressOf(r: Rollout): Progress {
  const total = r.rings.reduce((n, ring) => n + ring.stations.length, 0);
  return {
    passed: r.stations.filter((s) => s.passed).length,
    total,
    ringsPassed: r.rings.filter((ring) => ring.state === "passed").length,
    rings: r.rings.length,
  };
}

/** The ring the rollout is working on: the first not yet passed. */
export function currentRing(r: Rollout): number {
  const i = r.rings.findIndex((ring) => ring.state !== "passed");
  return i === -1 ? r.rings.length - 1 : i;
}

export type RolloutVerdict =
  | { kind: "none" }
  | { kind: "idle"; last: Rollout | null }
  | { kind: "running" | "paused" | "halted"; rollout: Rollout; progress: Progress };

/** Rollouts come newest first. */
export function rolloutVerdict(rollouts: Rollout[]): RolloutVerdict {
  if (rollouts.length === 0) return { kind: "none" };
  const active = rollouts.find(isActiveRollout);
  if (active) return { kind: active.state as "running" | "paused" | "halted", rollout: active, progress: progressOf(active) };
  return { kind: "idle", last: rollouts.find((r) => r.state === "completed") ?? null };
}

/** The headline's message key for a verdict. */
export function verdictKey(v: RolloutVerdict): "verdictNone" | "verdictIdle" | "verdictIdleNever" | "verdictRunning" | "verdictPaused" | "verdictHalted" {
  switch (v.kind) {
    case "none":
      return "verdictNone";
    case "idle":
      return v.last ? "verdictIdle" : "verdictIdleNever";
    case "running":
      return "verdictRunning";
    case "paused":
      return "verdictPaused";
    case "halted":
      return "verdictHalted";
  }
}

/** The headline of one rollout's own page. */
export function rolloutKey(r: Pick<Rollout, "state">): "verdictRunning" | "verdictPaused" | "verdictHalted" | "verdictCompleted" | "verdictAborted" {
  const keys = { running: "verdictRunning", paused: "verdictPaused", halted: "verdictHalted", completed: "verdictCompleted", aborted: "verdictAborted" } as const;
  return keys[r.state];
}

/** Halted is the only loud state; a pause waits for someone. */
export function rolloutStatus(state: Rollout["state"] | "none" | "idle"): Freshness {
  if (state === "halted") return "stopped";
  if (state === "paused") return "late";
  if (state === "none" || state === "aborted") return "unknown";
  return "ok";
}

export const WAVE_PRESETS = [
  { id: "p25_100", waves: [25, 100] },
  { id: "p10_50_100", waves: [10, 50, 100] },
  { id: "p100", waves: [100] },
] as const;

/** A comma list of cumulative percentages, ascending, ending at 100; null when it is not one. */
export function parseWaves(text: string): number[] | null {
  const parts = text
    .split(/[,\s]+/)
    .map((p) => p.replace(/%$/, ""))
    .filter(Boolean);
  if (parts.length === 0) return null;
  const waves: number[] = [];
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null;
    const n = Number(p);
    if (n < 1 || n > 100 || (waves.length > 0 && n <= waves[waves.length - 1]!)) return null;
    waves.push(n);
  }
  return waves[waves.length - 1] === 100 ? waves : null;
}

export type RingPreview = { name: "canary" | "wave"; n: number; size: number };

/**
 * How many stations each ring would hold. Waves are cumulative percentages of the stations after the canary,
 * rounded up so a small fleet still gets a first wave; only the counts are previewed, the server picks the stations.
 */
export function ringSizes(total: number, canary: number, waves: number[]): RingPreview[] {
  const out: RingPreview[] = [];
  const c = Math.min(canary, total);
  if (c > 0) out.push({ name: "canary", n: 0, size: c });
  const rest = total - c;
  let before = 0;
  waves.forEach((pct, i) => {
    const upto = Math.min(rest, Math.ceil((rest * pct) / 100));
    out.push({ name: "wave", n: i + 1, size: upto - before });
    before = upto;
  });
  return out;
}

/** Stations with a known platform that the version has no build for: the server refuses such a rollout. A program build for "any" fits every platform. */
export function missingBuilds(stations: Pick<FleetStation, "station_id" | "platform">[], releases: Pick<Release, "version" | "platform">[], version: string): { platform: string; stations: string[] }[] {
  const have = new Set(releases.filter((r) => r.version === version).map((r) => r.platform));
  if (have.has(ANY_PLATFORM)) return [];
  const missing = new Map<string, string[]>();
  for (const s of stations) if (s.platform && !have.has(s.platform)) missing.set(s.platform, [...(missing.get(s.platform) ?? []), s.station_id]);
  return [...missing].map(([platform, ids]) => ({ platform, stations: ids.sort() })).sort((a, b) => a.platform.localeCompare(b.platform));
}

export type VersionGroup = {
  /** Identifies the group: the version, after the flavor for a custom agent. */
  key: string;
  flavor: string;
  version: string;
  builds: Release[];
  /** Stations reporting this version, by their platform ("" when the agent does not report one). */
  stations: FleetStation[];
  uploadedAt: string | null;
};

/** An agent version as people read it: the flavor goes first for a custom agent. */
export const agentLabel = (flavor: string, version: string) => (flavor && flavor !== STANDARD_FLAVOR ? `${flavor} ${version}` : version);

/** Releases by flavor and version in the order given (newest first), with the stations running each. */
export function groupReleases(releases: Release[], stations: FleetStation[]): { versions: VersionGroup[]; other: FleetStation[] } {
  const groups = new Map<string, VersionGroup>();
  for (const r of releases) {
    const key = agentLabel(r.flavor, r.version);
    const g = groups.get(key) ?? { key, flavor: r.flavor, version: r.version, builds: [], stations: [], uploadedAt: null };
    g.builds.push(r);
    if (r.uploaded_at && (!g.uploadedAt || r.uploaded_at > g.uploadedAt)) g.uploadedAt = r.uploaded_at;
    groups.set(key, g);
  }
  for (const g of groups.values()) g.builds.sort((a, b) => a.platform.localeCompare(b.platform));
  const other: FleetStation[] = [];
  for (const s of stations) {
    const g = groups.get(agentLabel(s.flavor, s.agent_version));
    if (g) g.stations.push(s);
    else if (s.agent_version) other.push(s);
  }
  return { versions: [...groups.values()], other };
}

/** A version a running, paused or halted rollout uses cannot be deleted; program is "" for the agent. */
export function versionInUse(version: string, rollouts: Rollout[], program = "", flavor = STANDARD_FLAVOR): boolean {
  return rollouts.some((r) => isActiveRollout(r) && r.program === program && r.version === version && (program !== "" || r.flavor === flavor));
}

/** What a rollout gives the stations: the agent version (after its flavor for a custom agent), or the program and its version. */
export const rolloutSubject = (r: Pick<Rollout, "program" | "version"> & { flavor?: string }) =>
  r.program ? `${r.program} ${r.version}` : agentLabel(r.flavor ?? STANDARD_FLAVOR, r.version);

export const shortHash = (sha: string) => sha.slice(0, 12);

export const ANY_PLATFORM = "any";

/** Versions newest first: numeric parts compare as numbers. */
export const compareVersions = (a: string, b: string) => b.localeCompare(a, "en", { numeric: true });

export type ProgramVersion = { version: string; platforms: string[]; command: string[]; uploadedAt: string | null; releases: ProgramRelease[] };

/** A program's releases by version, newest first, each with its platforms. */
export function programVersions(p: Pick<Program, "releases">): ProgramVersion[] {
  const by = new Map<string, ProgramVersion>();
  for (const r of p.releases) {
    const g = by.get(r.version) ?? { version: r.version, platforms: [], command: [], uploadedAt: null, releases: [] };
    g.releases.push(r);
    g.platforms.push(r.platform);
    if (g.command.length === 0) g.command = r.command;
    if (r.uploaded_at && (!g.uploadedAt || r.uploaded_at > g.uploadedAt)) g.uploadedAt = r.uploaded_at;
    by.set(r.version, g);
  }
  for (const g of by.values()) {
    g.platforms.sort();
    g.releases.sort((a, b) => a.platform.localeCompare(b.platform));
  }
  return [...by.values()].sort((a, b) => compareVersions(a.version, b.version));
}

/** The release a station on this platform gets for the version: its own platform's build, else the one for any platform. */
export function releaseFor(p: Pick<Program, "releases">, version: string, platform: string): ProgramRelease | null {
  const of = p.releases.filter((r) => r.version === version);
  return (platform && of.find((r) => r.platform === platform)) || of.find((r) => r.platform === ANY_PLATFORM) || null;
}

/** Versions a station can be given, newest first: one with a build for its platform or for any. An unknown platform fits only "any". */
export function versionsForPlatform(p: Pick<Program, "releases">, platform: string): string[] {
  return programVersions(p)
    .filter((g) => g.platforms.includes(ANY_PLATFORM) || (platform !== "" && g.platforms.includes(platform)))
    .map((g) => g.version);
}

/** How a station is doing with a program it is assigned, worst first. */
export type ProgramMark = "failing" | "offline" | "updating" | "absent" | "running";
export const PROGRAM_MARKS: ProgramMark[] = ["failing", "offline", "updating", "absent", "running"];

const PROGRAM_FAILED = new Set(["rolled_back", "refused", "failed"]);

/** An offline station's last report is stale, so it shows as offline whatever it last said. */
export function programMark(station: Pick<FleetStation, "status"> | undefined, status: Pick<StationProgram, "run" | "update" | "version" | "target"> | undefined): ProgramMark {
  if (!station || station.status !== "online") return "offline";
  if (!status) return "absent";
  if (PROGRAM_FAILED.has(status.update) || status.run === "backoff") return "failing";
  if (status.update === "downloading" || status.update === "trial") return "updating";
  if (status.run === "running") return status.target && status.version !== status.target ? "updating" : "running";
  return "absent";
}

export type ProgramStation = { id: string; station: FleetStation | undefined; status: StationProgram | undefined; mark: ProgramMark };

/** The stations a program is assigned to, by id, each with what its agent reports about the program. */
export function programStations(p: Pick<Program, "id" | "stations">, stations: FleetStation[]): ProgramStation[] {
  const byId = new Map(stations.map((s) => [s.station_id, s]));
  return [...p.stations].sort().map((id) => {
    const station = byId.get(id);
    const status = station?.programs.find((x) => x.name === p.id);
    return { id, station, status, mark: programMark(station, status) };
  });
}

export function countProgramMarks(rows: Pick<ProgramStation, "mark">[]): Record<ProgramMark, number> {
  const out = Object.fromEntries(PROGRAM_MARKS.map((m) => [m, 0])) as Record<ProgramMark, number>;
  for (const r of rows) out[r.mark]++;
  return out;
}

export type ProgramsVerdict = { programs: number; stations: number; failing: number; updating: number };

/** Programs, the distinct stations they run on, and how many programs have a failing or updating station. */
export function programsVerdict(programs: Program[], stations: FleetStation[]): ProgramsVerdict {
  const ids = new Set(programs.flatMap((p) => p.stations));
  let failing = 0;
  let updating = 0;
  for (const p of programs) {
    const c = countProgramMarks(programStations(p, stations));
    if (c.failing > 0) failing++;
    else if (c.updating > 0) updating++;
  }
  return { programs: programs.length, stations: ids.size, failing, updating };
}

export function programsStatus(v: Pick<ProgramsVerdict, "programs" | "failing">): Freshness {
  if (v.programs === 0) return "unknown";
  return v.failing > 0 ? "stopped" : "ok";
}

/** A release cannot be deleted while a station is given it or an unfinished rollout uses its version. */
export function programReleaseInUse(p: Program, r: Pick<ProgramRelease, "version" | "platform">, stations: FleetStation[], rollouts: Rollout[]): "assigned" | "rollout" | null {
  if (versionInUse(r.version, rollouts, p.id)) return "rollout";
  for (const row of programStations(p, stations)) {
    if (row.status?.target !== r.version) continue;
    const given = releaseFor(p, r.version, row.station?.platform ?? "");
    if (!given || given.platform === r.platform) return "assigned";
  }
  return null;
}

export const CONFIG_KEY = /^[A-Z0-9_]{1,64}$/;
export const CONFIG_MAX_KEYS = 50;
export const CONFIG_MAX_VALUE_BYTES = 4096;

export const configEnvName = (key: string) => `KALDERA_CONFIG_${key}`;

export type ConfigRow = { key: string; value: string };
export type ConfigError = "keyMissing" | "keyInvalid" | "keyDuplicate" | "valueTooLong";

/** The checks the fleet service makes; a row with neither key nor value is ignored. */
export function validateConfig(rows: ConfigRow[]): { errors: (ConfigError | null)[]; tooMany: boolean; config: Record<string, string> | null } {
  const seen = new Set<string>();
  const config: Record<string, string> = {};
  let count = 0;
  const errors = rows.map((r): ConfigError | null => {
    if (r.key === "" && r.value === "") return null;
    count++;
    if (r.key === "") return "keyMissing";
    if (!CONFIG_KEY.test(r.key)) return "keyInvalid";
    if (seen.has(r.key)) return "keyDuplicate";
    seen.add(r.key);
    if (new TextEncoder().encode(r.value).length > CONFIG_MAX_VALUE_BYTES) return "valueTooLong";
    config[r.key] = r.value;
    return null;
  });
  const tooMany = count > CONFIG_MAX_KEYS;
  return { errors, tooMany, config: tooMany || errors.some(Boolean) ? null : config };
}

import { describe, expect, it } from "vitest";
import { differs, overallStatus, sortVersions, versionCounts, versionsSchema, type ServiceVersion } from "./versions";

const sv = (service: string, state: ServiceVersion["state"], release = "1.4.0"): ServiceVersion => ({
  service,
  layer: "applications",
  release,
  commit: "abc",
  inputs: "",
  read_at: "2026-12-06T00:00:00Z",
  answered: state !== "unreachable",
  state,
});

describe("versions", () => {
  const list = [sv("qc", "current"), sv("asl", "carried"), sv("ingest", "unreachable"), sv("alarms", "current"), sv("thermal", "skewed", "1.3.0"), sv("broadcast", "skewed", "1.3.0")];

  it("puts skewed, then unreachable, then carried services first, by name within each", () => {
    expect(sortVersions(list).map((s) => s.service)).toEqual(["broadcast", "thermal", "ingest", "asl", "alarms", "qc"]);
  });

  it("counts the services on the platform release, carried images included", () => {
    expect(versionCounts(list)).toEqual({ skewed: 2, unreachable: 1, unknown: 0, carried: 1, current: 2, total: 6, onRelease: 3 });
    expect(list.filter(differs).map((s) => s.service).sort()).toEqual(["broadcast", "ingest", "thermal"]);
  });

  it("weighs unreachable over skewed, and nothing read as unknown", () => {
    expect(overallStatus(list)).toBe("stopped");
    expect(overallStatus(list.filter((s) => s.state !== "unreachable"))).toBe("late");
    expect(overallStatus([sv("qc", "current"), sv("asl", "carried")])).toBe("ok");
    expect(overallStatus([sv("qc", "current"), sv("mlpicker", "unknown")])).toBe("unknown");
    expect(sortVersions([sv("qc", "current"), sv("mlpicker", "unknown"), sv("ingest", "unreachable")]).map((s) => s.service)).toEqual(["ingest", "mlpicker", "qc"]);
    expect(overallStatus([])).toBe("unknown");
  });

  it("reads the health service's answer, a service that never answered without a read time", () => {
    const v = versionsSchema.parse({ at: "2026-12-06T00:00:00Z", release: "", services: [{ ...sv("x", "unreachable"), read_at: undefined }] });
    expect(v.services[0]!.read_at).toBeUndefined();
    expect(versionsSchema.parse({ at: "2026-12-06T00:00:00Z", release: "", services: null }).services).toEqual([]);
  });
});

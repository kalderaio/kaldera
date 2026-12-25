import { describe, expect, it } from "vitest";
import { PLATFORM_SERVICES } from "@openkaldera/sdk";
import { appendLatency, DATA_PATH, downstream, GROUPS, groupOf, linkState, probeState } from "./model";

describe("service health", () => {
  it("puts every platform service in exactly one group, and every data-path node is a service", () => {
    const grouped = GROUPS.flatMap((g) => [...g.services]);
    expect(new Set(grouped).size).toBe(grouped.length);
    for (const s of PLATFORM_SERVICES) expect(grouped).toContain(s.id);
    for (const n of DATA_PATH.nodes) expect(PLATFORM_SERVICES.map((s) => s.id)).toContain(n.id);
    expect(groupOf("something-new")).toBe("platform");
  });
  it("reads probes and links: a failed source stops the link, a failed target leaves it unknown", () => {
    expect(probeState({ loading: false, readiness: "ready" })).toBe("ok");
    expect(probeState({ loading: false, readiness: "not_ready" })).toBe("stopped");
    expect(probeState({ loading: false, readiness: "not_answering" })).toBe("stopped");
    expect(probeState({ loading: false, readiness: "restarting" })).toBe("late");
    expect(probeState({ loading: true, readiness: "not_answering" })).toBe("unknown");
    expect(linkState("late", "ok")).toBe("late");
    expect(linkState("stopped", "ok")).toBe("stopped");
    expect(linkState("ok", "stopped")).toBe("unknown");
    expect(linkState("ok", "ok")).toBe("ok");
  });
  it("names what a failing service takes down with it", () => {
    expect(downstream("ingest").sort()).toEqual(["dataapi", "fdsnws", "projector", "qc", "seedlink", "wavearchive"]);
    expect(downstream("projector")).toEqual(["dataapi"]);
    expect(downstream("iam")).toEqual([]);
  });
  it("keeps one latency sample per probe, failures as gaps", () => {
    const h = appendLatency([], { at: 1000, ms: 4 });
    expect(appendLatency(h, { at: 1000, ms: 5 })).toBe(h);
    expect(appendLatency(h, { at: 2000, ms: null }).map((x) => x.ms)).toEqual([4, null]);
    expect(appendLatency(h, { at: 0, ms: 1 })).toBe(h);
  });
});

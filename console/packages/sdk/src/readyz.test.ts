import { describe, expect, it } from "vitest";
import { parseReadyz } from "./queries";

describe("readiness", () => {
  it("is ready on 200, restarting while draining, and names the failing checks otherwise", () => {
    expect(parseReadyz(200, "ok")).toEqual({ ok: true, readiness: "ready", checks: [] });
    expect(parseReadyz(503, "shutting down\n")).toEqual({ ok: false, readiness: "restarting", checks: [] });
    expect(parseReadyz(503, "not ready: state: dial tcp 10.0.0.5:5432: connect: connection refused; clickhouse: timeout")).toEqual({
      ok: false,
      readiness: "not_ready",
      checks: [
        { name: "state", error: "dial tcp 10.0.0.5:5432: connect: connection refused" },
        { name: "clickhouse", error: "timeout" },
      ],
    });
    expect(parseReadyz(502, "Bad Gateway")).toEqual({ ok: false, readiness: "not_ready", checks: [] });
  });
});

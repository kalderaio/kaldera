import { afterEach, describe, expect, it, vi } from "vitest";
import { setToken } from "@openkaldera/sdk";
import { acknowledgeAlert } from "./alerts";

const acknowledged = {
  id: "al-1",
  name: "//events.openkaldera.org/alerts/al-1",
  volcano: "volcano1",
  rule_id: "vt-swarm",
  display_name: "VT swarm",
  severity: "warning",
  measure: "count",
  types: ["VTA", "VTB"],
  window_s: 3600,
  threshold: 5,
  state: "firing",
  started_at: "2026-12-05T01:00:00Z",
  updated_at: "2026-12-05T01:10:00Z",
  resolved_at: null,
  value: 7,
  peak: 7,
  event_ids: ["e1", "e2"],
  acknowledged_by: "analyst@kaldera.local",
  acknowledged_at: "2026-12-05T01:11:00Z",
};

describe("acknowledging an alert", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("posts to the alert and reads back the alert, not an event", async () => {
    setToken("test-token");
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(acknowledged), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const a = await acknowledgeAlert("al-1");
    expect(a.acknowledged_by).toBe("analyst@kaldera.local");
    expect(a.state).toBe("firing");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/events/v1/alerts/al-1/acknowledge");
    expect(init.method).toBe("POST");
  });
});

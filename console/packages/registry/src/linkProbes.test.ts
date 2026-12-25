import { describe, expect, it } from "vitest";
import type { GatewayLink, GatewayReport } from "@openkaldera/sdk";
import { linkProbes } from "./linkProbes";

const NOW = Date.parse("2026-11-28T00:10:00Z");
const iso = (secondsAgo: number) => new Date(NOW - secondsAgo * 1000).toISOString();
const link = (link_id: string, up: boolean, over: Partial<GatewayLink> = {}): GatewayLink => ({
  link_id,
  target: "192.0.2.1:80",
  up,
  since: iso(300),
  rtt_ms: up ? 20 : null,
  loss: up ? 0 : 1,
  signal: null,
  ...over,
});

function report(id: string, links: GatewayLink[], online = true, receivedAgo = 2): GatewayReport {
  return {
    id,
    name: "",
    online,
    received_at: iso(receivedAgo),
    desired_version: "",
    status: {
      gateway_id: id,
      desired_version: "",
      sources: [],
      conditions: [],
      counters: {},
      buffer_pending_bytes: 0,
      streams: [],
      unmapped: [],
      status_text: {},
      links,
    },
  };
}

describe("link probes", () => {
  it("is up or down as the gateway sees it, and absent when no gateway probes it", () => {
    const m = linkProbes([report("a", [link("l1", true, { rtt_ms: 14, loss: 0.1 }), link("l2", false)])], NOW);
    expect(m.get("l1")).toMatchObject({ status: "ok", rttMs: 14, loss: 0.1, gateways: ["a"] });
    expect(m.get("l2")).toMatchObject({ status: "stopped", rttMs: null, loss: 1 });
    expect(m.has("l3")).toBe(false);
  });

  it("is up when any reporting gateway sees it up, down only when all fail", () => {
    const m = linkProbes(
      [
        report("a", [link("l1", false), link("l2", false)]),
        report("b", [link("l1", true, { rtt_ms: 40 }), link("l2", false, { since: iso(900) })]),
      ],
      NOW,
    );
    expect(m.get("l1")).toMatchObject({ status: "ok", rttMs: 40, gateways: ["a", "b"] });
    expect(m.get("l2")).toMatchObject({ status: "stopped", since: iso(900) });
  });

  it("ignores gateways that stopped reporting, and is unknown when only they probe the link", () => {
    const m = linkProbes([report("old", [link("l1", true), link("l2", false)], true, 120), report("a", [link("l2", false)])], NOW);
    expect(m.get("l1")).toMatchObject({ status: "unknown", rttMs: null, gateways: ["old"] });
    expect(m.get("l2")).toMatchObject({ status: "stopped", gateways: ["a", "old"] });
    expect(linkProbes([report("off", [link("l1", true)], false)], NOW).get("l1")?.status).toBe("unknown");
  });
});

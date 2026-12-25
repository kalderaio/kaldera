import { describe, expect, it } from "vitest";
import type { NetworkDocument } from "@openkaldera/registry";
import { agentSettings, stationsNeedingToken } from "./model";

const doc = {
  sites: [
    { id: "a", kind: "station", code: "ST01", display_name: "Summit" },
    { id: "b", kind: "station", code: "ST03", display_name: "South" },
    { id: "c", kind: "station", code: "ST09", display_name: "Gone", retired_at: "2026-01-01T00:00:00Z" },
    { id: "d", kind: "post", code: "", display_name: "Pos" },
  ],
} as unknown as NetworkDocument;

describe("stations to register", () => {
  it("lists stations without a valid device token first, and leaves retired ones out", () => {
    const now = Date.parse("2026-11-28T00:00:00Z");
    const tokens = [
      { subject: "ST01", kind: "device", expires_at: "2027-01-01T00:00:00Z" },
      { subject: "ST03", kind: "device", expires_at: "2026-01-01T00:00:00Z" }, // expired
      { subject: "ST03", kind: "service", expires_at: "2027-01-01T00:00:00Z" }, // not a device token
    ];
    expect(stationsNeedingToken(doc, tokens, now)).toEqual([
      { code: "ST03", name: "South", hasToken: false },
      { code: "ST01", name: "Summit", hasToken: true },
    ]);
  });
});

it("writes the agent's settings for a station", () => {
  expect(agentSettings("ST07", { token: "token", ingest: "ingest", device: "device" }).split("\n")).toEqual([
    "STATION_ID=ST07",
    "DEVICE_TOKEN=<token>",
    "INGEST_URL=<ingest>",
    "DEVICE_URL=<device>",
  ]);
});

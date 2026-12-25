import { describe, expect, it } from "vitest";
import { acquisitionPatch, acquisitionProblems, endpointProblem, suggestedLinks } from "./acquisition";
import type { AcquisitionInput } from "./api";
import { networkDocSchema, type Acquisition } from "./schema";

const input = (over: Partial<AcquisitionInput> = {}): AcquisitionInput => ({
  display_name: "ST01 tilt",
  instrument_ids: ["ins-1"],
  host_asset_id: "ast-pc",
  method: "agent-driver",
  station_code: "ST01",
  protocol: "modbus-tcp",
  endpoint: "10.20.1.15:502",
  link_ids: [],
  output: "platform",
  state: "managed",
  ...over,
});

describe("acquisition rules", () => {
  it("accepts a valid agent acquisition", () => {
    expect(acquisitionProblems(input())).toEqual([]);
  });

  it("requires the platform as output for the agent and gateways", () => {
    expect(acquisitionProblems(input({ output: "database" }))).toEqual(["acqPlatformOutput"]);
    expect(acquisitionProblems(input({ method: "gateway", output: "file" }))).toEqual(["acqPlatformOutput"]);
    expect(acquisitionProblems(input({ method: "legacy-script", state: "legacy", output: "database", station_code: "" }))).toEqual([]);
  });

  it("refuses a managed legacy script", () => {
    expect(acquisitionProblems(input({ method: "legacy-script", output: "database" }))).toEqual(["acqManagedLegacy"]);
  });

  it("requires a station code unless legacy", () => {
    expect(acquisitionProblems(input({ station_code: " " }))).toEqual(["acqStationRequired"]);
    expect(acquisitionProblems(input({ method: "legacy-script", state: "legacy", station_code: "" }))).toEqual([]);
  });

  it("requires a name, an instrument and a computer", () => {
    expect(acquisitionProblems(input({ display_name: " ", instrument_ids: [], host_asset_id: "" }))).toEqual(["acqNameRequired", "acqInstrumentRequired", "acqHostRequired"]);
  });

  it("checks the endpoint: host:port or a serial port, never credentials", () => {
    expect(endpointProblem("")).toBeNull();
    expect(endpointProblem("10.0.0.5:502")).toBeNull();
    expect(endpointProblem("logger.local:4001")).toBeNull();
    expect(endpointProblem("serial:/dev/ttyUSB0")).toBeNull();
    expect(endpointProblem("serial:COM3")).toBeNull();
    expect(endpointProblem("admin:secret@10.0.0.5:502")).toBe("acqEndpointCredentials");
    expect(endpointProblem("http://u:p@10.0.0.5/")).toBe("acqEndpointCredentials");
    expect(endpointProblem("10.0.0.5")).toBe("acqEndpointFormat");
    expect(endpointProblem("10.0.0.5:70000")).toBe("acqEndpointFormat");
    expect(endpointProblem("http://10.0.0.5:80")).toBe("acqEndpointFormat");
  });
});

const doc = networkDocSchema.parse({
  organization: { id: "o", display_name: "O" },
  sites: [
    { id: "st", kind: "station", display_name: "ST01", code: "ST01", placement: { kind: "geo" }, classification: "public", planned_only: false },
    { id: "post", kind: "post", display_name: "Post", placement: { kind: "geo" }, classification: "public", planned_only: false },
    { id: "office", kind: "office", display_name: "Office", placement: { kind: "geo" }, classification: "public", planned_only: false },
    { id: "room", kind: "room", display_name: "Server room", parent_id: "office", placement: { kind: "local" }, classification: "public", planned_only: false },
  ],
  instruments: [{ id: "ins-1", site_id: "st", kind: "tiltmeter", model: "T", serial: "1", placement: { kind: "local" } }],
  links: [
    { id: "l-st", kind: "radio", from_site_id: "st", to_site_id: "post" },
    { id: "l-post", kind: "radio", from_site_id: "post", to_site_id: "office" },
    { id: "l-far", kind: "radio", from_site_id: "x", to_site_id: "y" },
  ],
  assets: [{ id: "ast-pc", asset_tag: "AST-1", kind: "edge-computer", model: "PC", serial: "", lifecycle: "installed", site_id: "room", placement: { kind: "room" }, os: "linux" }],
});

describe("suggested links", () => {
  it("suggests links at the instruments' place and at the computer's building", () => {
    expect(suggestedLinks(doc, ["ins-1"], "ast-pc").sort()).toEqual(["l-post", "l-st"]);
    expect(suggestedLinks(doc, [], "")).toEqual([]);
  });
});

describe("acquisition patch", () => {
  const stored: Acquisition = { id: "a", name: "", display_name: "ST01 tilt", instrument_ids: ["ins-1"], host_asset_id: "ast-pc", method: "agent-driver", station_code: "ST01", protocol: "modbus-tcp", endpoint: "", link_ids: [], output: "platform", output_detail: "", software: "", state: "managed", notes: "" };
  it("sends only what changed, and leaves a hidden endpoint alone", () => {
    expect(acquisitionPatch(stored, { ...input(), endpoint: "", output_detail: "", software: "", notes: "" })).toEqual({});
    expect(acquisitionPatch(stored, { ...input(), endpoint: "", link_ids: ["l-st"], notes: "moved" })).toEqual({ link_ids: ["l-st"], notes: "moved" });
  });
});

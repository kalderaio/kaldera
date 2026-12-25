import { describe, expect, it } from "vitest";
import type { NetworkDocument, Site } from "@openkaldera/registry";
import type { LinkProbe } from "../linkProbes";
import { busyEquipment, carriedBy, historyOf, linkRows, linksState, placeRows, stationRows, type ProbeMap, type StatusMap } from "./model";

const geo = { kind: "geo" as const, lon: 100.4, lat: -7.5 };
const site = (s: Partial<Site> & Pick<Site, "id" | "kind" | "display_name">): Site => ({
  name: "", station_name: "", roles: [], parent_id: "", owner_unit_id: "", monitors: [], network_code: "XX", code: "", disciplines: [], plan: null,
  placement: geo, classification: "restricted", planned_only: false, ...s,
});

const base = () =>
  ({
    sites: [
      site({ id: "office", kind: "office", display_name: "Kantor", roles: ["operations-centre"] }),
      site({ id: "server", kind: "room", display_name: "Server room", parent_id: "office" }),
      site({ id: "alpha", kind: "post", display_name: "Pos Alpha", roles: ["staffed-post", "telemetry-hub"] }),
      site({ id: "echo", kind: "post", display_name: "Pos Echo", roles: ["staffed-post"] }),
      site({ id: "old", kind: "post", display_name: "Pos Lama", retired_at: "2026-01-01T00:00:00Z" }),
      site({ id: "st01", kind: "station", display_name: "Summit", code: "ST01", roles: ["instrument-host"] }),
      site({ id: "st02", kind: "station", display_name: "East", code: "ST02", roles: ["instrument-host"] }),
      site({ id: "st09", kind: "station", display_name: "Gone", code: "ST09", retired_at: "2026-01-01T00:00:00Z" }),
    ],
    links: [
      { id: "l1", kind: "radio", from_site_id: "st01", to_site_id: "alpha", probe: null },
      { id: "l2", kind: "cellular", from_site_id: "alpha", to_site_id: "office", probe: null },
      { id: "l3", kind: "radio", from_site_id: "st02", to_site_id: "echo", probe: null },
    ],
    instruments: [{ id: "i1", site_id: "st01" }],
    assets: [
      { id: "a1", asset_tag: "AST-1", site_id: "server", lifecycle: "installed" },
      { id: "a2", asset_tag: "AST-2", site_id: "office", lifecycle: "decommissioned" },
    ],
    events: [
      { object_type: "site", object_id: "echo", kind: "created" },
      { object_type: "site", object_id: "echo", kind: "visit" },
    ],
    attachments: [],
    datasets: [],
    manual_observations: [],
  }) as unknown as NetworkDocument;

const status: StatusMap = new Map([["ST01", "online"]]);
const probe = (s: LinkProbe["status"]): LinkProbe => ({ status: s, rttMs: 1, loss: 0, since: null, gateways: ["a"], target: null });

describe("stations", () => {
  it("lists stations in use with their first hop, and retired ones only on request", () => {
    const rows = stationRows(base(), status, { q: "", status: "", via: "", retired: false });
    expect(rows.map((r) => [r.site.code, r.status, r.via?.id])).toEqual([
      ["ST01", "online", "alpha"],
      ["ST02", "never_seen", "echo"],
    ]);
    expect(stationRows(base(), status, { q: "", status: "", via: "", retired: true }).at(-1)?.site.code).toBe("ST09");
  });

  it("filters by status, by the post they pass through, and by text", () => {
    expect(stationRows(base(), status, { q: "", status: "online", via: "", retired: false }).map((r) => r.site.code)).toEqual(["ST01"]);
    expect(stationRows(base(), status, { q: "", status: "", via: "echo", retired: false }).map((r) => r.site.code)).toEqual(["ST02"]);
    expect(stationRows(base(), status, { q: "alpha", status: "", via: "", retired: false }).map((r) => r.site.code)).toEqual(["ST01"]);
  });
});

describe("places", () => {
  it("lists posts and offices with the stations they relay and their rooms", () => {
    const rows = placeRows(base(), { q: "", kind: "", role: "", retired: false });
    expect(rows.map((r) => r.site.id)).toEqual(["alpha", "echo", "office"]);
    expect(rows[0]!.relays.map((s) => s.code)).toEqual(["ST01"]);
    expect(rows[2]!.rooms.map((s) => s.id)).toEqual(["server"]);
    expect(placeRows(base(), { q: "", kind: "", role: "telemetry-hub", retired: false }).map((r) => r.site.id)).toEqual(["alpha"]);
    expect(placeRows(base(), { q: "", kind: "post", role: "", retired: true }).map((r) => r.site.id)).toEqual(["alpha", "echo", "old"]);
  });
});

describe("delete or retire", () => {
  it("says what history a place has; none means it was registered by mistake", () => {
    expect(historyOf(base(), "st01")).toEqual(["instruments", "links"]);
    expect(historyOf(base(), "echo")).toEqual(["links", "log"]);
    expect(historyOf(base(), "old")).toEqual([]);
  });

  it("finds equipment still in use at a place or its rooms", () => {
    expect(busyEquipment(base(), "office").map((a) => a.asset_tag)).toEqual(["AST-1"]);
  });
});

describe("links", () => {
  it("knows which stations depend on a link", () => {
    const d = base();
    expect(carriedBy(d, d.links[1]!).map((s) => s.code)).toEqual(["ST01"]);
  });

  it("lists down links first and filters by state", () => {
    const probes: ProbeMap = new Map([["l1", probe("ok")], ["l3", probe("stopped")]]);
    const rows = linkRows(base(), probes, { q: "", kind: "", state: "" });
    expect(rows.map((r) => [r.link.id, r.state])).toEqual([["l3", "stopped"], ["l1", "ok"], ["l2", "unprobed"]]);
    expect(linkRows(base(), probes, { q: "", kind: "cellular", state: "" }).map((r) => r.link.id)).toEqual(["l2"]);
    expect(linkRows(base(), probes, { q: "echo", kind: "", state: "" }).map((r) => r.link.id)).toEqual(["l3"]);
  });

  it("gives a station its worst link state", () => {
    expect(linksState(base(), "st02", new Map([["l3", probe("stopped")]]))).toBe("stopped");
    expect(linksState(base(), "st01", new Map())).toBe("unprobed");
    expect(linksState(base(), "old", new Map())).toBe("none");
  });
});

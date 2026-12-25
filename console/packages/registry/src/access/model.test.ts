import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { Grant } from "@openkaldera/sdk";
import { accessByPrincipal, accessSummary, directBindings, draftPrincipal, filterAccess, PEOPLE_ONLY_TYPES, SHAREABLE_ROLES, validateShare } from "./model";
import { stationResource } from "./names";

const ST01 = "//registry.openkaldera.org/volcanoes/volcano1/stations/ST01";
const VOLCANO = "//registry.openkaldera.org/volcanoes/volcano1";
const PLATFORM = "//iam.openkaldera.org/platform";

const g = (principal: string, roles: string[], source: Partial<Grant["source"]>, valid_until: string | null = null): Grant => ({
  principal,
  roles,
  valid_until,
  source: { resource: ST01, object: "station:ST01", role: roles[0]!, group: "", inherited: false, ...source },
});

describe("accessByPrincipal", () => {
  const grants = [
    g("user:ana@x", ["owner", "operator", "viewer"], { role: "owner" }),
    g("user:ana@x", ["viewer"], { role: "viewer", group: "group:interns" }),
    g("group:interns", ["viewer"], { role: "viewer" }, "2026-12-31T00:00:00Z"),
    g("user:budi@x", ["viewer"], { role: "viewer", group: "group:interns" }, "2026-12-31T00:00:00Z"),
    g("user:budi@x", ["viewer"], { resource: VOLCANO, object: "volcano:volcano1", role: "viewer", inherited: true }),
    g("user:admin@x", ["owner", "operator", "viewer", "precise_location_reader"], { resource: PLATFORM, object: "platform:kaldera", role: "admin", inherited: true }),
    g("user:*", ["viewer"], { resource: PLATFORM, role: "viewer", inherited: true }),
    g("device:ST01", ["device"], { role: "device" }),
    g("service:fleet", ["operator", "viewer"], { resource: PLATFORM, role: "operator", inherited: true }),
  ];
  const list = accessByPrincipal(grants, ST01);
  const of = (p: string) => list.find((a) => a.principal === p)!;

  it("lists each principal once, broadest role first", () => {
    expect(list.map((a) => a.principal)).toEqual(["user:admin@x", "user:ana@x", "service:fleet", "user:*", "group:interns", "user:budi@x", "device:ST01"]);
    expect(of("device:ST01").kind).toBe("device");
  });

  it("marks the roles that only come with a broader one as implied", () => {
    expect(of("user:ana@x").roles.map((r) => [r.role, r.implied])).toEqual([["owner", false], ["operator", true], ["viewer", false]]);
    expect(of("user:admin@x").roles.filter((r) => !r.implied).map((r) => r.role)).toEqual(["owner"]);
    expect(of("service:fleet").roles.map((r) => [r.role, r.implied])).toEqual([["operator", false], ["viewer", true]]);
  });

  it("keeps every grant with what it gives here, given here first, and the soonest end", () => {
    expect(of("user:ana@x").grants.map((s) => [s.kind, s.role, s.gives])).toEqual([
      ["direct", "owner", ["owner", "operator", "viewer"]],
      ["group", "viewer", ["viewer"]],
    ]);
    expect(of("user:budi@x").grants).toEqual([
      { kind: "group", group: "group:interns", role: "viewer", resource: ST01, inherited: false, validUntil: "2026-12-31T00:00:00Z", gives: ["viewer"] },
      { kind: "inherited", role: "viewer", resource: VOLCANO, validUntil: null, gives: ["viewer"] },
    ]);
    expect(of("user:budi@x").validUntil).toBe("2026-12-31T00:00:00Z");
    expect(of("user:admin@x").grants[0]).toMatchObject({ kind: "inherited", role: "admin", resource: PLATFORM });
    expect(of("user:ana@x").roles.find((r) => r.role === "viewer")!.sources.map((s) => s.kind)).toEqual(["direct", "group"]);
  });

  it("counts holders per role and principals per kind", () => {
    const s = accessSummary(list);
    expect(s.roles).toEqual([
      { role: "owner", count: 2 },
      { role: "operator", count: 3 },
      { role: "viewer", count: 6 },
      { role: "precise_location_reader", count: 1 },
      { role: "device", count: 1 },
    ]);
    expect(s.kinds).toEqual({ all: 7, people: 4, groups: 1, machines: 2 });
  });

  it("filters by role, kind and text, and sorts by name", () => {
    const f = { role: null, kind: "all" as const, query: "", sort: "role" as const };
    expect(filterAccess(list, { ...f, role: "operator" }).map((a) => a.principal)).toEqual(["user:admin@x", "user:ana@x", "service:fleet"]);
    expect(filterAccess(list, { ...f, kind: "machines" }).map((a) => a.principal)).toEqual(["service:fleet", "device:ST01"]);
    expect(filterAccess(list, { ...f, kind: "groups" }).map((a) => a.principal)).toEqual(["group:interns"]);
    const names = (p: string) => (p === "group:interns" ? "Interns 2026" : p.slice(p.indexOf(":") + 1));
    expect(filterAccess(list, { ...f, query: "interns 2026" }, names).map((a) => a.principal)).toEqual(["user:ana@x", "group:interns", "user:budi@x"]);
    expect(filterAccess(list, { ...f, kind: "people", sort: "name" }, names).map((a) => a.principal)).toEqual(["user:*", "user:admin@x", "user:ana@x", "user:budi@x"]);
  });

  it("offers for withdrawal only what was given on the resource itself", () => {
    expect(directBindings(grants, ST01)).toEqual([
      { principal: "user:ana@x", role: "owner", validUntil: null },
      { principal: "group:interns", role: "viewer", validUntil: "2026-12-31T00:00:00Z" },
      { principal: "device:ST01", role: "device", validUntil: null },
    ]);
  });
});

describe("validateShare", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  const ok = { kind: "user" as const, principal: "Ana@Example.org", role: "viewer", until: "" };

  it("accepts a person or a group with a role of the resource's type", () => {
    expect(validateShare(ok, ST01, now)).toEqual({});
    expect(validateShare({ ...ok, kind: "group", principal: "interns-2026" }, ST01, now)).toEqual({});
    expect(draftPrincipal(ok)).toBe("user:ana@example.org");
    expect(draftPrincipal({ kind: "group", principal: "group:interns" })).toBe("group:interns");
  });

  it("names each problem", () => {
    expect(validateShare({ ...ok, principal: "" }, ST01, now)).toEqual({ principal: "required" });
    expect(validateShare({ ...ok, principal: "ana" }, ST01, now)).toEqual({ principal: "email" });
    expect(validateShare({ ...ok, kind: "group", principal: "Interns!" }, ST01, now)).toEqual({ principal: "groupId" });
    expect(validateShare({ ...ok, kind: "group", principal: "interns" }, "//iam.openkaldera.org/groups/staff", now)).toEqual({ principal: "groupNotAllowed", role: "role" });
    expect(validateShare({ ...ok, role: "analyst" }, ST01, now)).toEqual({ role: "role" });
    expect(validateShare({ ...ok, role: "" }, ST01, now)).toEqual({ role: "required" });
    expect(validateShare({ ...ok, until: "2026-11-28" }, ST01, now)).toEqual({ until: "past" });
    expect(validateShare({ ...ok, until: "2026-12-01" }, ST01, now)).toEqual({});
  });
});

describe("SHAREABLE_ROLES", () => {
  it("matches the relations the authorization model lets people and groups hold", () => {
    const model = readFileSync(resolve(__dirname, "../../../../../contracts/authz/model.fga"), "utf8");
    const want: Record<string, string[]> = {};
    const groupsOk: Record<string, boolean> = {};
    let type = "";
    for (const line of model.split("\n")) {
      const t = /^type (\w+)/.exec(line);
      if (t) type = t[1]!;
      const r = /^\s+define (\w+): \[([^\]]*)\]/.exec(line);
      if (!r || !type) continue;
      const accepts = r[2]!.split(",").map((s) => s.trim());
      if (!accepts.includes("user with valid_until")) continue;
      (want[type] ??= []).push(r[1]!);
      groupsOk[type] = (groupsOk[type] ?? false) || accepts.includes("group#member");
    }
    expect(Object.fromEntries(Object.entries(SHAREABLE_ROLES).map(([k, v]) => [k, [...v].sort()]))).toEqual(
      Object.fromEntries(Object.entries(want).map(([k, v]) => [k, v.sort()])),
    );
    expect([...PEOPLE_ONLY_TYPES].sort()).toEqual(Object.keys(groupsOk).filter((k) => !groupsOk[k]).sort());
  });
});

describe("stationResource", () => {
  it("prefers the name the registry gives the station", () => {
    expect(stationResource({ sites: [{ kind: "station", code: "ST01", station_name: ST01, monitors: [] }] } as never, "ST01")).toBe(ST01);
  });
});

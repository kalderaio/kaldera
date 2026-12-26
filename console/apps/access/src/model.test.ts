import { dayEnd } from "@openkaldera/app-sdk";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PLATFORM_NAME } from "@openkaldera/sdk";
import {
  bindingsByResource,
  buildResource,
  dateValue,
  eventsFor,
  expiringMembers,
  expiringSoon,
  expiryState,
  groupIdFrom,
  groupsOf,
  normalisePrincipal,
  pickResource,
  PICKABLE_TYPES,
  presetParams,
  resourceFields,
  tokenState,
  validateCheck,
  validTokenSubject,
  type AuditEvent,
} from "./model";
import { PERMISSION_NAMES } from "@openkaldera/app-sdk";

const NOW = Date.parse("2026-11-28T12:00:00Z");
const iso = (s: number) => new Date(NOW - s * 1000).toISOString();
const ev = (ago: number, actor: string, action: string, target: string, detail = ""): AuditEvent => ({ at: iso(ago), actor, action, target, detail });
const STATION = "//registry.openkaldera.org/volcanoes/volcano1/stations/ST01";

describe("expiry", () => {
  it("uses the shared states: expired stops, the last hour is late, unknown is grey", () => {
    expect(expiryState(iso(-7200), NOW)).toBe("ok");
    expect(expiryState(iso(-1800), NOW)).toBe("late");
    expect(expiryState(iso(5), NOW)).toBe("stopped");
    expect(expiryState(null, NOW)).toBe("unknown");
  });
});

describe("audit", () => {
  it("collects what a person did and what was done to them, by email or full name, newest first", () => {
    const log = [ev(30, "user:admin@x", "token.issue", "//iam.openkaldera.org/services/rsam"), ev(600, "user:admin@x", "user.create", "//iam.openkaldera.org/users/ana@x"), ev(90_000, "ana@x", "binding.set", STATION)];
    expect(eventsFor(log, "ana@x").map((e) => e.action)).toEqual(["user.create", "binding.set"]);
  });
});

describe("tokens", () => {
  it("are revoked (stopped) when revoked, whatever their expiry; otherwise expiry decides", () => {
    expect(tokenState({ expires_at: iso(-86400), revoked_at: iso(5) }, NOW)).toEqual({ state: "stopped", revoked: true });
    expect(tokenState({ expires_at: iso(-600) }, NOW)).toEqual({ state: "late", revoked: false });
    expect(tokenState({ expires_at: "9999-12-31T00:00:00Z", never_expires: true }, NOW)).toEqual({ state: "ok", revoked: false });
  });
  it("name a service or a device as IAM accepts them", () => {
    expect(validTokenSubject("service", "rsam")).toBe(true);
    expect(validTokenSubject("service", "RSAM")).toBe(false);
    expect(validTokenSubject("device", "ST01")).toBe(true);
    expect(validTokenSubject("device", "gw-dev-a")).toBe(true);
    expect(validTokenSubject("device", "ST 01")).toBe(false);
  });
});

describe("groups", () => {
  const day = 86_400_000;
  const interns = { id: "g-interns", display_name: "Interns", members: [{ user: "ana@x", expires_at: new Date(NOW + 3 * day).toISOString() }] };
  const past = { id: "g-old", display_name: "Old project", members: [{ user: "ana@x", expires_at: new Date(NOW - day).toISOString() }] };
  const guests = { id: "g-guests", display_name: "", members: [{ user: "budi@x", expires_at: null }] };

  it("lists accounts and memberships ending within a week, soonest first", () => {
    const users = [
      { email: "ana@x", expires_at: new Date(NOW + 6 * day).toISOString() },
      { email: "budi@x", expires_at: new Date(NOW + 30 * day).toISOString() },
      { email: "gone@x", expires_at: new Date(NOW - day).toISOString() },
    ];
    const soon = expiringSoon(users, [interns, past, guests], NOW);
    expect(soon.map((e) => `${e.kind}:${e.user}:${e.group?.name ?? ""}`)).toEqual(["membership:ana@x:Interns", "account:ana@x:"]);
    expect(expiringMembers(interns, NOW)).toBe(1);
  });

  it("counts only memberships that have not ended", () => {
    expect(groupsOf("ana@x", [interns, past, guests], NOW).map((g) => g.id)).toEqual(["g-interns"]);
  });

  it("take an id from the name that IAM accepts", () => {
    expect(groupIdFrom("Interns 2026 (Semester 1)")).toBe("interns-2026-semester-1");
    expect(groupIdFrom("  External researcher ")).toBe("external-researcher");
  });

  it("convert date inputs to the end of the local day and back", () => {
    const at = dayEnd("2027-01-31")!;
    expect(dateValue(at)).toBe("2027-01-31");
    expect(dayEnd("")).toBeNull();
    expect(dateValue(null)).toBe("");
  });
});

describe("principals", () => {
  it("reads an email as a person and keeps the other kinds", () => {
    expect(normalisePrincipal("Ana@Obs.Example")).toBe("user:ana@obs.example");
    expect(normalisePrincipal("user:ana@x")).toBe("user:ana@x");
    expect(normalisePrincipal("group:interns-2026")).toBe("group:interns-2026");
    expect(normalisePrincipal("service:magnitude")).toBe("service:magnitude");
    expect(normalisePrincipal("device:ST01")).toBe("device:ST01");
    expect(normalisePrincipal("user:*")).toBe("user:*");
    expect(normalisePrincipal("ana")).toBeUndefined();
    expect(normalisePrincipal("group:Bad Id")).toBeUndefined();
    expect(normalisePrincipal("robot:x")).toBeUndefined();
    expect(normalisePrincipal("  ")).toBeUndefined();
  });
});

describe("resource picker", () => {
  it("offers the types that hold roles, with the ids each name needs", () => {
    expect(PICKABLE_TYPES).toContain("station");
    expect(PICKABLE_TYPES).toContain("catalogue");
    expect(PICKABLE_TYPES).not.toContain("attachment");
    expect(resourceFields("station")).toEqual(["volcano", "station"]);
    expect(resourceFields("platform")).toEqual([]);
  });

  it("builds a full name, or says which id is missing or wrong", () => {
    expect(buildResource({ type: "station", ids: { volcano: "volcano1", station: "ST01" } })).toEqual({ name: STATION });
    expect(buildResource({ type: "platform", ids: {} })).toEqual({ name: PLATFORM_NAME });
    expect(buildResource({ type: "station", ids: { volcano: "volcano1" } })).toEqual({ error: "missing", field: "station" });
    expect(buildResource({ type: "station", ids: { volcano: "mer/api", station: "ST01" } })).toEqual({ error: "invalid", field: "volcano" });
    expect(buildResource({ type: "nothing", ids: {} })).toEqual({ error: "type" });
  });

  it("takes a pasted full name apart", () => {
    expect(pickResource(STATION)).toEqual({ type: "station", ids: { volcano: "volcano1", station: "ST01" } });
    expect(pickResource("//events.openkaldera.org/catalogues/main/events/e1")).toEqual({ type: "event", ids: { catalogue: "main", event: "e1" } });
    expect(pickResource("not a name")).toBeUndefined();
  });
});

describe("the access check", () => {
  const ok = { name: STATION };
  it("asks about yourself when no principal is given", () => {
    expect(validateCheck({ principal: "", permission: "registry.stations.get", resource: ok }, PERMISSION_NAMES)).toEqual({});
  });
  it("names what is wrong", () => {
    expect(validateCheck({ principal: "nobody", permission: "", resource: { error: "missing", field: "station" } }, PERMISSION_NAMES)).toEqual({ principal: "invalid", permission: "required", resource: "missing" });
    expect(validateCheck({ principal: "ana@x", permission: "registry.stations.fly", resource: ok }, PERMISSION_NAMES)).toEqual({ permission: "unknown" });
  });
  it("knows every permission of the authorization model's table", () => {
    const yaml = readFileSync(resolve(__dirname, "../../../../contracts/authz/permissions.yaml"), "utf8");
    const names = [...yaml.matchAll(/^ {2}([a-z]+\.[A-Za-z]+\.[A-Za-z]+):/gm)].map((m) => m[1]);
    expect([...PERMISSION_NAMES].sort()).toEqual(names.sort());
  });
});

describe("bindings", () => {
  it("group a principal's bindings by resource, the platform first", () => {
    const g = bindingsByResource([
      { resource: STATION, role: "operator", principal: "user:ana@x", valid_until: null },
      { resource: PLATFORM_NAME, role: "viewer", principal: "group:interns", valid_until: null },
      { resource: STATION, role: "viewer", principal: "user:ana@x", valid_until: "2027-01-01T00:00:00Z" },
    ]);
    expect(g.map((x) => [x.resource, x.grants.map((b) => b.role)])).toEqual([
      [PLATFORM_NAME, ["viewer"]],
      [STATION, ["operator", "viewer"]],
    ]);
  });

  it("read a preset's listed resources and reject names of another type", () => {
    const preset = { bindings: [{ role: "viewer", resource: "", param: "stations", type: "station" }, { role: "app_user", resource: "//iam.openkaldera.org/apps/help", param: "", type: "" }] };
    expect(presetParams(preset, { stations: `${STATION}\n//registry.openkaldera.org/sites/s1` })).toEqual({
      resources: { stations: [STATION, "//registry.openkaldera.org/sites/s1"] },
      wrong: ["//registry.openkaldera.org/sites/s1"],
    });
    expect(presetParams(preset, {})).toEqual({ resources: { stations: [] }, wrong: [] });
  });
});

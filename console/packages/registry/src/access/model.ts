import { authzObject, parseName, PLATFORM_NAME, type Grant } from "@openkaldera/sdk";

/**
 * The roles a person or a group can be given on each type of resource, broadest first, as the authorization model
 * defines them (a test keeps this in step with it). Roles for services and devices are granted by administrators
 * in the Access app.
 */
export const SHAREABLE_ROLES: Readonly<Record<string, readonly string[]>> = {
  platform: ["admin", "owner", "reviewer", "analyst", "operator", "viewer", "precise_location_reader", "remote_access_requester", "log_reader", "app_user", "assistant_user"],
  group: ["owner", "member"],
  volcano: ["owner", "analyst", "operator", "viewer", "precise_location_reader", "remote_access_requester"],
  station: ["owner", "operator", "viewer", "precise_location_reader", "remote_access_requester"],
  stream: ["owner", "operator", "viewer"],
  site: ["owner", "operator", "viewer", "precise_location_reader"],
  asset: ["owner", "operator", "viewer"],
  instrument: ["owner", "operator", "viewer"],
  acquisition: ["owner", "operator", "viewer"],
  link: ["owner", "operator", "viewer"],
  dataset: ["owner", "operator", "viewer"],
  feed: ["owner", "operator", "viewer"],
  catalogue: ["owner", "reviewer", "analyst", "viewer"],
  event: ["owner", "reviewer", "analyst", "viewer"],
  app: ["owner", "app_user"],
  access_target: ["owner", "remote_access_requester"],
  program: ["owner", "operator", "viewer"],
  release: ["owner", "operator", "viewer"],
  rollout: ["owner", "operator", "viewer"],
};

/** Types whose roles go to people only, never to a group. */
export const PEOPLE_ONLY_TYPES: ReadonlySet<string> = new Set(["group"]);

/** The order roles are shown in: the broadest first, then the narrow relations. */
export const ROLE_ORDER = [
  "admin",
  "owner",
  "reviewer",
  "analyst",
  "operator",
  "viewer",
  "member",
  "app_user",
  "assistant_user",
  "precise_location_reader",
  "remote_access_requester",
  "log_reader",
  "editor",
  "author",
  "measurer",
  "locator",
  "classifier",
  "writer",
  "signaller",
  "downloader",
  "device",
];

export const roleRank = (role: string) => {
  const i = ROLE_ORDER.indexOf(role);
  return i < 0 ? ROLE_ORDER.length : i;
};

/** The authorization type of a full name ("station"), or "" for a name that cannot hold roles. */
export function authzTypeOf(name: string): string {
  const o = authzObject(name);
  return o ? o.slice(0, o.indexOf(":")) : "";
}

export function shareableRoles(name: string): readonly string[] {
  return SHAREABLE_ROLES[authzTypeOf(name)] ?? [];
}

export type PrincipalKind = "user" | "group" | "service" | "device" | "everyone";

export function principalKind(principal: string): PrincipalKind {
  if (principal === "user:*") return "everyone";
  const k = principal.slice(0, principal.indexOf(":"));
  return k === "group" || k === "service" || k === "device" ? k : "user";
}

/** The id part of a principal: an email, a group id, a service name or a device id. */
export const principalId = (principal: string) => principal.slice(principal.indexOf(":") + 1);

export type AccessSource =
  | { kind: "direct"; role: string; resource: string; validUntil: string | null }
  | { kind: "group"; group: string; role: string; resource: string; inherited: boolean; validUntil: string | null }
  | { kind: "inherited"; role: string; resource: string; validUntil: string | null };

/** One way a principal holds roles here, with the roles it gives on this resource, broadest first. */
export type AccessGrant = AccessSource & { gives: string[] };

/** A role a principal holds here; implied when it only comes along with a broader role of the same grant. */
export type HeldRole = { role: string; implied: boolean; sources: AccessGrant[] };

export type PrincipalAccess = { principal: string; kind: PrincipalKind; roles: HeldRole[]; grants: AccessGrant[]; validUntil: string | null };

function sourceOf(g: Grant, resource: string): AccessSource {
  const at = g.source.resource || resource;
  const role = g.source.role || g.roles[0] || "";
  if (g.source.group) return { kind: "group", group: g.source.group.replace(/#member$/, ""), role, resource: at, inherited: g.source.inherited, validUntil: g.valid_until };
  if (g.source.inherited) return { kind: "inherited", role, resource: at, validUntil: g.valid_until };
  return { kind: "direct", role, resource: at, validUntil: g.valid_until };
}

const kindRank: Record<PrincipalKind, number> = { everyone: 0, group: 1, user: 2, service: 3, device: 4 };
const sourceRank = (s: AccessSource) => (s.kind === "direct" ? 0 : s.kind === "group" ? 1 : 2);
const byRank = (a: string, b: string) => roleRank(a) - roleRank(b) || a.localeCompare(b);

/** The role a grant leads with here: the one granted, when it is a role of this resource, else its broadest. */
const leadRole = (gives: readonly string[], granted: string) => (gives.includes(granted) ? granted : ([...gives].sort(byRank)[0] ?? granted));

/**
 * Who has access to a resource, one entry per principal: the roles they hold here, broadest first, each marked
 * implied when it only comes with a broader role, and every grant it comes from (given here, as a member of a
 * group, or on a resource that contains this one) with the roles that grant gives.
 */
export function accessByPrincipal(grants: readonly Grant[], resource: string): PrincipalAccess[] {
  const by = new Map<string, Map<string, AccessGrant>>();
  for (const g of grants) {
    if (g.roles.length === 0) continue;
    const src = sourceOf(g, resource);
    const key = JSON.stringify(src);
    const list = by.get(g.principal) ?? new Map<string, AccessGrant>();
    const prev = list.get(key);
    list.set(key, { ...src, gives: [...new Set([...(prev?.gives ?? []), ...g.roles])].sort(byRank) });
    by.set(g.principal, list);
  }
  return [...by.entries()]
    .map(([principal, list]) => {
      const gs = [...list.values()].sort((a, b) => sourceRank(a) - sourceRank(b) || byRank(a.role, b.role));
      const roles = new Map<string, HeldRole>();
      for (const g of gs) {
        const lead = leadRole(g.gives, g.role);
        for (const role of g.gives) {
          const r = roles.get(role) ?? { role, implied: true, sources: [] };
          r.implied &&= role !== lead;
          r.sources.push(g);
          roles.set(role, r);
        }
      }
      const ends = gs.map((g) => g.validUntil).filter((v): v is string => !!v).sort();
      return { principal, kind: principalKind(principal), roles: [...roles.values()].sort((a, b) => byRank(a.role, b.role)), grants: gs, validUntil: ends[0] ?? null };
    })
    .sort((a, b) => byRank(a.roles[0]!.role, b.roles[0]!.role) || kindRank[a.kind] - kindRank[b.kind] || a.principal.localeCompare(b.principal));
}

export type KindFilter = "all" | "people" | "groups" | "machines";

export function kindGroup(kind: PrincipalKind): Exclude<KindFilter, "all"> {
  return kind === "group" ? "groups" : kind === "service" || kind === "device" ? "machines" : "people";
}

export type AccessFilter = { role: string | null; kind: KindFilter; query: string; sort: "role" | "name" };

/** The principals the filters keep; the query matches the shown name, the id and the groups access comes through. */
export function filterAccess(list: readonly PrincipalAccess[], f: AccessFilter, nameOf: (principal: string) => string = principalId): PrincipalAccess[] {
  const q = f.query.trim().toLowerCase();
  const out = list.filter(
    (p) =>
      (!f.role || p.roles.some((r) => r.role === f.role)) &&
      (f.kind === "all" || kindGroup(p.kind) === f.kind) &&
      (!q ||
        [nameOf(p.principal), p.principal, ...p.grants.flatMap((g) => (g.kind === "group" ? [g.group, nameOf(g.group)] : []))].some((s) => s.toLowerCase().includes(q))),
  );
  return f.sort === "name" ? [...out].sort((a, b) => nameOf(a.principal).localeCompare(nameOf(b.principal))) : out;
}

/** How many principals hold each role (broadest first) and how many there are of each kind. */
export function accessSummary(list: readonly PrincipalAccess[]): { roles: { role: string; count: number }[]; kinds: Record<KindFilter, number> } {
  const roles = new Map<string, number>();
  const kinds: Record<KindFilter, number> = { all: list.length, people: 0, groups: 0, machines: 0 };
  for (const p of list) {
    kinds[kindGroup(p.kind)]++;
    for (const r of p.roles) roles.set(r.role, (roles.get(r.role) ?? 0) + 1);
  }
  return { roles: [...roles.entries()].sort((a, b) => byRank(a[0], b[0])).map(([role, count]) => ({ role, count })), kinds };
}

/** The bindings made on the resource itself, which its owners can withdraw here. */
export function directBindings(grants: readonly Grant[], resource: string): { principal: string; role: string; validUntil: string | null }[] {
  const seen = new Set<string>();
  const out: { principal: string; role: string; validUntil: string | null }[] = [];
  for (const g of grants) {
    if (g.source.group || g.source.inherited || (g.source.resource && g.source.resource !== resource)) continue;
    const role = g.source.role || g.roles[0];
    if (!role || seen.has(`${g.principal} ${role}`)) continue;
    seen.add(`${g.principal} ${role}`);
    out.push({ principal: g.principal, role, validUntil: g.valid_until });
  }
  return out.sort((a, b) => roleRank(a.role) - roleRank(b.role) || a.principal.localeCompare(b.principal));
}

/** A resource's type and its own id, for labels: { type: "station", id: "ST01" }; the platform is { type: "platform" }. */
export function describeResource(name: string): { type: string; id: string } {
  if (name === PLATFORM_NAME) return { type: "platform", id: "" };
  const n = parseName(name);
  if (!n) return { type: "", id: name };
  return { type: n.type.name, id: n.ids[n.ids.length - 1] ?? "" };
}

export type ShareDraft = { kind: "user" | "group"; principal: string; role: string; until: string };
export type ShareErrors = Partial<Record<"principal" | "role" | "until", "required" | "email" | "groupId" | "groupNotAllowed" | "role" | "past">>;

const EMAIL = /^[^\s@:]+@[^\s@:]+\.[^\s@:]+$/;
const GROUP_ID = /^[a-z0-9][a-z0-9-]{1,40}$/;

/** The principal the draft names: user:<email> or group:<id>. */
export function draftPrincipal(d: Pick<ShareDraft, "kind" | "principal">): string {
  const v = d.principal.trim().replace(/^(user|group):/, "");
  return `${d.kind}:${d.kind === "user" ? v.toLowerCase() : v}`;
}

/** The end of the chosen local day as an instant, or null for none. */
export function untilInstant(date: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d, 23, 59, 59).toISOString();
}

export function validateShare(d: ShareDraft, resource: string, now = Date.now()): ShareErrors {
  const errors: ShareErrors = {};
  const id = d.principal.trim().replace(/^(user|group):/, "");
  if (!id) errors.principal = "required";
  else if (d.kind === "user" && !EMAIL.test(id)) errors.principal = "email";
  else if (d.kind === "group" && !GROUP_ID.test(id)) errors.principal = "groupId";
  else if (d.kind === "group" && PEOPLE_ONLY_TYPES.has(authzTypeOf(resource))) errors.principal = "groupNotAllowed";
  if (!d.role) errors.role = "required";
  else if (!shareableRoles(resource).includes(d.role)) errors.role = "role";
  if (d.until) {
    const at = untilInstant(d.until);
    if (!at || Date.parse(at) <= now) errors.until = "past";
  }
  return errors;
}

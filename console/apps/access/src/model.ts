import { buildName, parseName, PLATFORM_NAME, RESOURCE_TYPES, type Binding, type Preset } from "@openkaldera/sdk";
import type { Freshness } from "@openkaldera/ui";
import { SHAREABLE_ROLES } from "@openkaldera/registry";

export type AuditEvent = { at: string; actor: string; via?: string; action: string; target: string; detail: string };

/** Expiry with the shared encoding: expired → stopped, within the warning window → late, otherwise ok. */
export function expiryState(expiresAt: string | null | undefined, now: number, warnSeconds = 3600): Freshness {
  if (!expiresAt) return "unknown";
  const left = (Date.parse(expiresAt) - now) / 1000;
  if (Number.isNaN(left)) return "unknown";
  return left <= 0 ? "stopped" : left <= warnSeconds ? "late" : "ok";
}

/** Everything the log says about one person: what they did, and what was done to them (by email or full name). */
export function eventsFor(events: AuditEvent[], who: string): AuditEvent[] {
  const names = new Set([who, `user:${who}`, `//iam.openkaldera.org/users/${who}`]);
  return events.filter((e) => names.has(e.actor) || names.has(e.target)).sort((a, b) => b.at.localeCompare(a.at));
}

/** A service token's state: revoked is stopped (shown as revoked), otherwise its expiry decides. */
export function tokenState(t: { expires_at: string; revoked_at?: string | null; never_expires?: boolean }, now: number): { state: Freshness; revoked: boolean } {
  if (t.revoked_at) return { state: "stopped", revoked: true };
  if (t.never_expires) return { state: "ok", revoked: false };
  return { state: expiryState(t.expires_at, now), revoked: false };
}

/** Token lifetimes offered when issuing, in hours; "never" only for device tokens. */
export const LIFETIMES = [
  { key: "life1d", hours: 24 },
  { key: "life30d", hours: 24 * 30 },
  { key: "life90d", hours: 24 * 90 },
  { key: "life1y", hours: 24 * 365 },
  { key: "life5y", hours: 24 * 365 * 5 },
  { key: "lifeNever", hours: null },
] as const;

const SERVICE_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const DEVICE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Whether a token subject is valid for its kind: a service name, or a station or gateway id. */
export function validTokenSubject(kind: "service" | "device", subject: string): boolean {
  return (kind === "service" ? SERVICE_NAME : DEVICE_ID).test(subject.trim());
}

export type GroupLike = { id: string; display_name: string; members: { user: string; expires_at: string | null }[] };

export type Expiring = { kind: "account" | "membership"; user: string; group?: { id: string; name: string }; expires_at: string };

/** Accounts and group memberships that end within `days` from now (not those already ended), soonest first. */
export function expiringSoon(users: { email: string; expires_at: string | null }[], groups: GroupLike[], now = Date.now(), days = 7): Expiring[] {
  const until = now + days * 86_400_000;
  const within = (iso: string | null): iso is string => !!iso && Date.parse(iso) > now && Date.parse(iso) <= until;
  const out: Expiring[] = [];
  for (const u of users) if (within(u.expires_at)) out.push({ kind: "account", user: u.email, expires_at: u.expires_at });
  for (const g of groups) for (const m of g.members) if (within(m.expires_at)) out.push({ kind: "membership", user: m.user, group: { id: g.id, name: g.display_name || g.id }, expires_at: m.expires_at });
  return out.sort((a, b) => a.expires_at.localeCompare(b.expires_at));
}

/** Memberships of a group that end within `days`. */
export function expiringMembers(g: GroupLike, now = Date.now(), days = 7): number {
  return expiringSoon([], [g], now, days).length;
}

/** A date input's value (local day) to the end of that day as an instant, or null when empty. */
export function endOfDay(date: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d, 23, 59, 59).toISOString();
}

/** An instant as a date input's value, in local time; "" for none. */
export function dateValue(iso: string | null): string {
  if (!iso) return "";
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}`;
}

/** A group id from its name: lower-case letters, digits and dashes, as IAM requires. */
export function groupIdFrom(name: string): string {
  return name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 41);
}

/** The groups a person is a current member of. */
export function groupsOf(email: string, groups: GroupLike[], now = Date.now()): GroupLike[] {
  return groups.filter((g) => g.members.some((m) => m.user === email && (!m.expires_at || Date.parse(m.expires_at) > now)));
}

// Principals and resources typed by hand.

const EMAIL = /^[^\s@:]+@[^\s@:]+$/;

/**
 * A principal from what someone typed: an email is a person, and user:, group:, service: and device: are kept;
 * undefined when it is none of these.
 */
export function normalisePrincipal(input: string): string | undefined {
  const v = input.trim();
  if (!v) return undefined;
  if (v === "user:*") return v;
  const i = v.indexOf(":");
  if (i < 0) return EMAIL.test(v) ? `user:${v.toLowerCase()}` : undefined;
  const kind = v.slice(0, i);
  const id = v.slice(i + 1);
  if (kind === "user") return EMAIL.test(id) ? `user:${id.toLowerCase()}` : undefined;
  if (kind === "group") return /^[a-z0-9][a-z0-9-]{1,40}$/.test(id) ? v : undefined;
  if (kind === "service") return SERVICE_NAME.test(id) ? v : undefined;
  if (kind === "device") return DEVICE_ID.test(id) ? v : undefined;
  return undefined;
}

/** Resource types that roles can be granted and checked on, for the resource picker. */
export const PICKABLE_TYPES = RESOURCE_TYPES.filter((t) => t.authz in SHAREABLE_ROLES || t.authz === "device").map((t) => t.name);

/** The ids a resource type's name needs, in order: station → ["volcano", "station"]. */
export function resourceFields(type: string): string[] {
  const t = RESOURCE_TYPES.find((x) => x.name === type);
  if (!t) return [];
  return t.pattern
    .split("/")
    .filter((s) => s.startsWith("{") && s.endsWith("}"))
    .map((s) => s.slice(1, -1));
}

export type PickedResource = { type: string; ids: Record<string, string> };
export type ResourceResult = { name: string } | { error: "type" | "missing" | "invalid"; field?: string };

/** The full name a picked type and its ids give, or what is wrong with them. */
export function buildResource(p: PickedResource): ResourceResult {
  const fields = resourceFields(p.type);
  if (!RESOURCE_TYPES.some((t) => t.name === p.type)) return { error: "type" };
  const values = fields.map((f) => (p.ids[f] ?? "").trim());
  const empty = fields.find((_, i) => values[i] === "");
  if (empty) return { error: "missing", field: empty };
  try {
    return { name: buildName(p.type, ...values) };
  } catch {
    return { error: "invalid", field: fields.find((_, i) => /[/:#*?\s]/.test(values[i]!) || values[i]!.length > 200) };
  }
}

/** A full name taken apart for the picker; undefined when it names no known resource. */
export function pickResource(name: string): PickedResource | undefined {
  const n = parseName(name.trim());
  if (!n) return undefined;
  const fields = resourceFields(n.type.name);
  return { type: n.type.name, ids: Object.fromEntries(fields.map((f, i) => [f, n.ids[i] ?? ""])) };
}

export type CheckDraft = { principal: string; permission: string; resource: ResourceResult };
export type CheckErrors = Partial<Record<"principal" | "permission" | "resource", "invalid" | "unknown" | "required" | "missing" | "type">>;

/** Problems with a check before it is asked; an empty principal asks about yourself. */
export function validateCheck(d: CheckDraft, known: readonly string[]): CheckErrors {
  const e: CheckErrors = {};
  if (d.principal.trim() && !normalisePrincipal(d.principal)) e.principal = "invalid";
  if (!d.permission.trim()) e.permission = "required";
  else if (!known.includes(d.permission.trim())) e.permission = "unknown";
  if ("error" in d.resource) e.resource = d.resource.error === "missing" ? "missing" : d.resource.error === "type" ? "type" : "invalid";
  return e;
}

export type ResourceBindings = { resource: string; grants: { role: string; principal: string; valid_until: string | null }[] };

/** A principal's bindings by resource, the platform first, then by name. */
export function bindingsByResource(bindings: readonly Binding[]): ResourceBindings[] {
  const m = new Map<string, ResourceBindings>();
  for (const b of bindings) {
    const r = m.get(b.resource) ?? { resource: b.resource, grants: [] };
    r.grants.push({ role: b.role, principal: b.principal, valid_until: b.valid_until });
    m.set(b.resource, r);
  }
  const platformFirst = (n: string) => (n === PLATFORM_NAME ? 0 : 1);
  return [...m.values()].sort((a, b) => platformFirst(a.resource) - platformFirst(b.resource) || a.resource.localeCompare(b.resource));
}

/** The resources a preset's listed binding takes, one full name per line; the names that are wrong. */
export function presetParams(p: Pick<Preset, "bindings">, text: Record<string, string>): { resources: Record<string, string[]>; wrong: string[] } {
  const resources: Record<string, string[]> = {};
  const wrong: string[] = [];
  for (const b of p.bindings) {
    if (!b.param) continue;
    const names = (text[b.param] ?? "").split(/[\s,]+/).filter(Boolean);
    for (const n of names) if (parseName(n)?.type.authz !== b.type) wrong.push(n);
    resources[b.param] = names;
  }
  return { resources, wrong };
}

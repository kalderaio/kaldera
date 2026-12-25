/** The platform roles as the authorization model defines them, and the permission table joined with its routes. */
import { PERMISSION_INFO } from "@openkaldera/app-sdk";

export const ROLES = ["admin", "owner", "operator", "reviewer", "analyst", "contributor", "viewer"] as const;
export type Role = (typeof ROLES)[number];

/**
 * The relations of one type: for each, the relations of the same type whose holders also hold it
 * ("define viewer: [user] or analyst or operator" → viewer: analyst, operator). Inherited ("x from parent") and
 * conditional terms are left out.
 */
export function relationsOf(model: string, type: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let inType = false;
  for (const raw of model.split("\n")) {
    const line = raw.replace(/^\s*#.*$/, "");
    const t = /^type\s+(\w+)/.exec(line);
    if (t) {
      inType = t[1] === type;
      continue;
    }
    if (!inType) continue;
    const d = /^\s+define\s+(\w+)\s*:\s*(.*)$/.exec(line);
    if (!d) continue;
    const terms = d[2]!.replace(/\[[^\]]*\]/g, "").split(/\s+or\s+/).map((s) => s.trim());
    out.set(d[1]!, terms.filter((s) => /^\w+$/.test(s)));
  }
  return out;
}

/** The roles in rows from the strongest down: a role sits one row below the lowest role it is implied by. */
export function roleRows(rel: Map<string, string[]>, roles: readonly string[] = ROLES): string[][] {
  const depth = new Map<string, number>();
  const visit = (r: string, stack: string[]): number => {
    if (depth.has(r)) return depth.get(r)!;
    const from = (rel.get(r) ?? []).filter((x) => roles.includes(x) && !stack.includes(x));
    const d = from.length ? Math.max(...from.map((x) => visit(x, [...stack, r]))) + 1 : 0;
    depth.set(r, d);
    return d;
  };
  const present = roles.filter((r) => rel.has(r));
  for (const r of present) visit(r, []);
  const rows: string[][] = [];
  for (const r of present) (rows[depth.get(r)!] ??= []).push(r);
  return rows.filter(Boolean);
}

/** Every role that implies `role`, directly or through others. */
export function impliedBy(rel: Map<string, string[]>, role: string): string[] {
  const out = new Set<string>();
  const walk = (r: string) => {
    for (const x of rel.get(r) ?? []) if (!out.has(x)) (out.add(x), walk(x));
  };
  walk(role);
  return [...out];
}

export type PermissionRow = { name: string; service: string; type: string | null; relation: string | null; authenticated: boolean; delegable: boolean; routes: string[] };

export function permissionRows(routes: Record<string, string[]>): PermissionRow[] {
  return Object.entries(PERMISSION_INFO)
    .map(([name, info]) => ({
      name,
      service: name.split(".")[0]!,
      type: info.type ?? null,
      relation: info.relation ?? null,
      authenticated: info.authenticated === true,
      delegable: info.delegable,
      routes: routes[name] ?? [],
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function matchesPermission(p: PermissionRow, q: string): boolean {
  const s = q.trim().toLowerCase();
  if (!s) return true;
  return [p.name, p.type ?? "", p.relation ?? "", ...p.routes].some((x) => x.toLowerCase().includes(s));
}

const SAMPLES: Record<string, string> = { volcano: "volcano1", station: "ST01", stream: "00-hhz", user: "someone@example.org", flavor: "standard", version: "1.4.0", arch: "linux-arm64", catalogue: "main", program: "so2" };

/** A full name for a pattern, with sample ids. */
export function sampleName(service: string, pattern: string, domain = "openkaldera.org"): string {
  return `//${service}.${domain}/${pattern.replace(/\{(\w+)\}/g, (_, v: string) => SAMPLES[v] ?? `${v.replace(/_/g, "-")}-1`)}`;
}

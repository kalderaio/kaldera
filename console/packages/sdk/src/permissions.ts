import { useMemo } from "react";
import { useQueries, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { format, useLocale } from "@openkaldera/i18n";
import { apiFetch } from "./api";
import { sdkMessages } from "./messages";
import { buildName, PLATFORM_NAME } from "./resname";
import { permissionResultsSchema } from "./schemas";

/** IAM answers every resource × permission combination of one request, at most this many. */
export const MAX_PERMISSION_CHECKS = 200;

export type PermissionPair = { resource: string; permission: string };
export type PermissionRequest = { resources: string[]; permissions: string[] };
export type PermissionAnswer = PermissionPair & { allowed: boolean };

/**
 * Packs pairs into as few me/permissions requests as it can: one when every resource × every permission fits,
 * otherwise one per set of resources asking the same permissions, split to stay within the limit.
 */
export function planPermissionRequests(pairs: readonly PermissionPair[], max = MAX_PERMISSION_CHECKS): PermissionRequest[] {
  const byResource = new Map<string, Set<string>>();
  for (const p of pairs) {
    const set = byResource.get(p.resource) ?? new Set<string>();
    set.add(p.permission);
    byResource.set(p.resource, set);
  }
  if (byResource.size === 0) return [];
  const allPerms = [...new Set(pairs.map((p) => p.permission))].sort();
  if (byResource.size * allPerms.length <= max) return [{ resources: [...byResource.keys()].sort(), permissions: allPerms }];
  const bySet = new Map<string, { resources: string[]; permissions: string[] }>();
  for (const [r, set] of byResource) {
    const permissions = [...set].sort();
    const key = permissions.join("\n");
    const g = bySet.get(key) ?? { resources: [], permissions };
    g.resources.push(r);
    bySet.set(key, g);
  }
  const out: PermissionRequest[] = [];
  for (const g of bySet.values()) {
    for (let p = 0; p < g.permissions.length; p += max) {
      const permissions = g.permissions.slice(p, p + max);
      const per = Math.max(1, Math.floor(max / permissions.length));
      for (let r = 0; r < g.resources.length; r += per) out.push({ resources: g.resources.slice(r, r + per).sort(), permissions });
    }
  }
  return out;
}

type Waiter = { resolve: (allowed: boolean) => void; reject: (err: unknown) => void };

async function fetchPermissions(req: PermissionRequest): Promise<PermissionAnswer[]> {
  const q = new URLSearchParams();
  for (const r of req.resources) q.append("resource", r);
  for (const p of req.permissions) q.append("permission", p);
  return (await apiFetch(`/api/iam/v1/me/permissions?${q}`, permissionResultsSchema)).results;
}

const pairKey = (resource: string, permission: string) => `${resource}\u0000${permission}`;

/** Collects the checks asked for in one turn of the event loop and answers them with as few requests as it can. */
export class PermissionBatcher {
  private pending = new Map<string, { pair: PermissionPair; waiters: Waiter[] }>();
  private scheduled = false;
  constructor(private readonly fetcher: (req: PermissionRequest) => Promise<PermissionAnswer[]> = fetchPermissions) {}

  load(resource: string, permission: string): Promise<boolean> {
    return new Promise<boolean>((resolve, reject) => {
      const k = pairKey(resource, permission);
      const entry = this.pending.get(k) ?? { pair: { resource, permission }, waiters: [] };
      entry.waiters.push({ resolve, reject });
      this.pending.set(k, entry);
      if (!this.scheduled) {
        this.scheduled = true;
        setTimeout(() => this.flush(), 0);
      }
    });
  }

  private flush(): void {
    this.scheduled = false;
    const batch = this.pending;
    this.pending = new Map();
    for (const req of planPermissionRequests([...batch.values()].map((e) => e.pair))) {
      const keys = req.resources.flatMap((r) => req.permissions.map((p) => pairKey(r, p))).filter((k) => batch.has(k));
      this.fetcher(req).then(
        (results) => {
          const allowed = new Map(results.map((x) => [pairKey(x.resource, x.permission), x.allowed]));
          for (const k of keys) for (const w of batch.get(k)!.waiters) w.resolve(allowed.get(k) ?? false);
        },
        (err) => {
          for (const k of keys) for (const w of batch.get(k)!.waiters) w.reject(err);
        },
      );
    }
  }
}

const batchers = new WeakMap<QueryClient, PermissionBatcher>();

function batcherFor(qc: QueryClient): PermissionBatcher {
  let b = batchers.get(qc);
  if (!b) {
    b = new PermissionBatcher();
    batchers.set(qc, b);
  }
  return b;
}

/** Under ["iam"], so a change of bindings refreshes the answers with everything else IAM serves. */
export const permissionKey = (resource: string, permission: string) => ["iam", "me", "permissions", resource, permission] as const;

export type Permissions = {
  /** Whether the caller holds the permission on the resource (the first one asked about by default). False until known. */
  can: (permission: string, resource?: string) => boolean;
  /** Why an action is not available, for a disabled control's reason; undefined when it is. */
  reason: (permission: string, resource?: string) => string | undefined;
  pending: boolean;
  error: Error | null;
};

/**
 * What the caller may do, asked of IAM: every check on a page is sent in one me/permissions request and cached.
 * The console decides nothing on its own; while the answer is pending, or when IAM cannot answer, nothing is allowed.
 */
export function usePermissions(resource: string | readonly (string | null | undefined)[] | null | undefined, permissions: readonly string[]): Permissions {
  const qc = useQueryClient();
  const locale = useLocale();
  const resources = useMemo(() => {
    const list = resource == null ? [] : typeof resource === "string" ? [resource] : resource;
    return [...new Set(list.filter((r): r is string => !!r))];
  }, [typeof resource === "string" || resource == null ? resource : resource.join("\n")]); // eslint-disable-line react-hooks/exhaustive-deps
  const perms = useMemo(() => [...new Set(permissions)], [permissions.join("\n")]); // eslint-disable-line react-hooks/exhaustive-deps
  const pairs = useMemo(() => resources.flatMap((r) => perms.map((p) => ({ resource: r, permission: p }))), [resources, perms]);
  const results = useQueries({
    queries: pairs.map((p) => ({
      queryKey: permissionKey(p.resource, p.permission),
      queryFn: () => batcherFor(qc).load(p.resource, p.permission),
      staleTime: 60_000,
      retry: 1,
    })),
  });
  const answers = new Map<string, { allowed: boolean | undefined; pending: boolean; error: Error | null }>();
  results.forEach((r, i) => answers.set(pairKey(pairs[i]!.resource, pairs[i]!.permission), { allowed: r.data, pending: r.isPending, error: r.error }));
  const first = resources[0];
  const pending = results.some((r) => r.isPending);
  const error = results.find((r) => r.error)?.error ?? null;
  const signature = results.map((r) => `${r.data}|${r.isPending}|${r.error ? 1 : 0}`).join(",");
  return useMemo<Permissions>(() => {
    const at = (permission: string, res = first) => (res ? answers.get(pairKey(res, permission)) : undefined);
    return {
      can: (permission, res) => at(permission, res)?.allowed === true,
      reason: (permission, res) => {
        const a = at(permission, res);
        if (a?.allowed) return undefined;
        if (!a || a.pending) return format(sdkMessages, "permissionChecking", undefined, locale);
        if (a.error) return format(sdkMessages, "permissionUnknown", undefined, locale);
        return format(sdkMessages, "permissionDenied", { permission }, locale);
      },
      pending,
      error,
    };
  }, [signature, first, locale]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** usePermissions on the platform itself, for what is not about one resource (managing users, settings). */
export function usePlatformPermissions(permissions: readonly string[]): Permissions {
  return usePermissions(PLATFORM_NAME, permissions);
}

/** A resource's full name, or undefined while an id is not known or is not a valid one. */
export function resourceName(type: string, ...ids: (string | null | undefined)[]): string | undefined {
  if (ids.some((id) => !id)) return undefined;
  try {
    return buildName(type, ...(ids as string[]));
  } catch {
    return undefined;
  }
}

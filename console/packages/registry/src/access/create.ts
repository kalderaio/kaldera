import { useMemo } from "react";
import { PLATFORM_NAME, usePermissions } from "@openkaldera/sdk";
import type { NetworkDocument } from "../schema";
import { siteResource } from "./names";

/** Where a new object can go: the platform, each volcano and each site (a station's site is in its station). */
export function creationPlaces(doc: Pick<NetworkDocument, "volcanoes" | "sites"> | null | undefined): string[] {
  const out = [PLATFORM_NAME];
  for (const v of doc?.volcanoes ?? []) if (v.name) out.push(v.name);
  for (const s of doc?.sites ?? []) {
    const n = siteResource(s);
    if (n) out.push(n);
  }
  return out;
}

/**
 * Whether the caller may create with permission somewhere in the network: on the platform, or in a volcano or
 * site they operate. The reason, when they may not, is the platform's.
 */
export function useCreateAnywhere(doc: Pick<NetworkDocument, "volcanoes" | "sites"> | null | undefined, permission: string) {
  const places = useMemo(() => creationPlaces(doc), [doc]);
  const perms = usePermissions(places, [permission]);
  const can = places.some((p) => perms.can(permission, p));
  return { can, reason: can ? undefined : perms.reason(permission, PLATFORM_NAME) };
}

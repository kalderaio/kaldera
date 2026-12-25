import { usePlatformPermissions } from "@openkaldera/sdk";

export const AVIATION_PERMISSIONS = [
  "aviation.notices.list",
  "aviation.notices.create",
  "aviation.notices.approve",
  "aviation.notices.send",
  "aviation.observations.list",
  "aviation.observations.update",
  "aviation.settings.read",
  "aviation.settings.update",
] as const;
export type AviationPermission = (typeof AVIATION_PERMISSIONS)[number];

/** What the signed-in person may do in this app, asked of IAM in one batch. */
export function usePerms() {
  const p = usePlatformPermissions(AVIATION_PERMISSIONS);
  return { can: (perm: AviationPermission) => p.can(perm), reason: (perm: AviationPermission) => p.reason(perm), pending: p.pending };
}
export type Perms = ReturnType<typeof usePerms>;

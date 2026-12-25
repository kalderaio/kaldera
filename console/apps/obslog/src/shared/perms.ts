import { usePlatformPermissions } from "@openkaldera/sdk";

export const OBSLOG_PERMISSIONS = [
  "obslog.log.read",
  "obslog.log.write",
  "obslog.posts.update",
  "obslog.reports.read",
  "obslog.reports.write",
  "obslog.reports.sign",
  "obslog.reports.publish",
] as const;
export type ObslogPermission = (typeof OBSLOG_PERMISSIONS)[number];

/** What the signed-in person may do in this app, asked of IAM in one batch. */
export function usePerms() {
  const p = usePlatformPermissions(OBSLOG_PERMISSIONS);
  return { can: (perm: ObslogPermission) => p.can(perm), reason: (perm: ObslogPermission) => p.reason(perm), pending: p.pending };
}
export type Perms = ReturnType<typeof usePerms>;

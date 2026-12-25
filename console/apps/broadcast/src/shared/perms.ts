import { usePlatformPermissions } from "@openkaldera/sdk";

export const BROADCAST_PERMISSIONS = [
  "broadcast.contacts.list",
  "broadcast.contacts.update",
  "broadcast.contacts.delete",
  "broadcast.templates.list",
  "broadcast.templates.update",
  "broadcast.templates.approve",
  "broadcast.messages.list",
  "broadcast.messages.create",
  "broadcast.messages.approve",
  "broadcast.messages.send",
  "broadcast.channels.list",
  "broadcast.channels.update",
] as const;
export type BroadcastPermission = (typeof BROADCAST_PERMISSIONS)[number];

/** What the signed-in person may do in this app, asked of IAM in one batch. */
export function usePerms() {
  const p = usePlatformPermissions(BROADCAST_PERMISSIONS);
  return {
    can: (perm: BroadcastPermission) => p.can(perm),
    reason: (perm: BroadcastPermission) => p.reason(perm),
    pending: p.pending,
  };
}
export type Perms = ReturnType<typeof usePerms>;

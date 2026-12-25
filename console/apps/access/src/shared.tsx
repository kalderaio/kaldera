import type { ReactNode } from "react";
import { useT } from "@openkaldera/app-sdk";
import { usePlatformPermissions } from "@openkaldera/sdk";
import { ageSeconds, EmptyState, Loading, shortDuration } from "@openkaldera/ui";
import { accessMessages } from "./messages";

export type T = ReturnType<typeof useT<keyof (typeof accessMessages)["en"]>>;
export const code = (c: ReactNode[]) => <code className="font-mono text-xs">{c}</code>;
export const strong = (c: ReactNode[]) => <span className="font-medium text-fg">{c}</span>;
export const ago = (t: T, iso: string, now = Date.now()) => t("agoTime", { time: shortDuration(ageSeconds(iso, now) ?? 0) });

/** Shows its children only to callers who hold the permission on the platform, as IAM answers. */
export function Requires({ permission, children }: { permission: string; children: ReactNode }) {
  const t = useT(accessMessages);
  const perms = usePlatformPermissions([permission]);
  if (perms.pending) return <Loading label={t("checkingPermission")} />;
  if (!perms.can(permission)) return <EmptyState headingLevel={2} title={t("notPermitted")} description={perms.reason(permission) ?? ""} />;
  return <>{children}</>;
}

/** Bold chip for a role, the same everywhere in the app. */
export function RoleChip({ children }: { children: ReactNode }) {
  return <span className="inline-flex items-center rounded-md bg-accent-soft px-2 py-0.5 text-xs font-medium text-accent">{children}</span>;
}

import type { ReactNode } from "react";
import { Lock } from "lucide-react";
import { EmptyState, Loading, PageHeader } from "@openkaldera/ui";
import { useBT } from "../text";
import { usePerms, type BroadcastPermission } from "./perms";

/** Every page of the app: the page itself only when the person may read what it shows. */
export function Frame({ need, children }: { need: BroadcastPermission | BroadcastPermission[]; children: ReactNode }) {
  const t = useBT();
  const perms = usePerms();
  const needs = Array.isArray(need) ? need : [need];
  const allowed = needs.some((n) => perms.can(n));
  if (allowed) return children;
  if (perms.pending) return <Loading label={t("checking")} />;
  return (
    <>
      <PageHeader title={t("appName")} />
      <EmptyState icon={Lock} title={t("noAccessTitle")} description={t("noAccessBody")} headingLevel={2} />
    </>
  );
}

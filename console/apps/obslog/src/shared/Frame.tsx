import type { ReactNode } from "react";
import { Lock } from "lucide-react";
import { EmptyState, Loading, PageHeader } from "@openkaldera/ui";
import { useOT } from "../text";
import { usePerms, type ObslogPermission } from "./perms";

/** Every page of the app, shown only when the person may read what it shows. */
export function Frame({ need, children }: { need: ObslogPermission; children: ReactNode }) {
  const t = useOT();
  const perms = usePerms();
  if (perms.can(need)) return <>{children}</>;
  if (perms.pending) return <Loading label={t("checking")} />;
  return (
    <>
      <PageHeader title={t("appName")} />
      <EmptyState icon={Lock} title={t("noAccessTitle")} description={t("noAccessBody")} headingLevel={2} />
    </>
  );
}

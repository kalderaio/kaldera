import type { ReactNode } from "react";
import { Lock } from "lucide-react";
import { EmptyState, Loading, PageHeader } from "@openkaldera/ui";
import { usePerms } from "./perms";
import { useCT } from "./text";

export function Frame({ children }: { children: ReactNode }) {
  const t = useCT();
  const perms = usePerms();
  if (perms.can("obslog.boards.read")) return <>{children}</>;
  if (perms.pending) return <Loading label={t("checking")} />;
  return (
    <div className="p-4">
      <PageHeader title={t("appName")} />
      <EmptyState icon={Lock} title={t("noAccessTitle")} description={t("noAccessBody")} headingLevel={2} />
    </div>
  );
}

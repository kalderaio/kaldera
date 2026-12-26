import type { ReactNode } from "react";
import { useShell, useT } from "@openkaldera/app-sdk";
import { usePlatformPermissions } from "@openkaldera/sdk";
import { Lock } from "lucide-react";
import { EmptyState, Loading, PageHeader } from "@openkaldera/ui";
import { alarmsMessages } from "../messages";

export const useAT = () => useT(alarmsMessages);
export type AT = ReturnType<typeof useAT>;

export const ALARM_PERMISSIONS = [
  "alarms.alarms.read", "alarms.alarms.respond", "alarms.alarms.raise", "alarms.rota.read", "alarms.rota.update", "alarms.settings.update", "alarms.drills.run", "lahar.status.read",
] as const;
export const useAlarmPermissions = () => usePlatformPermissions(ALARM_PERMISSIONS);

/** The signed-in person's email, as alarms and the rota name people. */
export function useMe(): string {
  const p = useShell().user?.principal ?? "";
  return p.startsWith("user:") ? p.slice(5) : p;
}

/** Every page: the question it answers in the header, then the answer, for people who may read the alarms. */
export function AlarmsFrame({ title, description, actions, need = "alarms.alarms.read", children }: {
  title: string;
  description?: string;
  actions?: ReactNode;
  need?: (typeof ALARM_PERMISSIONS)[number];
  children: ReactNode;
}) {
  const t = useAT();
  const perms = useAlarmPermissions();
  const allowed = perms.can(need);
  return (
    <>
      <PageHeader title={title} description={allowed ? description : undefined} actions={allowed ? actions : undefined} />
      {allowed ? children : perms.pending ? <Loading label={t("loading")} /> : <EmptyState icon={Lock} title={t("noAccessTitle")} description={t("noAccessBody")} headingLevel={2} />}
    </>
  );
}

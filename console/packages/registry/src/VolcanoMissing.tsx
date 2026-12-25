import type { ReactNode } from "react";
import { MountainSnow } from "lucide-react";
import { useT } from "@openkaldera/i18n";
import { EmptyState } from "@openkaldera/ui";
import { registryMessages } from "./messages";
import { useVolcanoList } from "./volcanoes";

/** In place of a page whose app has nothing for the chosen volcano. `reason` replaces the standard explanation. */
export function VolcanoMissing({ volcano, app, reason, action, headingLevel = 2 }: { volcano: string; app: string; reason?: (name: string) => string; action?: ReactNode; headingLevel?: 1 | 2 }) {
  const t = useT(registryMessages);
  const name = useVolcanoList().volcanoes?.find((v) => v.id === volcano)?.name ?? volcano;
  return <EmptyState icon={MountainSnow} headingLevel={headingLevel} title={t("volcanoMissing", { app, volcano: name })} description={reason?.(name) ?? t("volcanoMissingBody")} action={action} />;
}

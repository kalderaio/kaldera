import type { ReactNode } from "react";
import { Lock } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { hasGeo, useChosenVolcano, useNetwork, VolcanoMissing } from "@openkaldera/registry";
import { usePlatformPermissions } from "@openkaldera/sdk";
import { EmptyState, Loading, PageHeader } from "@openkaldera/ui";
import { thermalMessages } from "../messages";

export const useTT = () => useT(thermalMessages);
export type TT = ReturnType<typeof useTT>;

export const THERMAL_PERMISSIONS = ["thermal.data.read", "thermal.cameras.update", "thermal.hotspots.import", "thermal.insar.import", "thermal.settings.update"] as const;
export const useThermalPermissions = () => usePlatformPermissions(THERMAL_PERMISSIONS);

export type Volcano = { id: string; name: string; lon: number; lat: number };

/** The volcano the app looks at, from the registry's: the top bar chooses it. `missing` is one the registry does not place. */
export function useVolcano(): { volcano: Volcano | null; missing: string | null; pending: boolean } {
  const net = useNetwork();
  const all: Volcano[] = (net.data?.volcanoes ?? []).flatMap((v) => (hasGeo(v.placement) ? [{ id: v.id, name: v.display_name, lon: v.placement.lon, lat: v.placement.lat }] : []));
  return { ...useChosenVolcano(all), pending: net.isPending };
}

/** Every page: its question in the header, then the answer, for people who may read thermal data. */
export function ThermalPage({ title, description, actions, children, needsVolcano = true }: { title: string; description?: string; actions?: ReactNode; children: ReactNode; needsVolcano?: boolean }) {
  const t = useTT();
  const perms = useThermalPermissions();
  const { volcano, missing, pending } = useVolcano();
  const allowed = perms.can("thermal.data.read");
  const body = !allowed ? (
    perms.pending ? <Loading label={t("loading")} /> : <EmptyState icon={Lock} title={t("noAccessTitle")} description={t("noAccessBody")} headingLevel={2} />
  ) : needsVolcano && missing ? (
    <VolcanoMissing volcano={missing} app={t("appName")} />
  ) : needsVolcano && !volcano ? (
    pending ? <Loading label={t("loading")} /> : <EmptyState title={t("noVolcano")} description={t("noVolcanoBody")} headingLevel={2} />
  ) : (
    children
  );
  return (
    <>
      <PageHeader title={title} description={allowed ? description : undefined} actions={allowed ? actions : undefined} />
      {body}
    </>
  );
}

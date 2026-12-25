import type { ReactNode } from "react";
import { useT } from "@openkaldera/app-sdk";
import { hasGeo, useChosenVolcano, useNetwork, VolcanoMissing } from "@openkaldera/registry";
import { usePlatformPermissions } from "@openkaldera/sdk";
import { Lock } from "lucide-react";
import { EmptyState, Loading, PageHeader, Workspace, type WorkspacePane } from "@openkaldera/ui";
import { gasMessages } from "../messages";

export const useGT = () => useT(gasMessages);
export type GT = ReturnType<typeof useGT>;

export const GAS_PERMISSIONS = ["gas.data.read", "gas.data.review", "gas.data.import", "gas.samples.update", "gas.settings.update"] as const;
export const useGasPermissions = () => usePlatformPermissions(GAS_PERMISSIONS);

export type Volcano = { id: string; name: string; lon: number; lat: number };

/** The volcano the app looks at, from the registry's: the top bar chooses it. `missing` is one the registry does not place. */
export function useVolcano(): { volcano: Volcano | null; missing: string | null; pending: boolean } {
  const net = useNetwork();
  const all: Volcano[] = (net.data?.volcanoes ?? []).flatMap((v) => (hasGeo(v.placement) ? [{ id: v.id, name: v.display_name, lon: v.placement.lon, lat: v.placement.lat }] : []));
  return { ...useChosenVolcano(all), pending: net.isPending };
}

/** Whether the reader may see gas data, and what to show instead of the page when there is nothing to see. */
function useGate(): { allowed: boolean; instead: ReactNode } {
  const t = useGT();
  const perms = useGasPermissions();
  const { volcano, missing, pending } = useVolcano();
  const allowed = perms.can("gas.data.read");
  const instead = !allowed ? (
    perms.pending ? <Loading label={t("loading")} /> : <EmptyState icon={Lock} title={t("noAccessTitle")} description={t("noAccessBody")} headingLevel={2} />
  ) : missing ? (
    <VolcanoMissing volcano={missing} app={t("appName")} />
  ) : !volcano ? (
    pending ? <Loading label={t("loading")} /> : <EmptyState title={t("noVolcano")} description={t("noVolcanoBody")} headingLevel={2} />
  ) : null;
  return { allowed, instead };
}

/** A scrolling page: its question in the header, then the answer, for people who may read gas data. */
export function GasPage({ title, description, actions, children }: { title: string; description?: string; actions?: ReactNode; children: ReactNode }) {
  const { allowed, instead } = useGate();
  return (
    <>
      <PageHeader title={title} description={allowed ? description : undefined} actions={allowed ? actions : undefined} />
      {instead ?? children}
    </>
  );
}

/** A full-height analysis page, for a route with `layout: "workspace"`. */
export function GasWorkspace({ title, controls, actions, side, bottom, children }: { title: string; controls?: ReactNode; actions?: ReactNode; side?: WorkspacePane; bottom?: WorkspacePane; children: ReactNode }) {
  const { instead } = useGate();
  if (instead) return <Workspace title={title}>{instead}</Workspace>;
  return (
    <Workspace title={title} controls={controls} actions={actions} side={side} bottom={bottom}>
      {children}
    </Workspace>
  );
}

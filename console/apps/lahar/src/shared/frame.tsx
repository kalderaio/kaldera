import type { ReactNode } from "react";
import { useT } from "@openkaldera/app-sdk";
import { hasGeo, useChosenVolcano, useNetwork, VolcanoMissing } from "@openkaldera/registry";
import { usePlatformPermissions } from "@openkaldera/sdk";
import { Lock } from "lucide-react";
import { EmptyState, Loading, PageHeader, Workspace, type WorkspacePane } from "@openkaldera/ui";
import { laharMessages } from "../messages";

export const useLT = () => useT(laharMessages);
export type LT = ReturnType<typeof useLT>;

export const LAHAR_PERMISSIONS = [
  "lahar.status.read", "lahar.alarms.acknowledge", "lahar.warnings.record", "lahar.detections.review", "lahar.lahars.update", "lahar.settings.update",
  "broadcast.messages.create", "broadcast.messages.list", "broadcast.templates.list", "broadcast.contacts.list",
] as const;
export const useLaharPermissions = () => usePlatformPermissions(LAHAR_PERMISSIONS);

export type Volcano = { id: string; name: string; lon: number; lat: number };

/** The volcano the app looks at, from the registry's: the top bar chooses it. `missing` is one the registry does not place. */
export function useVolcano(): { volcano: Volcano | null; missing: string | null; pending: boolean } {
  const net = useNetwork();
  const all: Volcano[] = (net.data?.volcanoes ?? []).flatMap((v) => (hasGeo(v.placement) ? [{ id: v.id, name: v.display_name, lon: v.placement.lon, lat: v.placement.lat }] : []));
  return { ...useChosenVolcano(all), pending: net.isPending };
}

/** Whether the reader may see the lahar watch, and what to show instead of the page when they may not. */
function useGate(): { allowed: boolean; instead: ReactNode } {
  const t = useLT();
  const perms = useLaharPermissions();
  const allowed = perms.can("lahar.status.read");
  const { missing } = useVolcano();
  const instead = allowed ? (missing ? <VolcanoMissing volcano={missing} app={t("appName")} /> : null) : perms.pending ? <Loading label={t("loading")} /> : <EmptyState icon={Lock} title={t("noAccessTitle")} description={t("noAccessBody")} headingLevel={2} />;
  return { allowed, instead };
}

/** A scrolling page: the question it answers in the header, then the answer, for people who may read the lahar watch. */
export function LaharPage({ title, description, actions, children }: { title: string; description?: string; actions?: ReactNode; children: ReactNode }) {
  const { allowed, instead } = useGate();
  return (
    <>
      <PageHeader title={title} description={allowed ? description : undefined} actions={allowed ? actions : undefined} />
      {instead ?? children}
    </>
  );
}

/** A full-height analysis page, for a route with `layout: "workspace"`. */
export function LaharWorkspace({ title, controls, actions, side, bottom, children }: { title: string; controls?: ReactNode; actions?: ReactNode; side?: WorkspacePane; bottom?: WorkspacePane; children: ReactNode }) {
  const { instead } = useGate();
  if (instead) return <Workspace title={title}>{instead}</Workspace>;
  return (
    <Workspace title={title} controls={controls} actions={actions} side={side} bottom={bottom}>
      {children}
    </Workspace>
  );
}

import type { ReactNode } from "react";
import { useSearchParams } from "react-router";
import { useT } from "@kalderaio/app-sdk";
import { hasGeo, useNetwork } from "@kalderaio/registry";
import { usePlatformPermissions } from "@kalderaio/sdk";
import { Lock } from "lucide-react";
import { EmptyState, Loading, PageHeader, Select } from "@kalderaio/ui";
import { laharMessages } from "../messages";

export const useLT = () => useT(laharMessages);
export type LT = ReturnType<typeof useLT>;

export const LAHAR_PERMISSIONS = [
  "lahar.status.read", "lahar.alarms.acknowledge", "lahar.warnings.record", "lahar.detections.review", "lahar.lahars.update", "lahar.settings.update",
  "broadcast.messages.create", "broadcast.messages.list", "broadcast.templates.list", "broadcast.contacts.list",
] as const;
export const useLaharPermissions = () => usePlatformPermissions(LAHAR_PERMISSIONS);

export type Volcano = { id: string; name: string; lon: number; lat: number };

/** The volcano the app looks at: the one in the address, else the registry's first. */
export function useVolcano(): { volcano: Volcano | null; all: Volcano[]; set: (id: string) => void; pending: boolean } {
  const net = useNetwork();
  const [params, setParams] = useSearchParams();
  const all: Volcano[] = (net.data?.volcanoes ?? []).flatMap((v) => (hasGeo(v.placement) ? [{ id: v.id, name: v.display_name, lon: v.placement.lon, lat: v.placement.lat }] : []));
  const want = params.get("volcano");
  const volcano = all.find((v) => v.id === want) ?? all[0] ?? null;
  const set = (id: string) => {
    const p = new URLSearchParams(params);
    p.set("volcano", id);
    setParams(p, { replace: true });
  };
  return { volcano, all, set, pending: net.isPending };
}

/** Every page: the question it answers in the header, then the answer, for people who may read the lahar watch. */
export function LaharPage({ title, description, actions, children }: { title: string; description?: string; actions?: ReactNode; children: ReactNode }) {
  const t = useLT();
  const perms = useLaharPermissions();
  const allowed = perms.can("lahar.status.read");
  return (
    <>
      <PageHeader title={title} description={allowed ? description : undefined} actions={allowed ? actions : undefined} />
      {allowed ? children : perms.pending ? <Loading label={t("loading")} /> : <EmptyState icon={Lock} title={t("noAccessTitle")} description={t("noAccessBody")} headingLevel={2} />}
    </>
  );
}

export function VolcanoPicker() {
  const t = useLT();
  const { volcano, all, set } = useVolcano();
  if (all.length < 2 || !volcano) return null;
  return <Select aria-label={t("volcano")} width="auto" value={volcano.id} onChange={(e) => set(e.target.value)} options={all.map((v) => ({ value: v.id, label: v.name }))} />;
}

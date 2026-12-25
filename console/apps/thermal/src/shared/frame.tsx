import type { ReactNode } from "react";
import { useSearchParams } from "react-router";
import { Lock } from "lucide-react";
import { useT } from "@kalderaio/app-sdk";
import { hasGeo, useNetwork } from "@kalderaio/registry";
import { usePlatformPermissions } from "@kalderaio/sdk";
import { EmptyState, Loading, PageHeader, Select } from "@kalderaio/ui";
import { thermalMessages } from "../messages";

export const useTT = () => useT(thermalMessages);
export type TT = ReturnType<typeof useTT>;

export const THERMAL_PERMISSIONS = ["thermal.data.read", "thermal.cameras.update", "thermal.hotspots.import", "thermal.insar.import", "thermal.settings.update"] as const;
export const useThermalPermissions = () => usePlatformPermissions(THERMAL_PERMISSIONS);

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

/** Every page: its question in the header, then the answer, for people who may read thermal data. */
export function ThermalPage({ title, description, actions, children, needsVolcano = true }: { title: string; description?: string; actions?: ReactNode; children: ReactNode; needsVolcano?: boolean }) {
  const t = useTT();
  const perms = useThermalPermissions();
  const { volcano, pending } = useVolcano();
  const allowed = perms.can("thermal.data.read");
  const body = !allowed ? (
    perms.pending ? <Loading label={t("loading")} /> : <EmptyState icon={Lock} title={t("noAccessTitle")} description={t("noAccessBody")} headingLevel={2} />
  ) : needsVolcano && !volcano ? (
    pending ? <Loading label={t("loading")} /> : <EmptyState title={t("noVolcano")} description={t("noVolcanoBody")} headingLevel={2} />
  ) : (
    children
  );
  return (
    <>
      <PageHeader title={title} description={allowed ? description : undefined} actions={allowed ? <div className="flex flex-wrap items-center gap-2">{needsVolcano && <VolcanoPicker />}{actions}</div> : undefined} />
      {body}
    </>
  );
}

function VolcanoPicker() {
  const t = useTT();
  const { volcano, all, set } = useVolcano();
  if (all.length < 2 || !volcano) return null;
  return <Select aria-label={t("volcano")} width="auto" value={volcano.id} onChange={(e) => set(e.target.value)} options={all.map((v) => ({ value: v.id, label: v.name }))} />;
}

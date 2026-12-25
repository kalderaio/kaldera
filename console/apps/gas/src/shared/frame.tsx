import type { ReactNode } from "react";
import { useSearchParams } from "react-router";
import { useT } from "@kalderaio/app-sdk";
import { hasGeo, useNetwork } from "@kalderaio/registry";
import { usePlatformPermissions } from "@kalderaio/sdk";
import { Lock } from "lucide-react";
import { EmptyState, Loading, PageHeader, Select } from "@kalderaio/ui";
import { gasMessages } from "../messages";

export const useGT = () => useT(gasMessages);
export type GT = ReturnType<typeof useGT>;

export const GAS_PERMISSIONS = ["gas.data.read", "gas.data.review", "gas.data.import", "gas.samples.update", "gas.settings.update"] as const;
export const useGasPermissions = () => usePlatformPermissions(GAS_PERMISSIONS);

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

/** Every page: its question in the header, then the answer, for people who may read gas data. */
export function GasPage({ title, description, actions, children }: { title: string; description?: string; actions?: ReactNode; children: ReactNode }) {
  const t = useGT();
  const perms = useGasPermissions();
  const { volcano, pending } = useVolcano();
  const allowed = perms.can("gas.data.read");
  const body = !allowed ? (
    perms.pending ? <Loading label={t("loading")} /> : <EmptyState icon={Lock} title={t("noAccessTitle")} description={t("noAccessBody")} headingLevel={2} />
  ) : !volcano ? (
    pending ? <Loading label={t("loading")} /> : <EmptyState title={t("noVolcano")} description={t("noVolcanoBody")} headingLevel={2} />
  ) : (
    children
  );
  return (
    <>
      <PageHeader title={title} description={allowed ? description : undefined} actions={allowed ? <div className="flex flex-wrap items-center gap-2"><VolcanoPicker />{actions}</div> : undefined} />
      {body}
    </>
  );
}

function VolcanoPicker() {
  const t = useGT();
  const { volcano, all, set } = useVolcano();
  if (all.length < 2 || !volcano) return null;
  return <Select aria-label={t("volcano")} width="auto" value={volcano.id} onChange={(e) => set(e.target.value)} options={all.map((v) => ({ value: v.id, label: v.name }))} />;
}

import { useMemo } from "react";
import { apiFetch, useIngestWatermarks, usePlatformPermissions, usePlatformSettings, useSettingsDocs, type SettingsEntry } from "@openkaldera/sdk";
import { useNetwork, type NetworkDocument } from "@openkaldera/registry";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { SETTINGS_BASE, type VolcanoDoc } from "../api/volcanoSettings";
import { progress, setupStations } from "./model";

const inventorySchema = z.object({
  networks: z
    .array(z.object({ code: z.string(), stations: z.array(z.object({ code: z.string(), streams: z.array(z.object({ sid: z.string(), kind: z.string(), channel: z.string(), sample_rate: z.number() })).nullish().transform((v) => v ?? []) })).nullish().transform((v) => v ?? []) }))
    .nullish()
    .transform((v) => v ?? []),
});

const NEEDED = ["iam.settings.update", "iam.serviceTokens.create", "registry.volcanoes.create", "registry.networks.create", "registry.sites.create", "registry.gateways.create", "registry.inventory.update", "events.settings.update"];

/** What exists so far, for the first volcano. Everything comes from the services, so setup continues where it stopped, on any computer. */
export function useSetup() {
  const perms = usePlatformPermissions(NEEDED);
  const settings = usePlatformSettings();
  const network = useNetwork();
  const docs = useSettingsDocs(SETTINGS_BASE);
  const inventory = useQuery({ queryKey: ["registry", "inventory", "setup"], queryFn: () => apiFetch("/api/registry/v1/inventory", inventorySchema), refetchInterval: 30_000 });
  const watermarks = useIngestWatermarks();

  const state = useMemo(() => {
    const volcanoes = network.data?.volcanoes ?? [];
    const volcano: NetworkDocument["volcanoes"][number] | null = volcanoes.find((v) => docs.data?.has(v.id)) ?? volcanoes[0] ?? null;
    const entry: SettingsEntry | undefined = volcano ? docs.data?.get(volcano.id) : undefined;
    const doc = entry?.doc as VolcanoDoc | undefined;
    const stored = new Set((watermarks.data ?? []).map((w) => w.sid));
    const stations = setupStations(network.data, inventory.data?.networks, volcano?.id ?? null).map((s) => ({ ...s, arrived: s.sids.some((sid) => stored.has(sid)) }));
    const arrived = stations.some((s) => s.arrived);
    return { volcano, entry, doc, stations, done: progress({ settings: settings.data?.settings, volcano: volcano?.id ?? null, doc, stations: stations.length, arrived }) };
  }, [network.data, docs.data, inventory.data, watermarks.data, settings.data]);

  const required = [settings, network, docs, inventory];
  return {
    ...state,
    settings: settings.data,
    network: network.data,
    can: NEEDED.every((p) => perms.can(p)),
    pending: perms.pending || required.some((q) => q.isPending),
    // Only a first load that failed: a later one keeps what is shown, and a form being filled in.
    error: required.find((q) => q.isLoadingError)?.error ?? null,
    retry: () => required.forEach((q) => q.isError && void q.refetch()),
  };
}
export type Setup = ReturnType<typeof useSetup>;
export type StationState = Setup["stations"][number];

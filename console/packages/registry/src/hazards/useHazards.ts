import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import { apiFetch, ApiError, settingsEntrySchema, type SettingsEntry } from "@openkaldera/sdk";
import { hazardMapSchema, type HazardMap } from "./model";

export const HAZARDS_BASE = "/api/events/v1/hazard-zones";
const entrySchema = settingsEntrySchema.extend({ doc: hazardMapSchema });
export type HazardEntry = Omit<SettingsEntry, "doc"> & { doc: HazardMap };

/** The published map of one volcano; null when it has none. */
export const hazardQuery = (volcano: string) => ({
  queryKey: ["settings-docs", HAZARDS_BASE, "map", volcano],
  queryFn: async (): Promise<HazardEntry | null> => {
    try {
      return await apiFetch(`${HAZARDS_BASE}/${encodeURIComponent(volcano)}`, entrySchema);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    }
  },
  staleTime: 5 * 60_000,
  refetchInterval: 5 * 60_000,
});

const combine = (qs: UseQueryResult<HazardEntry | null>[]) => ({ maps: qs.flatMap((q) => (q.data ? [q.data.doc] : [])), failed: qs.some((q) => q.isError) });

/** The hazard maps of several volcanoes. `failed` when one could not be read: say so, never show it as "no zones". */
export function useHazardMaps(volcanoes: string[]): { maps: HazardMap[]; failed: boolean } {
  return useQueries({ queries: volcanoes.map(hazardQuery), combine });
}

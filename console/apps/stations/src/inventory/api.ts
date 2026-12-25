import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";

const REG = "/api/registry/v1/inventory";

const streamSchema = z.object({
  sid: z.string(),
  kind: z.string(),
  location: z.string(),
  channel: z.string(),
  sample_rate: z.number(),
  sensor: z.string().optional(),
  gain_unit: z.string().optional(),
  format: z.string().optional(),
  segment_seconds: z.number().optional(),
  start: z.string().nullish(),
  end: z.string().nullish(),
});
export type Stream = z.infer<typeof streamSchema>;

const stationSchema = z.object({
  code: z.string(),
  name: z.string().optional(),
  start: z.string().nullish(),
  end: z.string().nullish(),
  home_region: z.string().optional(),
  streams: z.array(streamSchema).nullish().transform((v) => v ?? []),
});
export type Station = z.infer<typeof stationSchema>;

const networkSchema = z.object({
  code: z.string(),
  description: z.string().optional(),
  stations: z.array(stationSchema).nullish().transform((v) => v ?? []),
});
export type Network = z.infer<typeof networkSchema>;

const versionSchema = z.object({ code: z.string(), version: z.number(), updated_by: z.string(), updated_at: z.string(), note: z.string().optional() });
export type DocVersion = z.infer<typeof versionSchema>;

const inventorySchema = z.object({
  networks: z.array(networkSchema).nullish().transform((v) => v ?? []),
  versions: z.array(versionSchema).nullish().transform((v) => v ?? []),
});
export type Inventory = z.infer<typeof inventorySchema>;

export function useInventory() {
  return useQuery({ queryKey: ["registry", "inventory"], queryFn: () => apiFetch(REG, inventorySchema), refetchInterval: 30_000 });
}

const historySchema = z.object({
  versions: z.array(z.object({ scope: z.string(), version: z.number(), updated_by: z.string(), updated_at: z.string(), note: z.string().optional(), doc: z.unknown() })),
});
export type HistoryEntry = z.infer<typeof historySchema>["versions"][number];

export function useInventoryHistory(code: string | null) {
  return useQuery({
    queryKey: ["registry", "inventory", "history", code],
    queryFn: () => apiFetch(`${REG}/networks/${encodeURIComponent(code!)}/history`, historySchema),
    enabled: !!code,
  });
}

const epochDiffSchema = z.object({
  sid: z.string(),
  station: z.string(),
  start: z.string().nullish(),
  status: z.enum(["added", "removed", "changed"]),
  fields: z.array(z.string()).nullish().transform((v) => v ?? []),
  old: streamSchema.nullish(),
  new: streamSchema.nullish(),
});
export type EpochDiff = z.infer<typeof epochDiffSchema>;

const importSchema = z.object({
  applied: z.boolean(),
  warnings: z.array(z.string()).nullish().transform((v) => v ?? []),
  networks: z.array(
    z.object({
      code: z.string(),
      status: z.enum(["added", "changed", "unchanged"]),
      version: z.number(),
      stations: z.array(z.object({ code: z.string(), start: z.string().nullish(), status: z.string(), fields: z.array(z.string()).nullish() })).nullish().transform((v) => v ?? []),
      epochs: z.array(epochDiffSchema).nullish().transform((v) => v ?? []),
    }),
  ),
});
export type ImportResult = z.infer<typeof importSchema>;

export type ImportFormat = "seiscomp" | "stationxml" | "json" | "export";

export const importInventory = (format: ImportFormat, name: string, body: string, dryRun: boolean) =>
  apiFetch(`${REG}/import?${new URLSearchParams({ format, name, ...(dryRun ? { dry_run: "true" } : {}) })}`, importSchema, {
    method: "POST",
    body,
    headers: { "Content-Type": format === "seiscomp" || format === "stationxml" ? "application/xml" : "application/json" },
  });

export function useApplyImport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: { format: ImportFormat; name: string; body: string }) => importInventory(a.format, a.name, a.body, false),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["registry", "inventory"] }),
  });
}

export function useRollback() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: { code: string; to: number; version: number }) =>
      apiFetch(`${REG}/networks/${encodeURIComponent(a.code)}/rollback`, z.unknown(), { method: "POST", body: JSON.stringify({ to: a.to, version: a.version }) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["registry", "inventory"] }),
  });
}

/** Downloads every network as an export file. */
export async function downloadExport() {
  const data = await apiFetch(`${REG}/export`, z.unknown());
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "inventory-export.json";
  a.click();
  URL.revokeObjectURL(url);
}

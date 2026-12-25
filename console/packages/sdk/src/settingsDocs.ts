/**
 * Operational settings kept by each service as versioned documents, one per scope (a volcano, a gateway, a
 * network), under /api/<service>/v1/settings: the current documents, a scope's history and rollback, export and
 * import with a dry-run diff. Every change names the version it edited; a 409 means someone else saved first.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "./api";

export const settingsEntrySchema = z.object({
  scope: z.string(),
  version: z.number(),
  doc: z.unknown(),
  updated_by: z.string(),
  updated_at: z.string(),
  note: z.string().nullish(),
});
export type SettingsEntry = z.infer<typeof settingsEntrySchema>;

const listSchema = z.object({ scopes: z.array(settingsEntrySchema).nullish().transform((v) => v ?? []) });
const historySchema = z.object({ versions: z.array(settingsEntrySchema).nullish().transform((v) => v ?? []) });

export const settingsDiffSchema = z.object({
  applied: z.boolean(),
  scopes: z.array(
    z.object({
      scope: z.string(),
      status: z.enum(["added", "changed", "unchanged"]),
      version: z.number(),
      changes: z
        .array(z.object({ path: z.string(), old: z.unknown(), new: z.unknown() }))
        .nullish()
        .transform((v) => v ?? []),
    }),
  ),
});
export type SettingsDiff = z.infer<typeof settingsDiffSchema>;

/** The documents of one service, by scope. base is e.g. "/api/health/v1/settings". */
export function useSettingsDocs(base: string, refetchInterval = 30_000) {
  return useQuery({
    queryKey: ["settings-docs", base],
    queryFn: () => apiFetch(base, listSchema),
    select: (d) => new Map(d.scopes.map((e) => [e.scope, e])),
    refetchInterval,
  });
}

export function useSettingsDocHistory(base: string, scope: string | null) {
  return useQuery({
    queryKey: ["settings-docs", base, "history", scope],
    queryFn: () => apiFetch(`${base}/${encodeURIComponent(scope!)}/history`, historySchema),
    enabled: !!scope,
  });
}

/** Writes a scope's next version on top of `version` (0 for a new scope); doc null removes the scope. */
export function useSaveSettingsDoc(base: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: { scope: string; version: number; doc: unknown; note?: string }) =>
      apiFetch(`${base}/${encodeURIComponent(a.scope)}`, settingsEntrySchema, {
        method: "PUT",
        body: JSON.stringify({ version: a.version, doc: a.doc, note: a.note ?? "" }),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["settings-docs", base] }),
  });
}

export function useRollbackSettingsDoc(base: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: { scope: string; to: number; version: number }) =>
      apiFetch(`${base}/${encodeURIComponent(a.scope)}/rollback`, settingsEntrySchema, {
        method: "POST",
        body: JSON.stringify({ to: a.to, version: a.version }),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["settings-docs", base] }),
  });
}

export const importSettings = (base: string, body: string, dryRun: boolean) =>
  apiFetch(`${base}/import${dryRun ? "?dry_run=true" : ""}`, settingsDiffSchema, { method: "POST", body });

export function useImportSettingsDoc(base: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: string) => importSettings(base, body, false),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["settings-docs", base] }),
  });
}

/** Downloads every document as an export file, to keep in Git or carry to another observatory. */
export async function downloadSettings(base: string, filename: string) {
  const data = await apiFetch(`${base}/export`, z.unknown());
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

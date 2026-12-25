/**
 * Firing activity alerts for the shell's notification centre; the picker app has its own richer views.
 */
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "./api";
import { useCatalogueStream } from "./catalogueStream";

const arr = <T extends z.ZodTypeAny>(item: T) => z.array(item).nullish().transform((v) => v ?? []);

export const activityAlertSchema = z.object({
  id: z.string(),
  volcano: z.string(),
  rule_id: z.string(),
  name: z.string().nullish().transform((v) => v ?? ""),
  /** Its rule's label. */
  display_name: z.string(),
  severity: z.string(),
  measure: z.string(),
  types: arr(z.string()),
  window_s: z.number(),
  threshold: z.number(),
  state: z.string(),
  started_at: z.string(),
  updated_at: z.string(),
  resolved_at: z.string().nullish(),
  value: z.number(),
  peak: z.number(),
  acknowledged_by: z.string().nullish().transform((v) => v ?? ""),
  acknowledged_at: z.string().nullish(),
});
export type ActivityAlert = z.infer<typeof activityAlertSchema>;

const volcanoesSchema = z.object({ volcanoes: arr(z.object({ id: z.string() })) });
const alertsSchema = z.object({ alerts: arr(activityAlertSchema) });

export const FIRING_ALERTS_KEY = ["activity-alerts", "firing"] as const;

/** Every volcano's firing alerts, newest first. An installation without the events service yields none. */
export async function fetchFiringAlerts(): Promise<ActivityAlert[]> {
  const v = await apiFetch("/api/events/v1/volcanoes", volcanoesSchema);
  const lists = await Promise.all(
    v.volcanoes.map((x) => apiFetch(`/api/events/v1/alerts?state=firing&volcano=${encodeURIComponent(x.id)}`, alertsSchema)),
  );
  return lists.flatMap((l) => l.alerts).sort((a, b) => b.started_at.localeCompare(a.started_at));
}

/** Applies a transition from the stream to the firing list: a firing alert is added or replaced, a resolved one removed. */
export function applyActivityAlert(list: ActivityAlert[], a: ActivityAlert): ActivityAlert[] {
  const rest = list.filter((x) => x.id !== a.id);
  return a.state === "firing" ? [a, ...rest].sort((x, y) => y.started_at.localeCompare(x.started_at)) : rest;
}

function onAlert(qc: QueryClient, data: unknown) {
  const a = activityAlertSchema.safeParse(data);
  if (!a.success) return;
  qc.setQueryData<ActivityAlert[]>(FIRING_ALERTS_KEY, (old) => applyActivityAlert(old ?? [], a.data));
}

/** The firing alerts, kept current from the tab's catalogue stream (a poll every 2 minutes is the safety net). */
export function useFiringAlerts(enabled = true) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: FIRING_ALERTS_KEY,
    queryFn: fetchFiringAlerts,
    enabled,
    refetchInterval: 120_000,
    retry: 1,
  });
  useCatalogueStream((m) => {
    if (m.event === "alert") onAlert(qc, m.data);
    else if (m.event === "reconnect") void qc.invalidateQueries({ queryKey: FIRING_ALERTS_KEY });
  }, enabled && q.isSuccess);
  return q;
}

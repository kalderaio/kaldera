/** Activity alerts, their rules, deliveries and routing. */
import { useQuery, type QueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch, getToken } from "@openkaldera/sdk";
import { BASE } from "./base";

export const alertSchema = z.object({
  id: z.string(),
  volcano: z.string(),
  rule_id: z.string(),
  /** The alert's full name. */
  name: z.string().nullish().transform((v) => v ?? ""),
  /** Its rule's label. */
  display_name: z.string(),
  severity: z.string(),
  measure: z.string(),
  types: z.array(z.string()).nullish().transform((v) => v ?? []),
  window_s: z.number(),
  threshold: z.number(),
  state: z.string(),
  started_at: z.string(),
  updated_at: z.string(),
  resolved_at: z.string().nullish(),
  value: z.number(),
  peak: z.number(),
  event_ids: z.array(z.string()).nullish().transform((v) => v ?? []),
  acknowledged_by: z.string().nullish().transform((v) => v ?? ""),
  acknowledged_at: z.string().nullish(),
});

export type Alert = z.infer<typeof alertSchema>;

export const ruleStatusSchema = z.object({
  id: z.string(),
  display_name: z.string(),
  types: z.array(z.string()).nullish().transform((v) => v ?? []),
  measure: z.string(),
  window_s: z.number(),
  threshold: z.number(),
  severity: z.string(),
  value: z.number(),
  ratio: z.number(),
  state: z.string(),
  alert_id: z.string().nullish(),
});

export type RuleStatus = z.infer<typeof ruleStatusSchema>;

export function useAlertRules(volcano: string | null) {
  return useQuery({
    queryKey: ["events", "alert-rules", volcano],
    queryFn: () => apiFetch(`${BASE}/alert-rules?volcano=${encodeURIComponent(volcano!)}`, z.object({ rules: z.array(ruleStatusSchema).nullish().transform((v) => v ?? []) })),
    select: (d) => d.rules,
    enabled: !!volcano,
    // The values move with time as events leave the window, not only on changes.
    refetchInterval: 30_000,
  });
}

export function useAlerts(volcano: string | null, state: "firing" | "resolved" | "all", limit = 100) {
  return useQuery({
    queryKey: ["events", "alerts", volcano, state, limit],
    queryFn: () =>
      apiFetch(`${BASE}/alerts?volcano=${encodeURIComponent(volcano!)}&state=${state}&limit=${limit}`, z.object({ alerts: z.array(alertSchema).nullish().transform((v) => v ?? []) })),
    select: (d) => d.alerts,
    enabled: !!volcano,
    refetchInterval: 60_000,
  });
}

export function acknowledgeAlert(id: string): Promise<Alert> {
  return apiFetch(`${BASE}/alerts/${encodeURIComponent(id)}/acknowledge`, alertSchema, { method: "POST" });
}

/** An alert transition from the stream: every cached alert list and the rule gauges follow it at once. */
export function applyAlert(qc: QueryClient, a: Alert): void {
  qc.setQueriesData<{ alerts: Alert[] }>({ queryKey: ["events", "alerts", a.volcano] }, (old) => {
    if (!old) return old;
    const rest = old.alerts.filter((x) => x.id !== a.id);
    return { ...old, alerts: [a, ...rest].sort((x, y) => Date.parse(y.started_at) - Date.parse(x.started_at)) };
  });
  void qc.invalidateQueries({ queryKey: ["events", "alerts", a.volcano] });
  void qc.invalidateQueries({ queryKey: ["events", "alert-rules", a.volcano] });
}

export const deliverySchema = z.object({
  channel: z.string(),
  kind: z.string().nullish().transform((v) => v ?? ""),
  route: z.string().nullish().transform((v) => v ?? ""),
  transition: z.string(),
  status: z.string(), // pending, sent, failed
  attempts: z.number().nullish().transform((v) => v ?? 0),
  sent_at: z.string().nullish(),
  error: z.string().nullish().transform((v) => v ?? ""),
  escalation: z.boolean().nullish().transform((v) => v ?? false),
});

export type Delivery = z.infer<typeof deliverySchema>;

export function useDeliveries(alertId: string | null) {
  return useQuery({
    queryKey: ["events", "deliveries", alertId],
    queryFn: () => apiFetch(`${BASE}/alerts/${encodeURIComponent(alertId!)}/deliveries`, z.object({ deliveries: z.array(deliverySchema).nullish().transform((v) => v ?? []) })),
    select: (d) => d.deliveries,
    enabled: !!alertId,
    refetchInterval: 15_000,
  });
}

const stringList = z.array(z.string()).nullish().transform((v) => v ?? []);

export const routingSchema = z.object({
  language: z.string().nullish().transform((v) => v ?? ""),
  channels: z.array(z.object({ name: z.string(), kind: z.string(), target: z.string().nullish().transform((v) => v ?? "") })).nullish().transform((v) => v ?? []),
  routes: z
    .array(
      z.object({
        name: z.string(),
        volcanoes: stringList,
        rules: stringList,
        severities: stringList,
        transitions: stringList,
        channels: stringList,
        escalate_after_s: z.number().nullish().transform((v) => v ?? null),
      }),
    )
    .nullish()
    .transform((v) => v ?? []),
});

export type Routing = z.infer<typeof routingSchema>;

export function useRouting() {
  return useQuery({ queryKey: ["events", "alert-routing"], queryFn: () => apiFetch(`${BASE}/alert-routing`, routingSchema), staleTime: 60_000 });
}

/** Admin: send a test message to a channel now. */
export async function testChannel(channel: string): Promise<{ ok: boolean; error: string }> {
  const headers: Record<string, string> = { Accept: "application/json", "Content-Type": "application/json" };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  try {
    const res = await fetch(`${BASE}/alert-routing/test`, { method: "POST", headers, body: JSON.stringify({ channel }) });
    const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok) return { ok: false, error: body.error ?? `HTTP ${res.status}` };
    return { ok: body.ok ?? true, error: body.error ?? "" };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

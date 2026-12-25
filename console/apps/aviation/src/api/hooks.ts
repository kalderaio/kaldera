import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";
import type { NoticeFields } from "../model/vona";
import {
  BASE,
  deliverySchema,
  noticeSchema,
  observationSchema,
  recipientSchema,
  settingsSchema,
  volcanoStateSchema,
  type Notice,
  type ObservationInput,
  type RecipientInput,
  type SettingsInput,
} from "./schemas";

export const ak = {
  all: ["aviation"] as const,
  volcanoes: ["aviation", "volcanoes"] as const,
  notices: (q?: NoticeQuery) => (q ? (["aviation", "notices", "list", q] as const) : (["aviation", "notices", "list"] as const)),
  notice: (id: string) => ["aviation", "notices", "one", id] as const,
  deliveries: (id: string) => ["aviation", "notices", "deliveries", id] as const,
  observations: (q?: ObsQuery) => (q ? (["aviation", "observations", q] as const) : (["aviation", "observations"] as const)),
  recipients: ["aviation", "recipients"] as const,
  settings: ["aviation", "settings"] as const,
};

export type NoticeQuery = { volcano?: string; status?: string; code?: string; q?: string; from?: string; to?: string };
export type ObsQuery = { volcano?: string; from?: string; to?: string };

const qs = (o: Record<string, string | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : "";
};
const json = (method: string, body?: unknown): RequestInit => ({ method, body: body === undefined ? undefined : JSON.stringify(body) });

export function useVolcanoStates() {
  return useQuery({
    queryKey: ak.volcanoes,
    queryFn: async () => (await apiFetch(`${BASE}/volcanoes`, z.object({ volcanoes: z.array(volcanoStateSchema) }))).volcanoes,
    refetchInterval: 60_000,
  });
}

export function useNotices(q: NoticeQuery = {}) {
  return useQuery({
    queryKey: ak.notices(q),
    queryFn: async () => (await apiFetch(`${BASE}/notices${qs(q)}`, z.object({ notices: z.array(noticeSchema) }))).notices,
    placeholderData: keepPreviousData,
  });
}

export function useNotice(id: string | null) {
  return useQuery({ queryKey: ak.notice(id ?? ""), queryFn: () => apiFetch(`${BASE}/notices/${encodeURIComponent(id!)}`, noticeSchema), enabled: !!id });
}

export function useDeliveries(id: string | null, live: boolean) {
  return useQuery({
    queryKey: ak.deliveries(id ?? ""),
    queryFn: async () => (await apiFetch(`${BASE}/notices/${encodeURIComponent(id!)}/deliveries`, z.object({ deliveries: z.array(deliverySchema) }))).deliveries,
    enabled: !!id,
    refetchInterval: live ? 5_000 : false,
  });
}

export function useObservations(q: ObsQuery) {
  return useQuery({
    queryKey: ak.observations(q),
    queryFn: async () => (await apiFetch(`${BASE}/observations${qs(q)}`, z.object({ observations: z.array(observationSchema) }))).observations,
    placeholderData: keepPreviousData,
  });
}

export function useRecipients(enabled = true) {
  return useQuery({ queryKey: ak.recipients, queryFn: async () => (await apiFetch(`${BASE}/recipients`, z.object({ recipients: z.array(recipientSchema) }))).recipients, enabled });
}

export function useSettings(enabled = true) {
  return useQuery({ queryKey: ak.settings, queryFn: () => apiFetch(`${BASE}/settings`, settingsSchema), enabled, staleTime: 30_000 });
}

/** A mutation that refreshes everything the app shows from the service afterwards. */
function useAviationMutation<I, O>(fn: (input: I) => Promise<O>, after?: (out: O) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (out) => {
      after?.(out);
      void qc.invalidateQueries({ queryKey: ak.all });
    },
  });
}

export type NoticeBody = NoticeFields & { observation_ids: string[] };

export function useSaveNotice() {
  const qc = useQueryClient();
  return useAviationMutation(
    ({ id, body }: { id: string | null; body: NoticeBody }) => apiFetch(id ? `${BASE}/notices/${encodeURIComponent(id)}` : `${BASE}/notices`, noticeSchema, json(id ? "PUT" : "POST", body)),
    (n) => qc.setQueryData(ak.notice(n.id), n),
  );
}

export type NoticeAction = "submit" | "approve" | "send" | "return" | "correct";

export function useNoticeAction() {
  const qc = useQueryClient();
  return useAviationMutation(
    ({ id, action, comment }: { id: string; action: NoticeAction; comment?: string }) =>
      apiFetch(`${BASE}/notices/${encodeURIComponent(id)}/${action}`, noticeSchema, json("POST", action === "return" ? { comment } : {})),
    (n: Notice) => qc.setQueryData(ak.notice(n.id), n),
  );
}

export function useDeleteNotice() {
  return useAviationMutation((id: string) => apiFetch(`${BASE}/notices/${encodeURIComponent(id)}`, z.unknown(), json("DELETE")));
}

export function useRetryDeliveries() {
  return useAviationMutation((id: string) => apiFetch(`${BASE}/notices/${encodeURIComponent(id)}/deliveries/retry`, z.object({ retried: z.number() }).passthrough(), json("POST", {})));
}

export function useSaveObservation() {
  return useAviationMutation(({ id, body }: { id: string | null; body: ObservationInput }) =>
    apiFetch(id ? `${BASE}/observations/${encodeURIComponent(id)}` : `${BASE}/observations`, observationSchema, json(id ? "PUT" : "POST", body)),
  );
}

export function useDeleteObservation() {
  return useAviationMutation((id: string) => apiFetch(`${BASE}/observations/${encodeURIComponent(id)}`, z.unknown(), json("DELETE")));
}

export function useSaveRecipient() {
  return useAviationMutation(({ id, body }: { id: string | null; body: RecipientInput }) =>
    apiFetch(id ? `${BASE}/recipients/${encodeURIComponent(id)}` : `${BASE}/recipients`, recipientSchema, json(id ? "PUT" : "POST", body)),
  );
}

export function useDeleteRecipient() {
  return useAviationMutation((id: string) => apiFetch(`${BASE}/recipients/${encodeURIComponent(id)}`, z.unknown(), json("DELETE")));
}

export function useSaveSettings() {
  return useAviationMutation((body: SettingsInput) => apiFetch(`${BASE}/settings`, settingsSchema, json("PUT", body)));
}

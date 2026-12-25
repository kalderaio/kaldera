import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";
import {
  BASE,
  deliveriesSchema,
  entrySchema,
  postSchema,
  reportSchema,
  settingsSchema,
  shiftSchema,
  shiftWithEntriesSchema,
  volcanoSchema,
  type EntryInput,
  type Post,
  type ReportKind,
  type Settings,
} from "./schemas";

export const ok = {
  all: ["obslog"] as const,
  volcanoes: ["obslog", "volcanoes"] as const,
  posts: (volcano?: string) => ["obslog", "posts", volcano ?? ""] as const,
  entries: (q?: EntryQuery) => (q ? (["obslog", "entries", q] as const) : (["obslog", "entries"] as const)),
  entry: (id: string) => ["obslog", "entry", id] as const,
  shifts: (q?: ShiftQuery) => (q ? (["obslog", "shifts", q] as const) : (["obslog", "shifts"] as const)),
  shift: (id: string) => ["obslog", "shift", id] as const,
  reports: (q?: ReportQuery) => (q ? (["obslog", "reports", q] as const) : (["obslog", "reports"] as const)),
  report: (id: string) => ["obslog", "report", id] as const,
  deliveries: (id: string) => ["obslog", "deliveries", id] as const,
  settings: ["obslog", "settings"] as const,
};

export type EntryQuery = { volcano?: string; post?: string; shift?: string; from?: string; to?: string; limit?: number };
export type ShiftQuery = { volcano?: string; post?: string; status?: string; from?: string; to?: string; limit?: number };
export type ReportQuery = { volcano?: string; kind?: string; status?: string; limit?: number; offset?: number };

export const qs = (o: Record<string, string | number | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};
const json = (method: string, body?: unknown): RequestInit => ({ method, body: body === undefined ? undefined : JSON.stringify(body) });

export function useVolcanoes() {
  return useQuery({
    queryKey: ok.volcanoes,
    queryFn: async () => (await apiFetch(`${BASE}/volcanoes`, z.object({ volcanoes: z.array(volcanoSchema) }))).volcanoes,
    staleTime: 5 * 60_000,
  });
}

export function usePosts(volcano?: string) {
  return useQuery({
    queryKey: ok.posts(volcano),
    queryFn: async () => (await apiFetch(`${BASE}/posts${qs({ volcano })}`, z.object({ posts: z.array(postSchema) }))).posts,
    enabled: volcano !== "",
    refetchInterval: 60_000,
  });
}

export function useEntries(q: EntryQuery, enabled = true) {
  return useQuery({
    queryKey: ok.entries(q),
    queryFn: async () => (await apiFetch(`${BASE}/entries${qs(q)}`, z.object({ entries: z.array(entrySchema) }))).entries,
    placeholderData: keepPreviousData,
    enabled,
  });
}

export function useEntry(id: string | null) {
  return useQuery({ queryKey: ok.entry(id ?? ""), queryFn: () => apiFetch(`${BASE}/entries/${encodeURIComponent(id!)}`, entrySchema), enabled: !!id });
}

export function useShifts(q: ShiftQuery) {
  return useQuery({
    queryKey: ok.shifts(q),
    queryFn: async () => (await apiFetch(`${BASE}/shifts${qs(q)}`, z.object({ shifts: z.array(shiftSchema) }))).shifts,
    placeholderData: keepPreviousData,
  });
}

export function useShift(id: string | null) {
  return useQuery({ queryKey: ok.shift(id ?? ""), queryFn: () => apiFetch(`${BASE}/shifts/${encodeURIComponent(id!)}`, shiftWithEntriesSchema), enabled: !!id, retry: false });
}

export function useReports(q: ReportQuery) {
  return useQuery({
    queryKey: ok.reports(q),
    queryFn: () => apiFetch(`${BASE}/reports${qs(q)}`, z.object({ reports: z.array(reportSchema), total: z.number() })),
    placeholderData: keepPreviousData,
  });
}

export function useReport(id: string | null) {
  return useQuery({ queryKey: ok.report(id ?? ""), queryFn: () => apiFetch(`${BASE}/reports/${encodeURIComponent(id!)}`, reportSchema), enabled: !!id });
}

export function useDeliveries(id: string | null, enabled: boolean) {
  return useQuery({ queryKey: ok.deliveries(id ?? ""), queryFn: () => apiFetch(`${BASE}/reports/${encodeURIComponent(id!)}/deliveries`, deliveriesSchema), enabled: !!id && enabled, refetchInterval: 10_000 });
}

export function useSettings(enabled = true) {
  return useQuery({ queryKey: ok.settings, queryFn: () => apiFetch(`${BASE}/settings`, settingsSchema), enabled });
}

function useInvalidate() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ok.all });
}

export function useSaveEntry() {
  const inv = useInvalidate();
  return useMutation({
    mutationFn: ({ id, input }: { id: string | null; input: Partial<EntryInput> }) =>
      id ? apiFetch(`${BASE}/entries/${encodeURIComponent(id)}`, entrySchema, json("PUT", input)) : apiFetch(`${BASE}/entries`, entrySchema, json("POST", input)),
    onSuccess: inv,
  });
}

export function useDeleteEntry() {
  const inv = useInvalidate();
  return useMutation({ mutationFn: (id: string) => apiFetch(`${BASE}/entries/${encodeURIComponent(id)}`, z.unknown(), { method: "DELETE" }), onSuccess: inv });
}

export function useSignShift() {
  const inv = useInvalidate();
  return useMutation({
    mutationFn: ({ id, comment }: { id: string; comment: string }) => apiFetch(`${BASE}/shifts/${encodeURIComponent(id)}/sign`, shiftWithEntriesSchema, json("POST", { comment })),
    onSuccess: inv,
  });
}

export type PostInput = Omit<Post, "id" | "sample" | "current_shift">;

export function useSavePost() {
  const inv = useInvalidate();
  return useMutation({
    mutationFn: ({ id, input }: { id: string | null; input: Partial<PostInput> }) =>
      id ? apiFetch(`${BASE}/posts/${encodeURIComponent(id)}`, postSchema, json("PUT", input)) : apiFetch(`${BASE}/posts`, postSchema, json("POST", input)),
    onSuccess: inv,
  });
}

export function useDeletePost() {
  const inv = useInvalidate();
  return useMutation({ mutationFn: (id: string) => apiFetch(`${BASE}/posts/${encodeURIComponent(id)}`, z.unknown(), { method: "DELETE" }), onSuccess: inv });
}

export function useSaveSettings() {
  const inv = useInvalidate();
  return useMutation({ mutationFn: (input: Partial<Settings>) => apiFetch(`${BASE}/settings`, settingsSchema, json("PUT", input)), onSuccess: inv });
}

export function useCreateReport() {
  const inv = useInvalidate();
  return useMutation({
    mutationFn: (input: { volcano: string; kind: ReportKind; period_start: string; slot?: number }) => apiFetch(`${BASE}/reports`, reportSchema, json("POST", input)),
    onSuccess: inv,
  });
}

export function useUpdateReport() {
  const inv = useInvalidate();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: { narrative?: string; recommendations?: string; correction_note?: string } }) =>
      apiFetch(`${BASE}/reports/${encodeURIComponent(id)}`, reportSchema, json("PUT", input)),
    onSuccess: inv,
  });
}

export function useDeleteReport() {
  const inv = useInvalidate();
  return useMutation({ mutationFn: (id: string) => apiFetch(`${BASE}/reports/${encodeURIComponent(id)}`, z.unknown(), { method: "DELETE" }), onSuccess: inv });
}

export type ReportStep = "refresh" | "submit" | "return" | "sign" | "publish" | "deliveries/retry";

export function useReportStep() {
  const inv = useInvalidate();
  return useMutation({
    mutationFn: ({ id, step, comment }: { id: string; step: ReportStep; comment?: string }) =>
      apiFetch(`${BASE}/reports/${encodeURIComponent(id)}/${step}`, reportSchema, json("POST", comment === undefined ? {} : { comment })),
    onSuccess: inv,
  });
}

export function useCorrectReport() {
  const inv = useInvalidate();
  return useMutation({
    mutationFn: ({ id, note }: { id: string; note: string }) => apiFetch(`${BASE}/reports/${encodeURIComponent(id)}/correct`, reportSchema, json("POST", { note })),
    onSuccess: inv,
  });
}

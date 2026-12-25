/**
 * The platform data a notice draws on, read from the services that own it: the registry's volcanoes, the
 * activity level and assessments, events, the seismic rate and RSAM, and Broadcast's contacts.
 */
import { useMemo } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch, fetchSeries, toColumns, useStreams } from "@openkaldera/sdk";
import { useNetwork } from "@openkaldera/registry";

export type RegistryVolcano = { id: string; display_name: string; gvp_number: string; country: string; lat: number | null; lon: number | null; elevation_m: number | null };

export function useRegistryVolcanoes() {
  const q = useNetwork();
  const data = useMemo<RegistryVolcano[] | undefined>(
    () =>
      q.data?.volcanoes.map((v) => {
        const p = v.placement as { kind: string; lat?: number; lon?: number; elevation_m?: number };
        const geo = p.kind === "geo";
        return { id: v.id, display_name: v.display_name, gvp_number: v.gvp_number, country: v.country, lat: geo && typeof p.lat === "number" ? p.lat : null, lon: geo && typeof p.lon === "number" ? p.lon : null, elevation_m: geo && typeof p.elevation_m === "number" ? p.elevation_m : null };
      }),
    [q.data],
  );
  return { ...q, data, stations: q.data?.sites.filter((s) => s.code) ?? [] };
}

export const PUBLIC_LEVELS = ["normal", "waspada", "siaga", "awas"] as const;
export type PublicLevel = (typeof PUBLIC_LEVELS)[number];

const levelsSchema = z.object({
  current: z.object({ level: z.enum(PUBLIC_LEVELS), since: z.string(), assessment_id: z.string().nullish() }).nullish().transform((v) => v ?? null),
  history: z.array(z.object({ level: z.enum(PUBLIC_LEVELS).nullish(), at: z.string().nullish() }).passthrough()).nullish().transform((v) => v ?? []),
});

export function useAlertLevel(volcano: string | null) {
  return useQuery({
    queryKey: ["events", "activity-levels", volcano],
    queryFn: () => apiFetch(`/api/events/v1/activity-levels?volcano=${encodeURIComponent(volcano!)}`, levelsSchema),
    enabled: !!volcano,
    staleTime: 30_000,
    retry: false,
  });
}

/** Several volcanoes' levels at once, for the overview. */
export function useAlertLevels(volcanoes: string[]) {
  return useQueries({
    queries: volcanoes.map((v) => ({
      queryKey: ["events", "activity-levels", v],
      queryFn: () => apiFetch(`/api/events/v1/activity-levels?volcano=${encodeURIComponent(v)}`, levelsSchema),
      staleTime: 30_000,
      retry: false,
    })),
  });
}

const assessmentSchema = z.object({ id: z.string(), summary_en: z.string().nullish().transform((v) => v ?? ""), published_at: z.string().nullish().transform((v) => v ?? null), level: z.string().nullish() });

export function useLatestAssessment(volcano: string | null) {
  return useQuery({
    queryKey: ["events", "assessments", "latest-published", volcano],
    queryFn: async () => (await apiFetch(`/api/events/v1/assessments?volcano=${encodeURIComponent(volcano!)}&status=published&limit=1&offset=0`, z.object({ assessments: z.array(assessmentSchema).nullish().transform((v) => v ?? []) }))).assessments[0] ?? null,
    enabled: !!volcano,
    retry: false,
  });
}

const eventSchema = z.object({ id: z.string(), time: z.string(), type: z.string() });

/** The newest event of the given types (the eruptive ones, as the settings name them). */
export function useLatestEvent(volcano: string | null, types: string[]) {
  return useQuery({
    queryKey: ["events", "latest", volcano, types.join(",")],
    queryFn: async () => {
      const p = new URLSearchParams({ volcano: volcano!, limit: "1", type: types.join(","), start: new Date(Date.now() - 30 * 86_400_000).toISOString() });
      return (await apiFetch(`/api/events/v1/events?${p}`, z.object({ events: z.array(eventSchema).nullish().transform((v) => v ?? []) }))).events[0] ?? null;
    },
    enabled: !!volcano && types.length > 0,
    retry: false,
  });
}

const seismicitySchema = z.object({ bins: z.array(z.string()), total: z.object({ counts: z.array(z.number()) }) });

export function useSeismicRate(volcano: string | null, start: number, end: number, bin: "hour" | "day") {
  return useQuery({
    queryKey: ["events", "seismicity", "aviation", volcano, start, end, bin],
    queryFn: async () => {
      const p = new URLSearchParams({ volcano: volcano!, start: new Date(start).toISOString(), end: new Date(end).toISOString(), bin });
      const s = await apiFetch(`/api/events/v1/seismicity?${p}`, seismicitySchema);
      return s.bins.map((b, i) => ({ t: Date.parse(b), count: s.total.counts[i] ?? 0 }));
    },
    enabled: !!volcano,
    retry: false,
    staleTime: 60_000,
  });
}

/** RSAM (location RS, channel UXZ) of the stations given, else of the first stations that have it, as one point series each. */
export function useRsam(stations: string[], start: number, end: number) {
  const streams = useStreams();
  const list = useMemo(() => {
    const all = (streams.data ?? []).filter((s) => s.location === "RS" && s.channel === "UXZ");
    const mine = all.filter((s) => stations.includes(s.station));
    return (mine.length ? mine : all).slice(0, 3);
  }, [streams.data, stations]);
  const results = useQueries({
    queries: list.map((s) => ({
      queryKey: ["fdsnws", "series", "aviation", s.sid, start, end],
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchSeries({ sid: s.sid, start: new Date(start).toISOString(), end: new Date(end).toISOString(), maxPoints: 240 }, signal),
      staleTime: 60_000,
      retry: false,
    })),
  });
  const series = list.map((s, i) => {
    const d = results[i]?.data;
    const c = d ? toColumns(d) : null;
    const points: { t: number; v: number }[] = [];
    if (c) for (let k = 0; k < c.t.length; k++) points.push({ t: c.t[k]! * 1000, v: (c.min[k]! + c.max[k]!) / 2 });
    return { station: s.station, points };
  });
  return { series, pending: streams.isPending || results.some((r) => r.isPending), error: streams.error ?? results.find((r) => r.error)?.error ?? null };
}

const contactSchema = z.object({ id: z.string(), display_name: z.string(), emails: z.array(z.object({ address: z.string() })).nullish().transform((v) => v ?? []) });
export type BroadcastContact = z.infer<typeof contactSchema>;

export function useBroadcastContacts(enabled: boolean) {
  return useQuery({
    queryKey: ["broadcast", "contacts", "aviation"],
    queryFn: async () => (await apiFetch(`/api/broadcast/v1/contacts`, z.object({ contacts: z.array(contactSchema).nullish().transform((v) => v ?? []) }))).contacts,
    enabled,
    retry: false,
    staleTime: 30_000,
  });
}

export async function createBroadcastContact(input: { display_name: string; email: string; role: string }): Promise<BroadcastContact> {
  return apiFetch(`/api/broadcast/v1/contacts`, contactSchema, {
    method: "POST",
    body: JSON.stringify({ display_name: input.display_name, role: input.role, language: "en", emails: [{ label: "work", address: input.email }], notes: "Aviation notice recipient", consent: { email: { status: "opted_in", source: "written" } } }),
  });
}

const broadcastSettingsSchema = z.object({ approval_priorities: z.array(z.string()).nullish().transform((v) => v ?? []) }).passthrough();

export function useBroadcastPolicy(enabled: boolean) {
  return useQuery({ queryKey: ["broadcast", "settings", "aviation"], queryFn: () => apiFetch(`/api/broadcast/v1/settings`, broadcastSettingsSchema), enabled, retry: false, staleTime: 60_000 });
}

const mediaStream = z.object({ sid: z.string(), station: z.string(), kind: z.string(), sensor: z.string().nullish().transform((v) => v ?? "") });
export type CameraStream = z.infer<typeof mediaStream>;

export function useCameras() {
  return useQuery({
    queryKey: ["segments", "streams", "image", "aviation"],
    queryFn: async () => (await apiFetch(`/api/data/v1/segments/streams?kind=image`, z.object({ streams: z.array(mediaStream).nullish().transform((v) => v ?? []) }))).streams,
    staleTime: 60_000,
    retry: false,
  });
}

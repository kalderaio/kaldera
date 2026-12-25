/** The moment tensor service: inversions of an event's preferred origin and their waveform fits. */
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch, getToken, ApiError } from "@openkaldera/sdk";
import { momentTensorSchema } from "./schemas";

export const MT_BASE = "/api/momenttensor/v1";

export const INVERSION_TYPES = ["deviatoric", "full", "double_couple"] as const;
export type InversionType = (typeof INVERSION_TYPES)[number];

export const fitSchema = z.object({
  sid: z.string(),
  component: z.string(),
  start: z.string(),
  sample_rate: z.number(),
  observed: z.array(z.number()),
  synthetic: z.array(z.number()),
  variance_reduction: z.number().nullish().transform((v) => v ?? null),
  time_shift_s: z.number().nullish().transform((v) => v ?? 0),
});

export type Fit = z.infer<typeof fitSchema>;

export const mtRunSchema = z.object({
  id: z.string(),
  event_id: z.string(),
  catalogue: z.string().nullish().transform((v) => v ?? ""),
  volcano: z.string().nullish().transform((v) => v ?? ""),
  origin_id: z.string().nullish().transform((v) => v ?? ""),
  status: z.enum(["queued", "running", "done", "failed"]),
  error: z.string().nullish().transform((v) => v ?? ""),
  automatic: z.boolean().nullish().transform((v) => v ?? false),
  created_by: z.string().nullish().transform((v) => v ?? ""),
  created_at: z.string(),
  updated_at: z.string(),
  options: z
    .object({
      inversion_type: z.string().nullish(),
      band_hz: z.array(z.number()).nullish(),
      stations: z.array(z.string()).nullish(),
      model: z.string().nullish(),
    })
    .nullish()
    .transform((v) => v ?? {}),
  moment_tensor_id: z.string().nullish().transform((v) => v ?? ""),
  moment_tensor: momentTensorSchema.nullish().transform((v) => v ?? null),
  benchmark: z.object({ seconds: z.number().nullish() }).nullish().transform((v) => v ?? null),
  fits: z.array(fitSchema).nullish().transform((v) => v ?? []),
});

export type MtRun = z.infer<typeof mtRunSchema>;

export type RunInput = { event_id: string; inversion_type?: InversionType; band_hz?: [number, number]; stations?: string[]; model?: string };

export const runActive = (r: Pick<MtRun, "status"> | null | undefined) => r?.status === "queued" || r?.status === "running";

export async function createRun(input: RunInput): Promise<MtRun> {
  const headers: Record<string, string> = { Accept: "application/json", "Content-Type": "application/json" };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  let res: Response;
  try {
    res = await fetch(`${MT_BASE}/runs`, { method: "POST", headers, body: JSON.stringify(input) });
  } catch {
    throw new ApiError(0, "The moment tensor service cannot be reached.");
  }
  const text = await res.text();
  if (!res.ok) {
    let msg = text.trim();
    try {
      msg = (JSON.parse(text) as { error?: string }).error ?? msg;
    } catch {
      // plain text
    }
    throw new ApiError(res.status, msg || res.statusText);
  }
  return mtRunSchema.parse(JSON.parse(text));
}

/** The event's runs, newest first; polled while one is queued or running. */
export function useRuns(eventId: string | null) {
  return useQuery({
    queryKey: ["momenttensor", "runs", eventId],
    queryFn: () => apiFetch(`${MT_BASE}/runs?event_id=${encodeURIComponent(eventId!)}`, z.object({ runs: z.array(mtRunSchema).nullish().transform((v) => v ?? []) })),
    select: (d) => d.runs,
    enabled: !!eventId,
    refetchInterval: (q) => ((q.state.data?.runs ?? []).some(runActive) ? 3000 : false),
    retry: false,
  });
}

/** One run with its fits; polled until it is done or failed. */
export function useRun(id: string | null) {
  return useQuery({
    queryKey: ["momenttensor", "run", id],
    queryFn: () => apiFetch(`${MT_BASE}/runs/${encodeURIComponent(id!)}`, mtRunSchema),
    enabled: !!id,
    refetchInterval: (q) => (runActive(q.state.data) ? 2000 : false),
    staleTime: (q) => (runActive(q.state.data) ? 0 : 5 * 60_000),
    retry: false,
  });
}

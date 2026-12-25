/**
 * Stream quality control: per-minute measures, flags and GPS lock from the qc service. Flags are
 * faults (flatline, dead, persistent clipping, GPS unlocked), warnings (incomplete, latency, early clipping) or
 * information (noise-high). High amplitude is information only: at a volcano it is usually the signal, so the
 * console never shows it as a fault.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { ApiError, apiFetch, getToken } from "./api";

export const qcFlagSchema = z.object({
  kind: z.string(),
  severity: z.enum(["fault", "warning", "info"]).or(z.string()),
  since: z.string(),
  detail: z.string().nullish().transform((v) => v ?? ""),
});
export type QcFlag = z.infer<typeof qcFlagSchema>;

export const qcMinuteSchema = z.object({
  minute: z.string(),
  expected: z.number(),
  samples: z.number(),
  gaps: z.number().optional().default(0),
  min: z.number().optional(),
  max: z.number().optional(),
  rms: z.number().optional().default(0),
  clipped: z.number().optional().default(0),
  // ClickHouse sends booleans as 0 and 1.
  flat: z.union([z.boolean(), z.number()]).optional().default(false).transform((v) => Boolean(v)),
  latency_hist: z.array(z.number()).nullish().transform((v) => v ?? []),
});
export type QcMinute = z.infer<typeof qcMinuteSchema>;

const list = <T extends z.ZodTypeAny>(item: T) => z.array(item).nullish().transform((v) => v ?? []);

export const qcStreamSchema = z.object({
  sid: z.string(),
  last: qcMinuteSchema.nullish(),
  baseline_rms: z.number().nullish(),
  latency_p95: z.number().nullish(),
  flags: list(qcFlagSchema),
  noise: z.lazy(() => noiseStatusSchema).nullish(),
});
export type QcStream = z.infer<typeof qcStreamSchema>;

export const qcGpsSchema = z.object({ station: z.string(), locked: z.boolean(), since: z.string(), text: z.string().nullish().transform((v) => v ?? "") });
export type QcGps = z.infer<typeof qcGpsSchema>;

/**
 * A station's state of health: battery, temperature and mass positions (percent of full range per
 * component), with flags. The limits belong to QC (qc.SOHLimits): the console takes SOH state from the flags only.
 */
export const qcSohSchema = z.object({
  station: z.string(),
  at: z.string(),
  battery_v: z.number().nullish().transform((v) => v ?? null),
  temperature_c: z.number().nullish().transform((v) => v ?? null),
  mass_position_pct: z.record(z.string(), z.number()).nullish().transform((v) => v ?? {}),
  flags: list(qcFlagSchema),
});
export type QcSoh = z.infer<typeof qcSohSchema>;

/** QC's SOH limits, when the report carries them (the single source of the thresholds). */
export const qcSohLimitsSchema = z.object({
  battery_fault_v: z.number().nullish(),
  battery_warning_v: z.number().nullish(),
  mass_position_warning_pct: z.number().nullish(),
  temperature_low_c: z.number().nullish(),
  temperature_high_c: z.number().nullish(),
});
export type QcSohLimits = z.infer<typeof qcSohLimitsSchema>;

export const qcReportSchema = z.object({
  streams: list(qcStreamSchema),
  gps: list(qcGpsSchema),
  soh: list(qcSohSchema),
  limits: qcSohLimitsSchema.nullish().transform((v) => v ?? null),
  /** The tuning in effect, every default written out (the settings document's shape). */
  tuning: z.record(z.string(), z.unknown()).nullish(),
});
export type QcReport = z.infer<typeof qcReportSchema>;

export function useQc() {
  return useQuery({
    queryKey: ["qc", "streams"],
    queryFn: () => apiFetch("/api/qc/v1/qc/streams", qcReportSchema),
    refetchInterval: 30_000,
    retry: false,
  });
}

/** Parses NDJSON minutes, skipping lines that do not parse. */
export function parseMinutes(text: string): (QcMinute & { sid?: string })[] {
  const out: (QcMinute & { sid?: string })[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const raw = JSON.parse(line) as { sid?: string };
      const m = qcMinuteSchema.safeParse(raw);
      if (m.success) out.push({ ...m.data, sid: raw.sid });
    } catch {
      // A partial last line, or a line the schema does not know: skip it.
    }
  }
  return out.sort((a, b) => a.minute.localeCompare(b.minute));
}

/** A stream's minutes over a window (station quality trend: availability, RMS against its baseline), or only those
 * with clipped samples. */
export function useQcMinutes(sid: string | null, from: string, to: string, clippedOnly = false) {
  return useQuery({
    queryKey: ["qc", "minutes", sid, from, to, clippedOnly],
    enabled: !!sid,
    staleTime: 60_000,
    retry: false,
    queryFn: async () => {
      const token = getToken();
      const res = await fetch(`/api/qc/v1/qc/minutes?${new URLSearchParams({ sid: sid ?? "", from, to, ...(clippedOnly ? { clipped: "true" } : {}) })}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`);
      return parseMinutes(await res.text());
    },
  });
}

export const SEVERITY_ORDER = ["fault", "warning", "info"] as const;

/** Most severe first: fault, then warning, then info; ties by how long the flag has been up. */
export function sortFlags<F extends { severity: string; since: string }>(flags: F[]): F[] {
  const rank = (s: string) => {
    const i = (SEVERITY_ORDER as readonly string[]).indexOf(s);
    return i < 0 ? 9 : i;
  };
  return [...flags].sort((a, b) => rank(a.severity) - rank(b.severity) || a.since.localeCompare(b.since));
}

/** The most severe flag's severity, or null when there are none. */
export function worstSeverity(flags: { severity: string }[]): "fault" | "warning" | "info" | null {
  for (const s of SEVERITY_ORDER) if (flags.some((f) => f.severity === s)) return s;
  return null;
}

export type SohSample = { at: number; battery_v: number | null; temperature_c: number | null; mass: Record<string, number> };

/** Parses SOH history NDJSON (mass positions as `mass_pos` or `mass_position_pct`), oldest first. */
export function parseSoh(text: string): SohSample[] {
  const out: SohSample[] = [];
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as Record<string, unknown>;
      const at = typeof r.at === "string" ? Date.parse(r.at) : NaN; // RFC 3339 UTC
      if (Number.isNaN(at)) continue;
      const m = (r.mass_pos ?? r.mass_position_pct ?? {}) as Record<string, unknown>;
      const mass: Record<string, number> = {};
      for (const [k, v] of Object.entries(m)) if (num(v) !== null) mass[k] = v as number;
      out.push({ at, battery_v: num(r.battery_v), temperature_c: num(r.temperature_c), mass });
    } catch {
      // A partial last line: skip it.
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

/** A station's SOH history over the last `hours` (NET_STA, as the QC service names stations). */
export function useSohHistory(station: string | null, hours = 6) {
  return useQuery({
    queryKey: ["qc", "soh", station, hours],
    enabled: !!station,
    refetchInterval: 60_000,
    retry: false,
    queryFn: async () => {
      const to = new Date();
      const from = new Date(to.getTime() - hours * 3600_000);
      const token = getToken();
      const res = await fetch(`/api/qc/v1/qc/soh?${new URLSearchParams({ station: station ?? "", from: from.toISOString(), to: to.toISOString() })}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`);
      return parseSoh(await res.text());
    },
  });
}

/**
 * Station noise: the probabilistic PSD of every seismic channel (hour segments every half hour, corrected with the
 * registry's response to acceleration, eighth-octave periods, dB rel. 1 (m/s²)²/Hz) against Peterson's NLNM and NHNM.
 * Every curve is a grid: one value per period of `periods`, null where the channel has none.
 */
const gridSchema = z.array(z.number().nullable());
export type NoiseGrid = z.infer<typeof gridSchema>;
const optNum = z.number().nullish().transform((v) => v ?? null);

export const noiseStatusSchema = z.object({
  response: z.enum(["full", "sensitivity", "none"]).or(z.string()),
  units: z.string().nullish(),
  last_segment: z.string().nullish(),
  nlnm_distance_db: optNum,
  below_nlnm_pct: optNum,
  above_nhnm_pct: optNum,
});
export type NoiseStatus = z.infer<typeof noiseStatusSchema>;

const noiseBandSchema = z.object({ name: z.string(), min_period_s: z.number(), max_period_s: z.number() });
export type NoiseBand = z.infer<typeof noiseBandSchema>;

const noiseSummarySchema = z.object({
  segments: z.number(),
  median: gridSchema,
  mode: gridSchema,
  p10: gridSchema,
  p90: gridSchema,
  nlnm_distance_db: optNum,
  below_nlnm_pct: optNum,
  above_nhnm_pct: optNum,
  bands: list(z.object({ name: z.string(), db: optNum })),
});
export type NoiseSummary = z.infer<typeof noiseSummarySchema>;

const liveCurveSchema = z.object({ from: z.string(), windows: z.number(), db: gridSchema });
export type NoiseLive = z.infer<typeof liveCurveSchema>;

const noiseGridSchema = z.object({ periods: z.array(z.number()), nlnm: gridSchema, nhnm: gridSchema, db_min: z.number(), db_max: z.number() });

export const noiseChannelSchema = noiseSummarySchema.extend({
  sid: z.string(),
  response: z.string(),
  units: z.string().nullish(),
  last_segment: z.string().nullish(),
  flags: list(qcFlagSchema),
  live: liveCurveSchema.nullish(),
});
export type NoiseChannel = z.infer<typeof noiseChannelSchema>;

export const noiseOverviewSchema = noiseGridSchema.extend({
  at: z.string(),
  hours: z.number(),
  bands: list(noiseBandSchema),
  channels: list(noiseChannelSchema),
});
export type NoiseOverview = z.infer<typeof noiseOverviewSchema>;

export const noisePpsdSchema = noiseGridSchema.extend({
  sid: z.string(),
  from: z.string(),
  to: z.string(),
  bands: list(noiseBandSchema),
  summary: noiseSummarySchema,
  histogram: z.array(z.object({ o: z.number(), c: z.array(z.number()) })),
  time_of_day: z.array(gridSchema),
  band_series: list(z.object({ start: z.string(), db: z.array(z.number().nullable()) })),
  status: noiseStatusSchema.extend({ sid: z.string(), flags: list(qcFlagSchema) }).nullish(),
  live: liveCurveSchema.nullish(),
});
export type NoisePpsd = z.infer<typeof noisePpsdSchema>;

/** Every readable seismic channel's median PSD over the last `hours`. */
export function useNoiseOverview(hours = 24) {
  return useQuery({
    queryKey: ["qc", "noise", hours],
    queryFn: () => apiFetch(`/api/qc/v1/qc/noise?hours=${hours}`, noiseOverviewSchema),
    refetchInterval: 300_000,
    retry: false,
  });
}

/** One channel's PPSD over the last `days`. */
export function useNoisePpsd(sid: string | null, days = 7) {
  return useQuery({
    queryKey: ["qc", "noise", "ppsd", sid, days],
    enabled: !!sid,
    staleTime: 120_000,
    retry: false,
    queryFn: () => {
      const to = new Date();
      const from = new Date(to.getTime() - days * 86_400_000);
      const q = new URLSearchParams({ sid: sid ?? "", from: from.toISOString().replace(/\.\d+Z$/, "Z"), to: to.toISOString().replace(/\.\d+Z$/, "Z") });
      return apiFetch(`/api/qc/v1/qc/noise/ppsd?${q}`, noisePpsdSchema);
    },
  });
}

/** A noise PSD archive backfill: the half hours missing from the store over [from, to), computed by QC's leader. */
export const noiseBackfillSchema = z.object({
  id: z.number(),
  days: z.number(),
  from: z.string(),
  to: z.string(),
  state: z.enum(["queued", "running", "done", "cancelled", "failed"]).or(z.string()),
  requested_by: z.string(),
  requested_at: z.string(),
  started_at: z.string().nullish(),
  finished_at: z.string().nullish(),
  channels: z.number(),
  channels_done: z.number(),
  cursor: z.string().nullish(),
  cursor_at: z.string().nullish(),
  segments: z.number(),
  error: z.string().nullish(),
});
export type NoiseBackfill = z.infer<typeof noiseBackfillSchema>;

export const noiseBackfillsSchema = z.object({ enabled: z.boolean(), max_days: z.number(), jobs: list(noiseBackfillSchema) });
export type NoiseBackfills = z.infer<typeof noiseBackfillsSchema>;

const BACKFILL = "/api/qc/v1/qc/noise/backfill";

/** The backfill's availability and the recent jobs; polled faster while one is active. */
export function useNoiseBackfills() {
  return useQuery({
    queryKey: ["qc", "noise", "backfill"],
    queryFn: () => apiFetch(BACKFILL, noiseBackfillsSchema),
    refetchInterval: (q) => (q.state.data?.jobs.some((j) => j.state === "queued" || j.state === "running") ? 5_000 : 60_000),
    retry: false,
  });
}

export function useStartNoiseBackfill() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (days: number) => apiFetch(BACKFILL, noiseBackfillSchema, { method: "POST", body: JSON.stringify({ days }) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["qc", "noise", "backfill"] }),
  });
}

export function useCancelNoiseBackfill() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => apiFetch(`${BACKFILL}/${id}/cancel`, z.unknown(), { method: "POST" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["qc", "noise", "backfill"] }),
  });
}

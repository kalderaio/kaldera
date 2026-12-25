import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { snapshotOptions, withSnapshot } from "./snapshot";
import { format } from "@openkaldera/i18n";
import { ApiError, apiFetch, getToken } from "./api";
import { sdkMessages } from "./messages";

// Streams, time series, per-hop watermarks and gateway status.

// ---- streams and series (fdsnws) ------------------------------------------------------------------

export const streamSchema = z.object({
  sid: z.string(),
  network: z.string(),
  station: z.string(),
  location: z.string(),
  channel: z.string(),
  /** waveform, scalar, log, or file (segment streams such as hourly RINEX); unknown kinds pass through. */
  kind: z.enum(["waveform", "scalar", "log", "file"]).or(z.string()),
  sample_rate: z.number(),
  sensor: z.string().nullish().transform((v) => v ?? ""),
  /** Overall sensitivity (counts per gain_unit, e.g. M/S) for physical units on charts; absent when unknown. */
  gain: z.number().nullish(),
  gain_unit: z.string().nullish(),
});
export type StreamInfo = z.infer<typeof streamSchema>;

const streamsBody = z.object({ streams: z.array(streamSchema) });

export function useStreams() {
  return useQuery({
    queryKey: ["fdsnws", "streams"],
    // The last answer renders at once on a reload; the list is refreshed in the background.
    queryFn: withSnapshot("streams", () => apiFetch("/api/fdsnws/v1/streams", streamsBody)),
    ...snapshotOptions<z.infer<typeof streamsBody>>("streams"),
    select: (d) => d.streams,
    staleTime: 60_000,
  });
}

export const seriesSchema = z.object({
  sid: z.string(),
  kind: z.string(),
  sample_rate: z.number(),
  start: z.string(),
  end: z.string(),
  decimated: z.boolean(),
  points: z.array(z.object({ t: z.string(), min: z.number(), max: z.number() })),
  gaps: z.array(z.object({ start: z.string(), end: z.string() })).nullish().transform((v) => v ?? []),
});
export type Series = z.infer<typeof seriesSchema>;

/** Columnar form of a series for the chart: times in seconds since the epoch, with min and max per point. */
export type SeriesColumns = { t: Float64Array; min: Float64Array; max: Float64Array; decimated: boolean; gaps: { start: number; end: number }[] };

export function toColumns(s: Series): SeriesColumns {
  const n = s.points.length;
  const t = new Float64Array(n);
  const min = new Float64Array(n);
  const max = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const p = s.points[i]!;
    t[i] = Date.parse(p.t) / 1000;
    min[i] = p.min;
    max[i] = p.max;
  }
  return { t, min, max, decimated: s.decimated, gaps: s.gaps.map((g) => ({ start: Date.parse(g.start) / 1000, end: Date.parse(g.end) / 1000 })) };
}

export type SeriesRequest = { sid: string; start: string; end: string; maxPoints: number };

/**
 * Fetches a series at about one point per pixel. The server decimates with min/max envelopes, so a month of 100 Hz
 * data stays a few thousand points. 204 means no data.
 */
export async function fetchSeries(r: SeriesRequest, signal?: AbortSignal): Promise<Series | null> {
  const q = new URLSearchParams({ sid: r.sid, start: r.start, end: r.end, max_points: String(Math.max(16, Math.round(r.maxPoints))) });
  const token = getToken();
  const res = await fetch(`/api/fdsnws/v1/series?${q}`, { headers: token ? { Authorization: `Bearer ${token}` } : {}, signal });
  if (res.status === 204) return null;
  const text = await res.text();
  if (!res.ok) throw new ApiError(res.status, text.trim() || res.statusText);
  const parsed = seriesSchema.safeParse(JSON.parse(text));
  if (!parsed.success) throw new ApiError(502, format(sdkMessages, "unexpected", { path: "/v1/series", issue: parsed.error.issues[0]?.message ?? "invalid" }));
  return parsed.data;
}

export function useSeries(r: SeriesRequest | null) {
  return useQuery({
    queryKey: ["fdsnws", "series", r],
    queryFn: ({ signal }) => fetchSeries(r!, signal),
    enabled: r !== null && r.sid !== "",
    placeholderData: keepPreviousData,
  });
}

// ---- backend exports ------------------------------------------------------------------------------

/** Export formats the platform serves. Exports are produced by the backend, never assembled in the browser. */
export type WaveformExportFormat = "csv" | "miniseed" | "miniseed3";

export function waveformExportUrl(sid: string, start: string, end: string, fmt: WaveformExportFormat): string {
  return `/api/fdsnws/v1/export?${new URLSearchParams({ sid, start, end, format: fmt })}`;
}

export function observationsExportUrl(station: string, channel: string, from: string, to: string): string {
  return `/api/data/v1/observations/export?${new URLSearchParams({ station, channel, from, to, format: "csv" })}`;
}

/**
 * Downloads a backend export with the session token. The token is sent in the Authorization header, never in the
 * URL, so it does not end up in server logs or browser history; the body is streamed to a Blob and saved.
 */
export async function downloadExport(url: string): Promise<void> {
  const token = getToken();
  const res = await fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) throw new ApiError(res.status, format(sdkMessages, "downloadFailed", { status: res.status }));
  const disposition = res.headers.get("Content-Disposition") ?? "";
  const name = /filename="?([^";]+)"?/.exec(disposition)?.[1] ?? "export";
  const href = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = href;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

// ---- per-hop watermarks ---------------------------------------------------------------------------

export const watermarkSchema = z.object({
  sid: z.string(),
  records: z.number(),
  samples: z.number(),
  last_end: z.string(),
  last_arrival: z.string(),
  latency_seconds: z.number(),
  rejected: z.number().optional(),
});
export type Watermark = z.infer<typeof watermarkSchema>;

export function useIngestWatermarks() {
  return useQuery({
    queryKey: ["watermarks", "ingest"],
    queryFn: () => apiFetch("/api/ingest/v1/waveforms/watermarks", z.object({ hop: z.string(), streams: z.array(watermarkSchema) })),
    select: (d) => d.streams,
    refetchInterval: 5_000,
  });
}

export function useArchiveWatermarks() {
  return useQuery({
    queryKey: ["watermarks", "archive"],
    queryFn: () =>
      apiFetch(
        "/api/wavearchive/v1/watermarks",
        z.object({
          hop: z.string(),
          archive: z.object({ Added: z.number(), Duplicates: z.number(), Conflicts: z.number(), Truncated: z.number() }),
          streams: z.array(watermarkSchema),
        }),
      ),
    refetchInterval: 5_000,
  });
}

// ---- gateways -------------------------------------------------------------------------------------

const optStr = z.string().nullish().transform((v) => v ?? "");
const num = z.number().nullish().transform((v) => v ?? 0);

export const gatewayStatusSchema = z.object({
  gateway_id: z.string(),
  /** The version of the desired state (the registry's mapping) the gateway applied. */
  desired_version: z.string().nullish().transform((v) => v ?? ""),
  /** Each source the gateway reads and its health. Scream! adds name, last_seq and pending_recovery; SeedLink server and stations. */
  sources: z
    .array(
      z.object({
        id: z.string(),
        kind: z.string(),
        addr: z.string(),
        mapped_streams: num,
        connected: z.boolean().nullish().transform((v) => v ?? false),
        since: optStr,
        message: optStr,
        last_packet: z.string().nullish().transform((v) => v ?? null),
        lag_seconds: num,
        packets: num,
        gaps: num,
        lost: num,
        name: optStr,
        last_seq: z.number().nullish().transform((v) => v ?? null),
        pending_recovery: num,
        server: optStr,
        stations: z
          .array(
            z.object({
              station: z.string(),
              seq: z.number().nullish().transform((v) => v ?? null),
              last_packet: z.string().nullish().transform((v) => v ?? null),
              refused: z.boolean().nullish().transform((v) => v ?? false),
            }),
          )
          .nullish()
          .transform((v) => v ?? []),
      }),
    )
    .nullish()
    .transform((v) => v ?? []),
  conditions: z
    .array(
      z.object({
        type: z.string(),
        status: z.boolean(),
        reason: z.string().nullish().transform((v) => v ?? ""),
        cause: z.string().nullish().transform((v) => v ?? ""),
        layer: z.string().nullish().transform((v) => v ?? ""),
        message: z.string().nullish().transform((v) => v ?? ""),
        since: z.string(),
      }),
    )
    .nullish()
    .transform((v) => v ?? []),
  counters: z.record(z.string(), z.number()),
  buffer_pending_bytes: z.number(),
  streams: z
    .array(z.object({ sid: z.string(), records: z.number(), samples: z.number(), last_end: z.string(), last_arrival: z.string(), latency_seconds: z.number() }))
    .nullish()
    .transform((v) => v ?? []),
  unmapped: z
    .array(
      z.object({
        source: optStr,
        system_id: optStr,
        stream_id: optStr,
        network: optStr,
        station: optStr,
        location: optStr,
        channel: optStr,
        kind: optStr,
        sample_rate: num,
        blocks: num,
        first: z.string(),
        last: z.string(),
      }),
    )
    .nullish()
    .transform((v) => v ?? []),
  status_text: z.record(z.string(), z.string()).nullish().transform((v) => v ?? {}),
  /** Radio link probes behind the gateway, when it runs them; packet loss is a fraction, 0 to 1. */
  links: z
    .array(
      z.object({
        link_id: z.string(),
        target: z.string().nullish().transform((v) => v ?? ""),
        up: z.boolean(),
        since: z.string().nullish().transform((v) => v ?? null),
        rtt_ms: z.number().nullish().transform((v) => v ?? null),
        loss: z.number().nullish().transform((v) => v ?? null),
        signal: z
          .object({ rssi_dbm: z.number().nullish().transform((v) => v ?? null), snr_db: z.number().nullish().transform((v) => v ?? null) })
          .nullish()
          .transform((v) => v ?? null),
      }),
    )
    .nullish()
    .transform((v) => v ?? []),
});
export type GatewayStatus = z.infer<typeof gatewayStatusSchema>;
export type GatewayLink = GatewayStatus["links"][number];

/**
 * Gateways push their status to the device service, which is how the platform sees them: gateways sit on the
 * office LAN, out of reach of the cluster. `online` means the last push is under 30 seconds old.
 */
export const gatewayReportSchema = z.object({
  id: z.string(),
  /** The gateway's full resource name. */
  name: z.string().nullish().transform((v) => v ?? ""),
  received_at: z.string(),
  online: z.boolean(),
  status: gatewayStatusSchema,
  /** The version of the desired state the registry gives the gateway now; equal to status.desired_version once applied. */
  desired_version: z.string().nullish().transform((v) => v ?? ""),
});
export type GatewayReport = z.infer<typeof gatewayReportSchema>;

export function useGateways() {
  return useQuery({
    queryKey: ["device", "gateways"],
    queryFn: () => apiFetch("/api/device/v1/gateways", z.object({ gateways: z.array(gatewayReportSchema).nullish().transform((v) => v ?? []) })),
    select: (d) => [...d.gateways].sort((a, b) => a.id.localeCompare(b.id)),
    refetchInterval: 5_000,
  });
}

// ---- health service (platform/cmd/health) --------------------------------------------------------

/**
 * The health service computes per-hop watermarks and root causes by layer. The
 * console shows its verdict; it does not re-derive the rules. The raw watermark endpoints above are for drill-down.
 */
export type Hop = "gateway" | "ingest" | "archive";
export const HOPS: Hop[] = ["gateway", "ingest", "archive"];

export const LAYERS = ["field-infrastructure", "connectivity", "acquisition", "streams", "data-services", "applications"] as const;
export type Layer = (typeof LAYERS)[number];

const layerSchema = z.string() as z.ZodType<Layer | (string & {})>;
const resourceSchema = z.object({ id: z.string(), kind: z.string(), layer: layerSchema });
export type HealthResource = z.infer<typeof resourceSchema>;

const arr = <T extends z.ZodTypeAny>(item: T) => z.array(item).nullish().transform((v) => v ?? []);

export const incidentSchema = z.object({
  root: resourceSchema,
  reason: z.string(),
  evidence: arr(z.string()),
  impacted: arr(resourceSchema),
});
export type Incident = z.infer<typeof incidentSchema>;

export const trackedIncidentSchema = incidentSchema.extend({
  key: z.string(),
  owner: z.string().nullish().transform((v) => v ?? ""),
  opened_at: z.string(),
  last_seen: z.string(),
  resolved_at: z.string().nullish(),
});
export type TrackedIncident = z.infer<typeof trackedIncidentSchema>;

export const streamHealthSchema = z.object({
  sid: z.string(),
  gateway_last_end: z.string().nullish(),
  ingest_last_end: z.string().nullish(),
  archive_last_end: z.string().nullish(),
  stops_at: z.enum(["gateway", "ingest", "archive"]).nullish(),
  root_cause: z.string().nullish(),
  /** QC warnings and information on a stream whose data arrives (faults become incidents instead). */
  quality: z
    .array(z.object({ kind: z.string(), severity: z.string(), since: z.string(), detail: z.string().nullish().transform((v) => v ?? "") }))
    .nullish()
    .transform((v) => v ?? []),
});
export type StreamHealth = z.infer<typeof streamHealthSchema>;

export const healthReportSchema = z.object({
  at: z.string(),
  healthy: z.boolean(),
  incidents_by_layer: z.record(z.string(), z.number()).nullish().transform((v) => v ?? {}),
  incidents: arr(incidentSchema),
  open: arr(trackedIncidentSchema),
  streams: arr(streamHealthSchema),
});
export type HealthReport = z.infer<typeof healthReportSchema>;

export function useHealth() {
  return useQuery({
    queryKey: ["health-report"],
    queryFn: () => apiFetch("/api/health/v1/health", healthReportSchema),
    refetchInterval: 5_000,
    placeholderData: keepPreviousData,
  });
}

export function useIncidentHistory() {
  return useQuery({
    queryKey: ["health-report", "history"],
    queryFn: () => apiFetch("/api/health/v1/incidents/history", z.object({ incidents: arr(trackedIncidentSchema) })),
    select: (d) => d.incidents,
    refetchInterval: 30_000,
  });
}

/** Open incidents grouped by layer, lowest layer first (a fault low in the stack explains the ones above it). */
export function incidentsByLayer(open: TrackedIncident[]): { layer: string; incidents: TrackedIncident[] }[] {
  const order = (l: string) => {
    const i = (LAYERS as readonly string[]).indexOf(l);
    return i < 0 ? LAYERS.length : i;
  };
  const groups = new Map<string, TrackedIncident[]>();
  for (const inc of open) {
    const l = inc.root.layer;
    groups.set(l, [...(groups.get(l) ?? []), inc]);
  }
  return [...groups.entries()].sort((a, b) => order(a[0]) - order(b[0])).map(([layer, incidents]) => ({ layer, incidents }));
}

// ---- station site names (StationXML) -------------------------------------------------------------

/** Site names by NET.STA from StationXML (level=station). Parsed with DOMParser; namespace-agnostic. */
export function parseStationSites(xml: string): Map<string, string> {
  const out = new Map<string, string>();
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  for (const net of Array.from(doc.getElementsByTagNameNS("*", "Network"))) {
    const code = net.getAttribute("code") ?? "";
    for (const sta of Array.from(net.getElementsByTagNameNS("*", "Station"))) {
      const name = sta.getElementsByTagNameNS("*", "Site")[0]?.getElementsByTagNameNS("*", "Name")[0]?.textContent?.trim();
      if (name) out.set(`${code}.${sta.getAttribute("code") ?? ""}`, name);
    }
  }
  return out;
}

/** Fetched once per session: site names change rarely, and the picker only uses them for search. */
export function useStationSites() {
  return useQuery({
    queryKey: ["fdsnws", "station-sites"],
    queryFn: async () => {
      const token = getToken();
      const res = await fetch("/api/fdsnws/fdsnws/station/1/query?level=station", { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`);
      return parseStationSites(await res.text());
    },
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
  });
}

/** Streams the health service sees arriving at the archive (no stop at any hop). null when it is not available. */
export function onlineStreams(report: HealthReport | undefined): Set<string> | null {
  if (!report || report.streams.length === 0) return null;
  return new Set(report.streams.filter((s) => !s.stops_at).map((s) => s.sid));
}

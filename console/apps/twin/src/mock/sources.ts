/**
 * What the twin is assembled from: the platform's own services, read as the signed-in person. The real twin service
 * subscribes to their events; the mock reads them on demand (cached briefly) and falls back to a small built-in
 * network when a source does not answer, so the preview works anywhere.
 */
import { z } from "zod";
import { networkDocSchema, type NetworkDocument } from "@openkaldera/registry";
import { apiFetch, gatewayReportSchema, healthReportSchema, qcReportSchema, statusResponseSchema, trackedIncidentSchema, type HealthReport, type QcReport, type StationRow, type TrackedIncident } from "@openkaldera/sdk";
import { stationOfSid, type GatewayInfo } from "../model/graph";
import type { EventInput } from "../model/coverage";
import { FALLBACK_NETWORK } from "./fallback";

export type Sources = {
  doc: NetworkDocument;
  gateways: (GatewayInfo & { online: boolean; links: { link_id: string; up: boolean; rtt_ms: number | null; loss: number | null }[] })[];
  devices: StationRow[];
  qc: QcReport | null;
  health: HealthReport | null;
  /** True when the registry answered: the network is the platform's, not the built-in one. */
  live: boolean;
};

async function tryFetch<T>(path: string, schema: z.ZodType<T>): Promise<T | null> {
  try {
    return await apiFetch(path, schema);
  } catch {
    return null;
  }
}

const gatewaysSchema = z.object({ gateways: z.array(gatewayReportSchema).nullish().transform((v) => v ?? []) });

let cache: { at: number; value: Promise<Sources> } | null = null;
const TTL = 20_000;

export function loadSources(): Promise<Sources> {
  if (cache && Date.now() - cache.at < TTL) return cache.value;
  const value = (async (): Promise<Sources> => {
    const [doc, gw, status, qc, health] = await Promise.all([
      tryFetch("/api/registry/v1/network", networkDocSchema),
      tryFetch("/api/device/v1/gateways", gatewaysSchema),
      tryFetch("/api/device/v1/stations/status", statusResponseSchema),
      tryFetch("/api/qc/v1/qc/streams", qcReportSchema),
      tryFetch("/api/health/v1/health", healthReportSchema),
    ]);
    const live = !!doc && doc.sites.some((s) => s.kind === "station");
    const network = live ? doc! : FALLBACK_NETWORK;
    const stationCodes = network.sites.filter((s) => s.kind === "station").map((s) => s.code);
    const gateways = gw?.gateways.length
      ? gw.gateways.map((g) => {
          const streams = (g.status.streams ?? []).map((s) => s.sid);
          return {
            id: g.id,
            name: g.name,
            online: g.online,
            streams,
            stations: [...new Set(streams.map(stationOfSid))].filter((s) => stationCodes.includes(s)).sort(),
            links: (g.status.links ?? []).map((l) => ({ link_id: l.link_id, up: l.up, rtt_ms: l.rtt_ms ?? null, loss: l.loss ?? null })),
          };
        })
      : fallbackGateways(stationCodes);
    return { doc: network, gateways, devices: status?.stations ?? [], qc, health, live };
  })();
  cache = { at: Date.now(), value };
  return value;
}

export const clearSourceCache = () => {
  cache = null;
};

function fallbackGateways(stations: string[]): Sources["gateways"] {
  const streams = (code: string) => ["Z", "N", "E"].map((c) => `FDSN:XX_${code}_00_H_H_${c}`);
  return ["gw-a", "gw-b"].map((id) => ({ id, name: "", online: true, stations, streams: stations.flatMap(streams), links: [] }));
}

const pickSchema = z.object({ sid: z.string(), phase: z.string() });
const eventSchema = z.object({
  id: z.string(),
  name: z.string().nullish().transform((v) => v ?? ""),
  time: z.string(),
  magnitude: z.number().nullish(),
  picks: z.array(pickSchema).nullish().transform((v) => v ?? []),
  origin: z.object({ latitude: z.number(), longitude: z.number() }).nullish(),
});

/** Recent located events of the volcano, with the stations that picked a P phase. */
export async function loadEvents(volcano: string, days = 30): Promise<EventInput[]> {
  if (!volcano) return [];
  const end = new Date();
  const start = new Date(end.getTime() - days * 86_400_000);
  const q = new URLSearchParams({ volcano, start: start.toISOString(), end: end.toISOString(), limit: "200" });
  const res = await tryFetch(`/api/events/v1/events?${q}`, z.object({ events: z.array(eventSchema).nullish().transform((v) => v ?? []) }));
  return (res?.events ?? [])
    .filter((e) => e.origin)
    .map((e) => ({
      id: e.id,
      name: e.name,
      time: e.time,
      magnitude: e.magnitude ?? null,
      lon: e.origin!.longitude,
      lat: e.origin!.latitude,
      picked: [...new Set(e.picks.filter((p) => p.phase.toUpperCase().startsWith("P")).map((p) => stationOfSid(p.sid)))],
    }));
}

const registryChangesSchema = z.object({ events: networkDocSchema.shape.events });
export type RegistryEvent = NetworkDocument["events"][number];

export async function loadRegistryChanges(since: string): Promise<RegistryEvent[]> {
  const q = new URLSearchParams({ since, limit: "500", offset: "0" });
  return (await tryFetch(`/api/registry/v1/changes?${q}`, registryChangesSchema))?.events ?? [];
}

export async function loadIncidents(): Promise<TrackedIncident[]> {
  return (await tryFetch("/api/health/v1/incidents/history", z.object({ incidents: z.array(trackedIncidentSchema).nullish().transform((v) => v ?? []) })))?.incidents ?? [];
}

const str = z.string().nullish().transform((v) => v ?? "");
const scheduleSchema = z.object({
  id: z.string(),
  name: str,
  station: str,
  site_id: str,
  asset_id: str,
  title: z.string(),
  log: z.array(z.object({ id: z.string(), day: z.string(), by: str, notes: str, task_id: str })).nullish().transform((v) => v ?? []),
});

export async function loadMaintenance(): Promise<z.infer<typeof scheduleSchema>[]> {
  return (await tryFetch("/api/planner/v1/maintenance", z.object({ schedules: z.array(scheduleSchema).nullish().transform((v) => v ?? []) })))?.schedules ?? [];
}

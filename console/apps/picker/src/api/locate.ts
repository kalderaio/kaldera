/** Interactive location: a trial from the locator (nothing stored) and saving it as the analyst's origin. */
import { z } from "zod";
import { apiFetch } from "@openkaldera/sdk";
import { BASE } from "./base";
import { send } from "./events";
import { arrivalSchema, num, originSchema, type CatalogEvent } from "./schemas";
import type { Volcano } from "./types";

export const LOCATOR_BASE = "/api/locator/v1";
export const HOMOGENEOUS_MODEL = "homogeneous";

export const locateResultSchema = z.object({
  event_id: z.string(),
  based_on_version: z.number(),
  volcano: z.string(),
  origin: originSchema,
  arrivals: z.array(arrivalSchema),
  options: z.object({
    model: z.string(),
    depth_km: num,
    weights: z.array(z.object({ sid: z.string(), phase: z.string(), weight: z.number() })).nullish().transform((v) => v ?? []),
  }),
  warnings: z.array(z.string()).nullish().transform((v) => v ?? []),
});

export type LocateResult = z.infer<typeof locateResultSchema>;

export type TrialPick = { sid: string; phase: "P" | "S"; time: string; uncertainty_s?: number | null; weight: number };

export type LocateRequest = { picks: TrialPick[]; model: string | null; depth_km: number | null };

export function locateEvent(id: string, body: LocateRequest): Promise<LocateResult> {
  return apiFetch(`${LOCATOR_BASE}/events/${encodeURIComponent(id)}/locate`, locateResultSchema, { method: "POST", body: JSON.stringify(body) });
}

/** The models an analyst may choose: the volcano's own layered model, the alternatives, then the half-space. */
export function locationModels(v: Volcano | null): { name: string; layered: boolean }[] {
  const loc = v?.location;
  const out: { name: string; layered: boolean }[] = [];
  for (const m of [loc?.model, ...(loc?.models ?? [])]) if (m?.name && m.layers.length && !out.some((x) => x.name === m.name)) out.push({ name: m.name, layered: true });
  if (loc?.vp_km_s || !out.length) out.push({ name: HOMOGENEOUS_MODEL, layered: false });
  return out;
}

const MANUAL = "manual-";

/** Saves a trial as the analyst's origin for the event version it read, with the options it was located with. */
export function saveAnalystOrigin(r: LocateResult): Promise<CatalogEvent> {
  const { id: _id, author: _author, created_at: _created, arrivals: _arrivals, options: _options, ...origin } = r.origin;
  const body = {
    based_on_version: r.based_on_version,
    origin: { ...origin, method: (MANUAL + origin.method).slice(0, 64), evaluation_mode: "manual", evaluation_status: "confirmed", options: r.options },
    arrivals: r.arrivals.map((a) => ({ ...a, residual_s: a.residual_s ?? 0, distance_km: a.distance_km ?? 0, azimuth_deg: a.azimuth_deg ?? 0, weight: a.weight ?? 0 })),
  };
  return send("PUT", `${BASE}/events/${encodeURIComponent(r.event_id)}/origin`, body) as Promise<CatalogEvent>;
}

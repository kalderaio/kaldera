/** The catalogue's vocabulary: event types and the volcanoes (catalogues) with their settings. */
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch, snapshotOptions, withSnapshot } from "@openkaldera/sdk";
import { BASE } from "./base";

export const eventTypeSchema = z.object({
  code: z.string(),
  name_en: z.string(),
  name_id: z.string().nullish().transform((v) => v ?? ""),
  color: z.string(),
  observation: z.string().nullish().transform((v) => v ?? ""),
  sort: z.number().nullish().transform((v) => v ?? 0),
  active: z.boolean().nullish().transform((v) => v ?? true),
});

export type EventType = z.infer<typeof eventTypeSchema>;

/** The platform's type for a detection nobody has typed yet. */
export const RESERVED_TYPE = "AUTO";

/** A 1-D layered velocity model: each layer from its top down to the next one's. */
export const layeredModelSchema = z.object({
  name: z.string().nullish().transform((v) => v ?? ""),
  version: z.number().nullish().transform((v) => v ?? 1),
  layers: z.array(z.object({ top_km: z.number(), vp_km_s: z.number(), vp_vs: z.number().nullish().transform((v) => v ?? 1.73) })).nullish().transform((v) => v ?? []),
  calibrated: z.boolean().nullish().transform((v) => v ?? false),
});

export type LayeredModel = z.infer<typeof layeredModelSchema>;

export const volcanoSchema = z.object({
  id: z.string(),
  display_name: z.string(),
  timezone: z.string(),
  magnitude: z
    .object({
      streams: z.array(z.string()).nullish().transform((v) => v ?? []),
      /** Which magnitude type is preferred when an event has several, first to last. */
      order: z.array(z.string()).nullish().transform((v) => v ?? []),
      /** The analyst's ML from Wood-Anderson amplitudes. */
      wa: z.object({ amplitude: z.string().nullish(), a: z.number().nullish(), b: z.number().nullish(), c: z.number().nullish(), calibrated: z.boolean().nullish() }).nullish(),
      /** The duration magnitude's coda and formula settings. */
      md: z.record(z.string(), z.unknown()).nullish(),
    })
    .passthrough()
    .nullish(),
  /** Location settings; the summit anchors the hypocentre maps and sections. */
  location: z
    .object({
      summit: z
        .object({
          latitude: z.number().nullish(),
          longitude: z.number().nullish(),
          lat: z.number().nullish(),
          lon: z.number().nullish(),
          elevation_m: z.number().nullish(),
        })
        .nullish(),
      vp_km_s: z.number().nullish(),
      vp_vs: z.number().nullish(),
      max_depth_km: z.number().nullish(),
      model: layeredModelSchema.nullish(),
      velocity_model: layeredModelSchema.nullish(),
      /** Other layered models analysts may locate or relocate in. */
      models: z.array(layeredModelSchema).nullish(),
      radius_km: z.number().nullish(),
      /** Which origin method is preferred, first to last (manual, relocated, absolute, homogeneous). */
      preference: z.array(z.string()).nullish(),
    })
    .passthrough()
    .nullish(),
  /** NET.STA codes of the volcano's seismic stations. */
  stations: z.array(z.string()).nullish(),
  /** The spectral application's bands; the frequency index's come from here. */
  spectral: z
    .object({
      fi: z.object({ lower: z.tuple([z.number(), z.number()]), upper: z.tuple([z.number(), z.number()]) }).nullish(),
      ssam: z.object({ low_hz: z.number(), high_hz: z.number(), bands: z.number() }).nullish(),
    })
    .passthrough()
    .nullish(),
  /** The STA/LTA detector's settings, for the workbench's characteristic-function view. */
  detector: z
    .object({
      band_hz: z.tuple([z.number(), z.number()]).nullish(),
      sta_s: z.number().nullish(),
      lta_s: z.number().nullish(),
      trigger_on: z.number().nullish(),
      trigger_off: z.number().nullish(),
    })
    .passthrough()
    .nullish(),
  /** The local mains frequency, the notch filter's default. */
  waveforms: z.object({ mains_hz: z.number().nullish() }).passthrough().nullish(),
  /** Waveform similarity: the window and band its correlations use. */
  similarity: z
    .object({
      channel: z.string().nullish(),
      band_hz: z.tuple([z.number(), z.number()]).nullish(),
      pre_s: z.number().nullish(),
      post_s: z.number().nullish(),
      max_lag_s: z.number().nullish(),
      cc_threshold: z.number().nullish(),
    })
    .passthrough()
    .nullish(),
});

export type Volcano = z.infer<typeof volcanoSchema>;

const typesBody = z.object({ types: z.array(eventTypeSchema) });

const volcanoesBody = z.object({ volcanoes: z.array(volcanoSchema) });

export function useEventTypes() {
  return useQuery({
    queryKey: ["events", "types"],
    queryFn: withSnapshot("event-types", () => apiFetch(`${BASE}/event-types`, typesBody)),
    ...snapshotOptions<z.infer<typeof typesBody>>("event-types"),
    select: (d) => [...d.types].sort((a, b) => a.sort - b.sort || a.code.localeCompare(b.code)),
    staleTime: 10 * 60_000,
  });
}

export function useVolcanoes() {
  return useQuery({
    queryKey: ["events", "volcanoes"],
    queryFn: withSnapshot("volcanoes", () => apiFetch(`${BASE}/volcanoes`, volcanoesBody)),
    ...snapshotOptions<z.infer<typeof volcanoesBody>>("volcanoes"),
    select: (d) => d.volcanoes,
    staleTime: 10 * 60_000,
  });
}

/** Type colour and name by code, with a neutral fallback for codes the client does not know yet. */
export function typeInfo(types: EventType[] | undefined, code: string, locale: string): { color: string; name: string } {
  const t = types?.find((x) => x.code === code);
  return { color: t?.color ?? "#8b92a8", name: t ? (locale === "id" && t.name_id ? t.name_id : t.name_en) : code };
}

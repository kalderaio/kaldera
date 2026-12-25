/**
 * What an analysis of one station needs from the platform: the volcano that lists it (and that volcano's FI bands
 * from its spectral settings), the volcano's summit, and the positions of its stations.
 */
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "./api";

const band = z.tuple([z.number(), z.number()]);
const volcanoesSchema = z.object({
  volcanoes: z
    .array(
      z.object({
        id: z.string(),
        display_name: z.string(),
        stations: z.array(z.string()).nullish(),
        spectral: z.object({ fi: z.object({ lower: band, upper: band }).nullish() }).passthrough().nullish(),
        location: z.object({ summit: z.object({ lat: z.number().nullish(), lon: z.number().nullish(), latitude: z.number().nullish(), longitude: z.number().nullish() }).nullish() }).passthrough().nullish(),
      }),
    )
    .nullish()
    .transform((v) => v ?? []),
});

const inventorySchema = z.object({
  networks: z
    .array(z.object({ code: z.string(), stations: z.array(z.object({ code: z.string(), latitude: z.number(), longitude: z.number() })).nullish() }))
    .nullish(),
});

export type StationFiSource = { kind: "bands"; bands: { lower: [number, number]; upper: [number, number] }; volcano: string } | { kind: "unset"; volcano: string } | { kind: "none" };
export type StationPlace = { code: string; latitude: number; longitude: number; kind: "station" | "summit" };

/** The FI source and map places for a station (NET.STA). */
export function useStationContext(netSta: string | null): { fi: StationFiSource; places: StationPlace[]; pending: boolean } {
  const volcanoes = useQuery({ queryKey: ["events", "volcanoes", "context"], queryFn: () => apiFetch("/api/events/v1/volcanoes", volcanoesSchema), staleTime: 10 * 60_000, enabled: !!netSta });
  const inventory = useQuery({ queryKey: ["fdsnws", "inventory", "context"], queryFn: () => apiFetch("/api/fdsnws/v1/inventory", inventorySchema), staleTime: 10 * 60_000, enabled: !!netSta });
  const v = volcanoes.data?.volcanoes.find((x) => !!netSta && x.stations?.includes(netSta)) ?? null;
  const fi: StationFiSource = !v ? { kind: "none" } : v.spectral?.fi ? { kind: "bands", bands: v.spectral.fi, volcano: v.display_name } : { kind: "unset", volcano: v.display_name };
  const listed = new Set(v?.stations ?? (netSta ? [netSta] : []));
  const places: StationPlace[] = (inventory.data?.networks ?? []).flatMap((n) =>
    (n.stations ?? []).filter((s) => listed.has(`${n.code}.${s.code}`) && (s.latitude !== 0 || s.longitude !== 0)).map((s) => ({ code: s.code, latitude: s.latitude, longitude: s.longitude, kind: "station" as const })),
  );
  const s = v?.location?.summit;
  const lat = s?.latitude ?? s?.lat;
  const lon = s?.longitude ?? s?.lon;
  if (lat != null && lon != null) places.push({ code: "summit", latitude: lat, longitude: lon, kind: "summit" });
  return { fi, places, pending: volcanoes.isPending || inventory.isPending };
}

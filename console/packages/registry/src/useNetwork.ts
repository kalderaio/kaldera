import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "@openkaldera/sdk";
import { networkDocSchema, type NetworkDocument } from "./schema";

/** The topology this caller may see. Restricted geography arrives already redacted by the registry. */
export function useNetwork() {
  return useQuery<NetworkDocument>({
    queryKey: ["network"],
    queryFn: () => apiFetch("/api/registry/v1/network", networkDocSchema),
    staleTime: 60_000,
    refetchInterval: 30_000,
  });
}

/** Whether a placement carries a usable position. Redacted objects do not. */
export function hasGeo(p: { kind: string; lon?: number; lat?: number }): p is { kind: "geo"; lon: number; lat: number } {
  return p.kind === "geo" && typeof p.lon === "number" && typeof p.lat === "number";
}

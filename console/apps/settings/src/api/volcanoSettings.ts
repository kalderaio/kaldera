/**
 * Each volcano's settings document in the events service (scope: the volcano id): time zone, magnitude, location,
 * classification, alert rules and the automatic applications' tuning. Reviewers change them; every replica and
 * every application picks a change up within a minute. Fields this page does not edit are kept as they are.
 */
import { useQuery } from "@tanstack/react-query";
import { ApiError, getToken } from "@openkaldera/sdk";

export const SETTINGS_BASE = "/api/events/v1/settings";

export type Layer = { top_km: number; vp_km_s: number; vp_vs?: number };
export type Band = [number, number];
/** ML from Wood-Anderson amplitudes: ML = log10 A + a log10 R + b R + c. */
export type WoodAnderson = { amplitude?: "zero-to-peak" | "peak-to-peak"; a?: number; b?: number; c?: number; calibrated?: boolean; note?: string };

export type VolcanoDoc = {
  display_name?: string;
  timezone?: string;
  stations?: string[];
  magnitude?: { streams?: string[]; types?: string[]; ml_constant?: number; ml_distance?: { a?: number; b?: number }; wa?: WoodAnderson; [k: string]: unknown };
  location?: {
    summit?: { lat?: number; lon?: number; elevation_m?: number };
    vp_km_s?: number;
    vp_vs?: number;
    radius_km?: number;
    max_depth_km?: number;
    method?: string;
    model?: { name?: string; version?: number; calibrated?: boolean; layers?: Layer[]; [k: string]: unknown };
    [k: string]: unknown;
  };
  alerts?: { rules?: { id: string; display_name?: string; types: string[]; measure: string; window_s: number; threshold: number; severity: string }[] };
  classification?: { mode?: string; lag_s?: number; [k: string]: unknown };
  detector?: { enabled: boolean; channel?: string; min_stations?: number; band_hz?: Band; sta_s?: number; lta_s?: number; trigger_on?: number; trigger_off?: number; merge_s?: number; split_ratio?: number };
  mlpicker?: { enabled: boolean; channels?: string; min_stations?: number };
  rsam?: { enabled: boolean; input_channel?: string; lag_s?: number };
  spectral?: {
    enabled: boolean;
    input_channel?: string;
    lag_s?: number;
    ssam?: { low_hz: number; high_hz: number; bands: number };
    fi?: { lower: Band; upper: Band };
    dsar?: { numerator: Band; denominator: Band };
  };
  similarity?: Similarity;
  waveforms?: { mains_hz?: number };
  [k: string]: unknown;
};

export type Similarity = {
  enabled: boolean;
  stations?: string[];
  channel?: string;
  band_hz?: Band;
  phase?: "P" | "S";
  pre_s?: number;
  post_s?: number;
  max_lag_s?: number;
  cc_threshold?: number;
  min_stations?: number;
  lookback_days?: number;
  match?: { mad_multiplier?: number; min_stations?: number; lag_s?: number };
  alarm?: { window_h?: number; baseline_days?: number; factor?: number; min_events?: number };
};

export const NEW_VOLCANO: VolcanoDoc = {
  display_name: "",
  timezone: "UTC",
  stations: [],
  magnitude: { streams: [], types: [] },
  alerts: { rules: [] },
};

export type FdsnStation = { code: string; name: string; lat: number; lon: number; elevation: number };

function parseStations(xml: string): FdsnStation[] {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const out: FdsnStation[] = [];
  for (const net of Array.from(doc.getElementsByTagName("Network"))) {
    for (const sta of Array.from(net.getElementsByTagName("Station"))) {
      const num = (tag: string) => Number(sta.getElementsByTagName(tag)[0]?.textContent ?? NaN);
      const lat = num("Latitude");
      const lon = num("Longitude");
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      out.push({
        code: `${net.getAttribute("code") ?? ""}.${sta.getAttribute("code") ?? ""}`,
        name: sta.getElementsByTagName("Name")[0]?.textContent ?? "",
        lat,
        lon,
        elevation: num("Elevation"),
      });
    }
  }
  return out.sort((a, b) => a.code.localeCompare(b.code));
}

/** Every station the FDSN station service knows, with its position. */
export function useFdsnStations() {
  return useQuery({
    queryKey: ["fdsnws", "stations", "positions"],
    queryFn: async () => {
      const token = getToken();
      const res = await fetch("/api/fdsnws/fdsnws/station/1/query?level=station", { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (res.status === 204) return [];
      if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`);
      return parseStations(await res.text());
    },
    staleTime: 5 * 60_000,
  });
}

/** Log-spaced band edges, as the spectral application computes them. */
export function logBands(lo: number, hi: number, n: number): Band[] {
  const edges = Array.from({ length: n + 1 }, (_, k) => lo * (hi / lo) ** (k / n));
  return Array.from({ length: n }, (_, k) => [edges[k]!, edges[k + 1]!] as Band);
}

import { parseSid } from "@openkaldera/sdk";
import type { StationStreams } from "./spectral";

/** The station a link names: ?station=, else the station of ?sid= (an FDSN source id). null when neither is known. */
export function linkedStation(stations: StationStreams[], p: URLSearchParams): StationStreams | null {
  const code = p.get("station");
  const byCode = code ? stations.find((s) => s.station === code) : undefined;
  if (byCode) return byCode;
  const sid = parseSid(p.get("sid") ?? "");
  return (sid && stations.find((s) => s.network === sid.network && s.station === sid.station)) || null;
}

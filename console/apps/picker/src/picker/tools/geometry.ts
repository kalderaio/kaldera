/** Where the event and the stations are: the source from the preferred origin (else the summit), distances and azimuths. */
import { azimuthTo, distanceKm, netStaOf } from "@openkaldera/wavecharts";
import { summitOf, type CatalogEvent, type StationPosition, type Volcano } from "../../api";

export type Source = { latitude: number; longitude: number; depthKm: number; fromOrigin: boolean };

/** The preferred origin; else the summit at its surface (depth below sea level, negative above). */
export function sourceOf(event: CatalogEvent | null, volcano: Volcano | null, positions: StationPosition[]): Source | null {
  const o = event?.origin;
  if (o) return { latitude: o.latitude, longitude: o.longitude, depthKm: o.depth_km, fromOrigin: true };
  const s = summitOf(volcano, positions);
  return s ? { latitude: s.latitude, longitude: s.longitude, depthKm: -s.elevation_m / 1000, fromOrigin: false } : null;
}

export function positionOf(sid: string, positions: StationPosition[]): StationPosition | null {
  const key = netStaOf(sid);
  return positions.find((p) => `${p.network}.${p.code}` === key) ?? null;
}

export type Geometry = { epicentralKm: number; hypocentralKm: number; azimuth: number; backAzimuth: number; receiverKm: number };

/** Source to station: distances, the azimuth from the source and the back-azimuth from the station. */
export function geometry(source: Source, station: StationPosition): Geometry {
  const epi = distanceKm(source.latitude, source.longitude, station.latitude, station.longitude);
  const receiverKm = -station.elevation_m / 1000;
  return {
    epicentralKm: epi,
    hypocentralKm: Math.max(0.1, Math.hypot(epi, source.depthKm - receiverKm)),
    azimuth: azimuthTo(source.latitude, source.longitude, station.latitude, station.longitude),
    backAzimuth: azimuthTo(station.latitude, station.longitude, source.latitude, source.longitude),
    receiverKm,
  };
}

/**
 * Approximate detection and location capability from station geometry alone: for each cell of a grid, the stations
 * within detection distance and the largest azimuthal gap between them, seen from the cell. A cell is located well
 * with four or more stations and a gap up to 180°, fairly with three and up to 270°, and only detected with fewer.
 * It is a screening measure, not a noise-based detection threshold.
 */
import type { Coverage, EventEffect } from "../api/schemas";

export type LonLat = { lon: number; lat: number };
export type Grid = Coverage["grid"];

const R_EARTH = 6371;
const rad = (d: number) => (d * Math.PI) / 180;

export function distanceKm(a: LonLat, b: LonLat): number {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.sqrt(h));
}

export function azimuthDeg(from: LonLat, to: LonLat): number {
  const y = Math.sin(rad(to.lon - from.lon)) * Math.cos(rad(to.lat));
  const x = Math.cos(rad(from.lat)) * Math.sin(rad(to.lat)) - Math.sin(rad(from.lat)) * Math.cos(rad(to.lat)) * Math.cos(rad(to.lon - from.lon));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** The largest gap between azimuths, in degrees: 360 with fewer than two. */
export function azimuthalGap(azimuths: number[]): number {
  if (azimuths.length < 2) return 360;
  const s = [...azimuths].sort((a, b) => a - b);
  let gap = 360 - s[s.length - 1]! + s[0]!;
  for (let i = 1; i < s.length; i++) gap = Math.max(gap, s[i]! - s[i - 1]!);
  return gap;
}

/** 0 none, 1 detected only, 2 located (fair), 3 located (good). */
export function quality(n: number, gap: number): number {
  if (n >= 4 && gap <= 180) return 3;
  if (n >= 3 && gap <= 270) return 2;
  return n >= 1 ? 1 : 0;
}

export function cellQuality(cell: LonLat, stations: LonLat[], radiusKm: number): number {
  const near = stations.filter((s) => distanceKm(cell, s) <= radiusKm);
  return quality(near.length, azimuthalGap(near.map((s) => azimuthDeg(cell, s))));
}

/** A grid around the points, padded by padKm, with square-ish cells. */
export function gridAround(points: LonLat[], padKm = 6, cols = 28): Grid {
  const lons = points.map((p) => p.lon);
  const lats = points.map((p) => p.lat);
  const midLat = (Math.min(...lats) + Math.max(...lats)) / 2;
  const padLat = padKm / 111.2;
  const padLon = padKm / (111.2 * Math.cos(rad(midLat)));
  const lon0 = Math.min(...lons) - padLon;
  const lat0 = Math.min(...lats) - padLat;
  const width = Math.max(...lons) + padLon - lon0;
  const height = Math.max(...lats) + padLat - lat0;
  const dlon = width / cols;
  const dlat = dlon * Math.cos(rad(midLat));
  return { lon0, lat0, dlon, dlat, cols, rows: Math.max(1, Math.ceil(height / dlat)) };
}

export const cellCentre = (g: Grid, i: number): LonLat => ({ lon: g.lon0 + ((i % g.cols) + 0.5) * g.dlon, lat: g.lat0 + (Math.floor(i / g.cols) + 0.5) * g.dlat });

export function coverageCells(g: Grid, stations: LonLat[], radiusKm: number): number[] {
  return Array.from({ length: g.cols * g.rows }, (_, i) => cellQuality(cellCentre(g, i), stations, radiusKm));
}

export function cellAreaKm2(g: Grid): number {
  const midLat = g.lat0 + (g.rows * g.dlat) / 2;
  return g.dlat * 111.2 * g.dlon * 111.2 * Math.cos(rad(midLat));
}

export function areaByQuality(g: Grid, cells: number[]): { good: number; fair: number; poor: number } {
  const a = cellAreaKm2(g);
  const count = (q: number) => cells.filter((c) => c === q).length * a;
  return { good: round1(count(3)), fair: round1(count(2)), poor: round1(count(1)) };
}

const round1 = (v: number) => Math.round(v * 10) / 10;

/** Detection distance for an event of magnitude m at a volcano network, in km (8 km at M1, doubling per unit). */
export const detectionKm = (m: number | null) => Math.min(60, Math.max(4, 8 * 2 ** ((m ?? 1) - 1)));

export type EventInput = { id: string; name: string; time: string; magnitude: number | null; lon: number; lat: number; picked: string[] };

/**
 * What losing stations does to an event: with picks, the stations that picked it; without, the stations within
 * detection distance. Locatable with four stations or more.
 */
export function eventEffect(e: EventInput, stations: Map<string, LonLat>, lost: Set<string>): EventEffect {
  const basis = e.picked.length > 0 ? "picks" : "estimated";
  const before = basis === "picks" ? [...new Set(e.picked)] : [...stations.entries()].filter(([, p]) => distanceKm(e, p) <= detectionKm(e.magnitude)).map(([code]) => code);
  const after = before.filter((s) => !lost.has(s));
  return {
    id: e.id,
    name: e.name,
    time: e.time,
    magnitude: e.magnitude,
    lon: e.lon,
    lat: e.lat,
    stations_before: before.length,
    stations_after: after.length,
    lost_stations: before.filter((s) => lost.has(s)),
    locatable_before: before.length >= 4,
    locatable_after: after.length >= 4,
    basis,
  };
}

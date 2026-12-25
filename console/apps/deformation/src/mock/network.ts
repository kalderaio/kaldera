/**
 * The sample network the preview service processes: the demo's stations at their registry positions, a far
 * reference station, EDM benchmarks at the observation posts and reflectors on the summit flanks. Fictional values.
 */
import type { LonLat } from "../model/geo";

export const VOLCANO = { id: "volcano1", lon: 100.4457, lat: -7.5407, elevation_m: 2930 };

export type GnssSite = LonLat & { code: string; height: number; role: "monitoring" | "reference"; receiver: string; antenna: string; installed_days_ago: number };

export const GNSS: GnssSite[] = [
  { code: "ST01", lon: 100.4368, lat: -7.5462, height: 2410, role: "monitoring", receiver: "Demo geodetic receiver G5", antenna: "Demo choke ring CR-2", installed_days_ago: 1400 },
  { code: "ST02", lon: 100.4621, lat: -7.5216, height: 2280, role: "monitoring", receiver: "Demo geodetic receiver G5", antenna: "Demo choke ring CR-2", installed_days_ago: 1400 },
  { code: "ST03", lon: 100.471, lat: -7.559, height: 1900, role: "monitoring", receiver: "Demo geodetic receiver G5", antenna: "Demo choke ring CR-3", installed_days_ago: 1400 },
  { code: "ST04", lon: 100.429, lat: -7.5105, height: 1750, role: "monitoring", receiver: "Demo geodetic receiver G4", antenna: "Demo choke ring CR-2", installed_days_ago: 1400 },
  { code: "ST05", lon: 100.455, lat: -7.585, height: 1150, role: "monitoring", receiver: "Demo geodetic receiver G4", antenna: "Demo choke ring CR-2", installed_days_ago: 1400 },
  { code: "ST06", lon: 100.41, lat: -7.575, height: 1100, role: "monitoring", receiver: "Demo geodetic receiver G4", antenna: "Demo choke ring CR-2", installed_days_ago: 1400 },
  { code: "REF1", lon: 100.3, lat: -7.7, height: 160, role: "reference", receiver: "Demo geodetic receiver G5", antenna: "Demo choke ring CR-3", installed_days_ago: 1400 },
];

/** Stations with a tiltmeter whose daily product the service computes. */
export const TILT = [
  { code: "ST01", azimuth_x_deg: 30, temperature_coefficient: 0.32, live: { x: "tilt-x", y: "tilt-y" } },
  { code: "ST03", azimuth_x_deg: 0, temperature_coefficient: 0.18, live: null },
];

export type EdmPoint = LonLat & { site_id: string; name: string; height: number };
export const EDM_LINES: { id: string; title: string; benchmark: EdmPoint; reflector: EdmPoint; interval_days: number }[] = [
  {
    id: "cha-rf1",
    title: "Charlie – RF1",
    benchmark: { site_id: "site-pos-charlie", name: "Charlie", lon: 100.43, lat: -7.6, height: 900 },
    reflector: { site_id: "site-rf1", name: "RF1 (south flank)", lon: 100.4415, lat: -7.559, height: 2250 },
    interval_days: 14,
  },
  {
    id: "ech-rf2",
    title: "Echo – RF2",
    benchmark: { site_id: "site-pos-echo", name: "Echo", lon: 100.47, lat: -7.5, height: 1600 },
    reflector: { site_id: "site-rf2", name: "RF2 (north-east flank)", lon: 100.456, lat: -7.5265, height: 2300 },
    interval_days: 21,
  },
  {
    id: "alp-rf3",
    title: "Alpha – RF3",
    benchmark: { site_id: "site-pos-alpha", name: "Alpha", lon: 100.38, lat: -7.53, height: 1250 },
    reflector: { site_id: "site-rf3", name: "RF3 (west flank)", lon: 100.427, lat: -7.538, height: 2200 },
    interval_days: 14,
  },
  {
    id: "bra-rf4",
    title: "Bravo – RF4",
    benchmark: { site_id: "site-pos-bravo", name: "Bravo", lon: 100.42, lat: -7.48, height: 1300 },
    reflector: { site_id: "site-rf4", name: "RF4 (north flank)", lon: 100.44, lat: -7.523, height: 2250 },
    interval_days: 28,
  },
];

/** The modelled source of the sample data: a little east and south of the summit, 2.6 km below it. */
export const TRUE_SOURCE = { e: 250, n: -300, depth: 2600 };
/** Days of history the service holds. */
export const HISTORY_DAYS = 1100;

/**
 * Synthetic but physically consistent observations for the preview: a Mogi source that deflated slowly, rested,
 * and has been inflating for about 140 days; plate motion in the global frame with common-mode noise; seasonal
 * terms, white noise, outliers, data gaps, a regional earthquake and an antenna change. Values are deterministic per
 * calendar day, so a reload shows the same data.
 */
import { MS_PER_DAY, MS_PER_YEAR } from "./science/fit";
import { toLocal, type EN } from "../model/geo";
import { mogi, mogiTilt } from "./science/mogi";
import { REFERENCE_GLOBAL } from "../api/schemas";
import { EDM_LINES, GNSS, HISTORY_DAYS, TILT, TRUE_SOURCE, VOLCANO, type GnssSite } from "./network";

/** Days before today of the sample events, also used by the seeded annotations. */
export const EPISODE = { deflationStart: -1000, deflationEnd: -700, inflationStart: -140, earthquake: -310, antennaChange: -200, antennaStation: "ST03" };
const PLATE = { e: 22, n: -9, u: 0 };
const QUAKE_STEP = { e: -3.1, n: 1.4, u: -0.5 };
const ANTENNA_STEP = { e: 3.8, n: -2.1, u: 12.5 };

function hash(...parts: (string | number)[]): number {
  let h = 2166136261;
  for (const p of parts.join("|")) h = Math.imul(h ^ p.charCodeAt(0), 16777619);
  h ^= h >>> 13;
  h = Math.imul(h, 0x5bd1e995);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}
function gauss(...parts: (string | number)[]): number {
  const u = Math.max(1e-12, hash(...parts, "a"));
  const v = hash(...parts, "b");
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

export const dayStart = (now: number) => Math.floor(now / MS_PER_DAY) * MS_PER_DAY;
/** Noon UTC of the day `k` days from today (negative in the past). */
export const epochOf = (now: number, k: number) => dayStart(now) + k * MS_PER_DAY + MS_PER_DAY / 2;

/** Cumulative volume change of the source, m³, `d` days from today. */
export function volumeAt(d: number): number {
  const { deflationStart: a, deflationEnd: b, inflationStart: c } = EPISODE;
  let v = 0;
  if (d > a) v -= (0.5e6 * (Math.min(d, b) - a)) / 365.25;
  if (d > c) {
    const x = d - c;
    v += (2.2e6 * x * (1 + (0.25 * x) / 140)) / 365.25;
  }
  return v;
}

export const summitLocal = (p: { lon: number; lat: number }): EN => toLocal(p, VOLCANO);

function sourceAt(d: number) {
  return { ...TRUE_SOURCE, dv: volumeAt(d) };
}

export type RawSeries = { t: number[]; e: number[]; n: number[]; u: number[]; se: number[]; sn: number[]; su: number[] };

function missing(code: string, d: number, D: number): boolean {
  if (code === "ST06" && d >= -4) return true;
  if (code === "ST04" && d >= -75 && d <= -63) return true;
  if (code === "ST05" && d >= -400 && d <= -381) return true;
  return hash(code, D, "gap") < 0.02;
}

/** Daily positions in the global frame (mm, relative to the station's reference coordinates). */
function globalSeries(site: GnssSite, now: number): RawSeries {
  const out: RawSeries = { t: [], e: [], n: [], u: [], se: [], sn: [], su: [] };
  const at = summitLocal(site);
  const phase = hash(site.code, "phase") * 2 * Math.PI;
  for (let d = -HISTORY_DAYS; d <= -1; d++) {
    const t = epochOf(now, d);
    const D = Math.floor(t / MS_PER_DAY);
    if (missing(site.code, d, D)) continue;
    const yr = (t - epochOf(now, -HISTORY_DAYS)) / MS_PER_YEAR;
    const w = (2 * Math.PI * t) / MS_PER_YEAR;
    const m = site.role === "monitoring" ? mogi(sourceAt(d), at) : { e: 0, n: 0, u: 0 };
    const quality = 1 + 0.5 * hash(site.code, D, "q");
    const se = 1.3 * quality;
    const sn = 1.2 * quality;
    const su = 4.0 * quality;
    const step = (s: { e: number; n: number; u: number }, k: "e" | "n" | "u") => s[k];
    const comp = (k: "e" | "n" | "u", sigma: number, seasonal: number) => {
      let v = PLATE[k] * yr + m[k] * 1000;
      v += seasonal * Math.sin(w + phase + (k === "u" ? 1 : 0));
      v += gauss("cm", D, k) * (k === "u" ? 2.5 : 1.0);
      v += gauss(site.code, D, k) * sigma * 0.9;
      if (d >= EPISODE.earthquake) v += step(QUAKE_STEP, k);
      if (site.code === EPISODE.antennaStation && d >= EPISODE.antennaChange) v += step(ANTENNA_STEP, k);
      if (hash(site.code, D, "out") < 0.007) v += (k === "u" ? 25 : 9) * (hash(site.code, D, "sign", k) < 0.5 ? -1 : 1);
      return v;
    };
    out.t.push(t);
    out.e.push(comp("e", se, 1.6));
    out.n.push(comp("n", sn, 1.2));
    out.u.push(comp("u", su, 4.5));
    out.se.push(se);
    out.sn.push(sn);
    out.su.push(su);
  }
  return out;
}

let cache: { day: number; series: Map<string, RawSeries> } | null = null;

/** Every station's global-frame series for today, computed once per day. */
export function allGlobal(now: number): Map<string, RawSeries> {
  const day = dayStart(now);
  if (cache?.day !== day) cache = { day, series: new Map(GNSS.map((s) => [s.code, globalSeries(s, now)])) };
  return cache.series;
}

/** A station's series relative to a reference station (common epochs only), or in the global frame. */
export function relativeSeries(code: string, reference: string, now: number): RawSeries | null {
  const all = allGlobal(now);
  const s = all.get(code);
  if (!s) return null;
  if (reference === REFERENCE_GLOBAL) return s;
  const r = all.get(reference);
  if (!r) return null;
  if (code === reference) return { t: [...s.t], e: s.t.map(() => 0), n: s.t.map(() => 0), u: s.t.map(() => 0), se: s.se.map(() => 0.01), sn: s.sn.map(() => 0.01), su: s.su.map(() => 0.01) };
  const at = new Map(r.t.map((t, i) => [t, i]));
  const out: RawSeries = { t: [], e: [], n: [], u: [], se: [], sn: [], su: [] };
  s.t.forEach((t, i) => {
    const j = at.get(t);
    if (j === undefined) return;
    out.t.push(t);
    out.e.push(s.e[i]! - r.e[j]!);
    out.n.push(s.n[i]! - r.n[j]!);
    out.u.push(s.u[i]! - r.u[j]!);
    out.se.push(Math.hypot(s.se[i]!, r.se[j]!));
    out.sn.push(Math.hypot(s.sn[i]!, r.sn[j]!));
    out.su.push(Math.hypot(s.su[i]!, r.su[j]!));
  });
  return out;
}

export type TiltRaw = { t: number[]; x: number[]; y: number[]; temperature: number[] };

/** Daily mean tilt in the instrument's axes, µrad, temperature effect and drift removed by the service. */
export function tiltSeries(code: string, now: number): TiltRaw | null {
  const cfg = TILT.find((c) => c.code === code);
  const site = GNSS.find((g) => g.code === code);
  if (!cfg || !site) return null;
  const at = summitLocal(site);
  const radialAz = (Math.atan2(at.e - TRUE_SOURCE.e, at.n - TRUE_SOURCE.n) * 180) / Math.PI;
  const rel = ((radialAz - cfg.azimuth_x_deg) * Math.PI) / 180;
  const out: TiltRaw = { t: [], x: [], y: [], temperature: [] };
  const base = mogiTilt(sourceAt(-HISTORY_DAYS), at) * 1e6;
  for (let d = -HISTORY_DAYS; d <= 0; d++) {
    const t = epochOf(now, d);
    const D = Math.floor(t / MS_PER_DAY);
    if (hash(code, D, "tgap") < 0.015 || (code === "ST03" && d >= -230 && d <= -214)) continue;
    const tilt = mogiTilt(sourceAt(d), at) * 1e6 - base;
    const w = (2 * Math.PI * t) / MS_PER_YEAR;
    const temp = 14 + 2.4 * Math.sin(w + 0.6) + gauss(code, D, "temp") * 0.8;
    out.t.push(t);
    out.x.push(tilt * Math.cos(rel) + 0.35 * Math.sin(w) + gauss(code, D, "x") * 0.12);
    out.y.push(tilt * Math.sin(rel) + 0.25 * Math.cos(w) + gauss(code, D, "y") * 0.12);
    out.temperature.push(temp);
  }
  return out;
}

export type EdmRaw = { id: string; t: number; distance: number; sigma: number; temperature: number; pressure: number; campaign: string };

/** Slope distances measured on the line's campaign days. */
export function edmSeries(lineId: string, now: number): EdmRaw[] {
  const line = EDM_LINES.find((l) => l.id === lineId);
  if (!line) return [];
  const b = summitLocal(line.benchmark);
  const r = summitLocal(line.reflector);
  const out: EdmRaw[] = [];
  for (let d = -HISTORY_DAYS + 5; d <= -1; d += line.interval_days) {
    const jitter = Math.round((hash(line.id, d, "j") - 0.5) * 6);
    const k = Math.min(-1, d + jitter);
    const t = epochOf(now, k) - 4 * 3_600_000 + Math.round(hash(line.id, d, "h") * 3) * 3_600_000;
    const D = Math.floor(t / MS_PER_DAY);
    if (hash(line.id, D, "rain") < 0.1) continue;
    const src = sourceAt(k);
    const mb = mogi(src, b);
    const mr = mogi(src, r);
    const de = r.e + mr.e - (b.e + mb.e);
    const dn = r.n + mr.n - (b.n + mb.n);
    const du = line.reflector.height + mr.u - (line.benchmark.height + mb.u);
    const dist = Math.sqrt(de * de + dn * dn + du * du);
    const sigma = 1.5 + dist * 0.5e-3;
    const day = new Date(t).toISOString().slice(0, 7);
    out.push({ id: `${line.id}-${D}`, t, distance: dist + (gauss(line.id, D, "n") * sigma) / 1000, sigma, temperature: 18 + gauss(line.id, D, "tc") * 3, pressure: 870 + gauss(line.id, D, "p") * 4, campaign: day });
  }
  return out;
}

/**
 * The analyst's magnitudes: ML from Wood-Anderson amplitudes and Md from coda durations, per station with the
 * volcano's formulas and constants, the event values over the stations kept (ML the mean, Md the median, as the
 * magnitude application does), residuals, and what a save sends.
 */
import { CODA_DEFAULTS, type AmplitudeMode, type CodaSettings } from "@openkaldera/wavecharts";
import type { CatalogEvent, Volcano } from "../../api";

export type WaSettings = { amplitude: AmplitudeMode; a: number; b: number; c: number; calibrated: boolean };

/** Hutton and Boore (1987), the events service's default. */
export const WA_DEFAULTS: WaSettings = { amplitude: "zero-to-peak", a: 1.11, b: 0.00189, c: 0.591, calibrated: false };

export function waSettings(v: Volcano | null): WaSettings {
  const w = v?.magnitude?.wa;
  if (!w) return WA_DEFAULTS;
  const set = w.a != null || w.b != null || w.c != null;
  return {
    amplitude: w.amplitude === "peak-to-peak" ? "peak-to-peak" : "zero-to-peak",
    a: set ? (w.a ?? 0) : WA_DEFAULTS.a,
    b: set ? (w.b ?? 0) : WA_DEFAULTS.b,
    c: set ? (w.c ?? 0) : WA_DEFAULTS.c,
    calibrated: !!w.calibrated,
  };
}

export type MdSettings = CodaSettings & { a: number; b: number; c: number; calibrated: boolean };

/** Lee, Bennett and Meagher (1972) and the coda rules the magnitude application uses, over the volcano's md. */
export function mdSettings(v: Volcano | null): MdSettings {
  const m = (v?.magnitude?.md ?? {}) as Record<string, unknown>;
  const num = (k: string, d: number) => (typeof m[k] === "number" ? (m[k] as number) : d);
  const band = Array.isArray(m.band) && m.band.length === 2 ? ([Number(m.band[0]), Number(m.band[1])] as [number, number]) : CODA_DEFAULTS.band;
  return {
    a: num("a", -0.87),
    b: num("b", 2),
    c: num("c", 0.0035),
    k: num("k", CODA_DEFAULTS.k),
    smooth_s: num("smooth_s", CODA_DEFAULTS.smooth_s),
    quiet_s: num("quiet_s", CODA_DEFAULTS.quiet_s),
    noise_s: num("noise_s", CODA_DEFAULTS.noise_s),
    max_s: num("max_s", CODA_DEFAULTS.max_s),
    band,
    calibrated: m.calibrated === true,
  };
}

export const mlWa = (ampMm: number, rKm: number, s: WaSettings) => Math.log10(ampMm) + s.a * Math.log10(rKm) + s.b * rKm + s.c;
export const mdCoda = (tauS: number, deltaKm: number, s: MdSettings) => s.a + s.b * Math.log10(tauS) + s.c * deltaKm;

export const METHOD = {
  ampZp: "wa-zp-manual-v1",
  ampPp: "wa-pp-manual-v1",
  coda: "coda-manual-v1",
  ml: "ML-wa-manual-v1",
  md: "Md-coda-manual-v1",
} as const;

export type Peak = { value: number; at: number; at2: number | null; periodS: number | null };

export type StationRow = {
  sid: string;
  label: string;
  /** km; null without a station position. */
  hypocentralKm: number | null;
  epicentralKm: number | null;
  /** Wood-Anderson amplitude, mm. */
  peak: Peak | null;
  /** The onset the coda is timed from, and its end. */
  onset: number;
  codaEnd: number | null;
  useMl: boolean;
  useMd: boolean;
};

export function stationMl(r: StationRow, s: WaSettings): number | null {
  return r.peak && r.peak.value > 0 && r.hypocentralKm ? mlWa(r.peak.value, r.hypocentralKm, s) : null;
}

export function stationMd(r: StationRow, s: MdSettings): number | null {
  const tau = r.codaEnd !== null ? (r.codaEnd - r.onset) / 1000 : 0;
  return tau >= s.smooth_s ? mdCoda(tau, r.epicentralKm ?? 0, s) : null;
}

export type NetworkValue = { value: number; count: number; uncertainty: number | null };

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** 1.4826 times the median absolute deviation; null for fewer than two values. */
export function spread(xs: number[]): number | null {
  if (xs.length < 2) return null;
  const m = median(xs);
  return 1.4826 * median(xs.map((x) => Math.abs(x - m)));
}

export function networkMl(values: number[]): NetworkValue | null {
  return values.length ? { value: values.reduce((a, b) => a + b, 0) / values.length, count: values.length, uncertainty: spread(values) } : null;
}

export function networkMd(values: number[]): NetworkValue | null {
  return values.length ? { value: median(values), count: values.length, uncertainty: spread(values) } : null;
}

export type Summary = {
  ml: NetworkValue | null;
  md: NetworkValue | null;
  rows: (StationRow & { ml: number | null; md: number | null; mlResidual: number | null; mdResidual: number | null })[];
};

export function summarise(rows: StationRow[], wa: WaSettings, md: MdSettings): Summary {
  const withM = rows.map((r) => ({ ...r, ml: stationMl(r, wa), md: stationMd(r, md) }));
  const ml = networkMl(withM.filter((r) => r.useMl && r.ml !== null).map((r) => r.ml!));
  const mdv = networkMd(withM.filter((r) => r.useMd && r.md !== null).map((r) => r.md!));
  return {
    ml,
    md: mdv,
    rows: withM.map((r) => ({ ...r, mlResidual: ml && r.ml !== null ? r.ml - ml.value : null, mdResidual: mdv && r.md !== null ? r.md - mdv.value : null })),
  };
}

const iso = (t: number) => new Date(t).toISOString();
const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;

export type ReviewBody = {
  based_on_version: number;
  /** The origin measured on (the preferred one at the time); "" for none. */
  origin_id: string;
  amplitudes: {
    sid: string;
    type: "AML" | "END";
    value: number;
    unit: string;
    begin: string;
    end: string;
    period_s?: number;
    method: string;
    magnitude_type: string;
    station_magnitude?: number;
    excluded: boolean;
  }[];
  magnitudes: { type: string; value: number; method: string; station_count: number; uncertainty: number | null }[];
  preferred: string;
};

/** The body of PUT /v1/events/{id}/magnitude for the rows as they stand. */
export function reviewBody(version: number, s: Summary, wa: WaSettings, preferred: "ML" | "Md" | "", originId = ""): ReviewBody {
  const amplitudes: ReviewBody["amplitudes"] = [];
  for (const r of s.rows) {
    if (r.peak) {
      amplitudes.push({
        sid: r.sid,
        type: "AML",
        value: round(r.peak.value, 6),
        unit: "mm",
        begin: iso(Math.min(r.peak.at, r.peak.at2 ?? r.peak.at)),
        end: iso(Math.max(r.peak.at, r.peak.at2 ?? r.peak.at)),
        ...(r.peak.periodS ? { period_s: round(r.peak.periodS, 4) } : {}),
        method: wa.amplitude === "peak-to-peak" ? METHOD.ampPp : METHOD.ampZp,
        magnitude_type: "ML",
        ...(r.ml !== null ? { station_magnitude: round(r.ml, 3) } : {}),
        excluded: !r.useMl,
      });
    }
    if (r.codaEnd !== null && r.codaEnd > r.onset) {
      amplitudes.push({
        sid: r.sid,
        type: "END",
        value: round((r.codaEnd - r.onset) / 1000, 3),
        unit: "s",
        begin: iso(r.onset),
        end: iso(r.codaEnd),
        method: METHOD.coda,
        magnitude_type: "Md",
        ...(r.md !== null ? { station_magnitude: round(r.md, 3) } : {}),
        excluded: !r.useMd,
      });
    }
  }
  const magnitudes: ReviewBody["magnitudes"] = [];
  const clamp = (v: number) => Math.max(-3, Math.min(10, round(v, 3)));
  if (s.ml) magnitudes.push({ type: "ML", value: clamp(s.ml.value), method: METHOD.ml, station_count: s.ml.count, uncertainty: s.ml.uncertainty === null ? null : round(s.ml.uncertainty, 3) });
  if (s.md) magnitudes.push({ type: "Md", value: clamp(s.md.value), method: METHOD.md, station_count: s.md.count, uncertainty: s.md.uncertainty === null ? null : round(s.md.uncertainty, 3) });
  return { based_on_version: version, origin_id: originId, amplitudes, magnitudes, preferred: magnitudes.some((m) => m.type === preferred) ? preferred : "" };
}

export type Saved = { peak: Map<string, Peak>; coda: Map<string, number>; excludedMl: Set<string>; excludedMd: Set<string> };

/** The analyst's values the event already holds, to start from. */
export function savedReview(e: CatalogEvent | null): Saved {
  const out: Saved = { peak: new Map(), coda: new Map(), excludedMl: new Set(), excludedMd: new Set() };
  const manual = (e?.amplitudes ?? []).filter((a) => a.evaluation_mode === "manual");
  // The preferred origin's values when it has some; else the latest analyst's, to start from.
  const pref = e?.origin?.id ?? "";
  const onPref = manual.filter((a) => a.origin_id === pref);
  for (const a of onPref.length ? onPref : manual) {
    if (a.type === "AML") {
      const b = Date.parse(a.begin);
      const en = Date.parse(a.end);
      const pp = a.method === METHOD.ampPp;
      out.peak.set(a.sid, { value: a.value, at: b, at2: pp ? en : null, periodS: a.period_s ?? null });
      if (a.excluded) out.excludedMl.add(a.sid);
    } else if (a.type === "END") {
      out.coda.set(a.sid, Date.parse(a.end));
      if (a.excluded) out.excludedMd.add(a.sid);
    }
  }
  return out;
}

/** The event's magnitude from the magnitude application (automatic), of a type, for comparison. */
export function automaticMagnitude(e: CatalogEvent | null, type: string): number | null {
  return e?.magnitudes.find((m) => m.type === type && m.evaluation_mode !== "manual")?.value ?? null;
}

/** GR-1956 energy of a magnitude, J (as the service gives it). */
export const energyJ = (m: number) => 10 ** (11.8 + 1.5 * m) * 1e-7;

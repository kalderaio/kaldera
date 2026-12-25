/** Values with SI prefixes for the workbench's axes and readouts ("1.2 µm/s"), and log-axis ticks. */
import { formatNumber } from "@openkaldera/i18n";

const PREFIXES: [number, string][] = [
  [1, ""],
  [1e-3, "m"],
  [1e-6, "µ"],
  [1e-9, "n"],
  [1e-12, "p"],
];

/** The prefix that suits a magnitude, for metre-based units. */
export function prefixFor(magnitude: number): [number, string] {
  const m = Math.abs(magnitude);
  if (!(m > 0)) return [1, ""];
  for (const p of PREFIXES) if (m >= p[0] * 0.9995) return p;
  return PREFIXES[PREFIXES.length - 1]!;
}

/** A unit scaled by a prefix: "m/s" with "µ" is "µm/s"; mm and counts are never prefixed. */
export function scaledUnit(unit: string, prefix: string): string {
  if (!prefix || unit === "mm" || unit === "counts") return unit;
  return `${prefix}${unit}`;
}

export function isMetric(unit: string): boolean {
  return unit.startsWith("m") && unit !== "mm";
}

/** "3.42 µm/s"; counts are written in compact notation ("12.3K"). */
export function formatValue(v: number, unit: string, countsLabel: string, digits = 3): string {
  if (!Number.isFinite(v)) return "–";
  if (unit === "counts") return `${formatNumber(v, { notation: "compact", maximumSignificantDigits: digits })} ${countsLabel}`;
  if (unit === "mm") return `${formatNumber(v, { maximumSignificantDigits: digits })} mm`;
  const [f, p] = prefixFor(v);
  return `${formatNumber(v / f, { maximumSignificantDigits: digits })} ${scaledUnit(unit, p)}`;
}

export function formatHz(f: number): string {
  if (!Number.isFinite(f)) return "–";
  return formatNumber(f, f >= 10 ? { maximumFractionDigits: 1 } : { maximumSignificantDigits: 3 });
}

const SUP: Record<string, string> = { "-": "⁻", "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹" };

/** 10 to a power, written with superscripts: 10⁻⁶. */
export function decade(k: number): string {
  if (k === 0) return "1";
  if (k === 1) return "10";
  return `10${String(k)
    .split("")
    .map((c) => SUP[c] ?? c)
    .join("")}`;
}

/** Decade ticks between lo and hi (both > 0), thinned to at most `max`. */
export function logTicks(lo: number, hi: number, max = 8): number[] {
  const a = Math.floor(Math.log10(lo));
  const b = Math.ceil(Math.log10(hi));
  const step = Math.max(1, Math.ceil((b - a + 1) / max));
  const out: number[] = [];
  for (let k = a; k <= b; k += step) {
    const v = 10 ** k;
    if (v >= lo * 0.999 && v <= hi * 1.001) out.push(k);
  }
  return out;
}

/** Frequency tick labels: 0.01, 0.1, 1, 10, 100. */
export function hzTick(k: number): string {
  return k >= 0 ? String(10 ** k) : (10 ** k).toFixed(-k);
}

/** "Nice" linear ticks for an axis from lo to hi. */
export function linearTicks(lo: number, hi: number, count = 4): number[] {
  const span = hi - lo;
  if (!(span > 0)) return [lo];
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  return out;
}

/** StationXML units as written on axes: "M/S" is "m/s", "M/S**2" is "m/s²", "COUNTS" is "counts". */
export function siUnit(u: string): string {
  const k = u.trim().toUpperCase().replace(/\s+/g, "");
  const known: Record<string, string> = { M: "m", "M/S": "m/s", "M/S**2": "m/s²", "M/S2": "m/s²", "M/SEC": "m/s", "M/S/S": "m/s²", COUNTS: "counts", COUNT: "counts", V: "V", PA: "Pa" };
  return known[k] ?? u;
}

/** Large or small numbers as "8×10⁸"; others as they are. */
export function scientific(v: number, digits = 4): string {
  if (!Number.isFinite(v) || v === 0) return formatNumber(v);
  const k = Math.floor(Math.log10(Math.abs(v)));
  if (k >= -2 && k < 5) return formatNumber(v, { maximumSignificantDigits: digits });
  const m = v / 10 ** k;
  return `${Math.abs(m - 1) < 1e-9 ? "" : `${formatNumber(m, { maximumSignificantDigits: digits })}×`}${decade(k)}`;
}

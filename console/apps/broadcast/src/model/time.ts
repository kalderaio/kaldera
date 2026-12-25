import type { Priority, Settings } from "../api/schemas";

/** Indonesia keeps no daylight saving, so each zone is a fixed offset. */
export const TZ_OFFSET_MIN: Record<string, number> = { "Asia/Jakarta": 420, "Asia/Makassar": 480, "Asia/Jayapura": 540, UTC: 0 };
const offset = (tz: string) => TZ_OFFSET_MIN[tz] ?? 420;

const minutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

/** A wall-clock date and time in a zone ("2026-12-01", "07:30") as epoch milliseconds. */
export function zonedToEpoch(date: string, time: string, tz: string): number {
  const [y, mo, d] = date.split("-").map(Number);
  return Date.UTC(y!, (mo ?? 1) - 1, d ?? 1) + minutes(time) * 60_000 - offset(tz) * 60_000;
}

/** Epoch milliseconds as the wall-clock date and time in a zone. */
export function epochToZoned(ms: number, tz: string): { date: string; time: string } {
  const d = new Date(ms + offset(tz) * 60_000);
  const p = (n: number) => String(n).padStart(2, "0");
  return { date: `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`, time: `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}` };
}

/** Warnings and emergencies go out at any hour; routine messages and advisories wait for the quiet hours to end. */
export const overridesQuietHours = (p: Priority) => p === "warning" || p === "emergency";

/** When a message due at `at` may leave: `at` itself, or the end of the quiet hours it falls in. */
export function releaseTime(at: number, q: Settings["quiet_hours"], priority: Priority): number {
  if (!q.enabled || overridesQuietHours(priority)) return at;
  const tz = offset(q.timezone);
  const local = (((at / 60_000 + tz) % 1440) + 1440) % 1440;
  const s = minutes(q.start);
  const e = minutes(q.end);
  const inside = s <= e ? local >= s && local < e : local >= s || local < e;
  if (!inside) return at;
  const wait = (e - local + 1440) % 1440;
  return Math.floor(at / 60_000) * 60_000 + wait * 60_000;
}

/** Start of the local day (in the zone) holding `at`, for daily quotas. */
export function dayStart(at: number, tz = "Asia/Jakarta"): number {
  const o = offset(tz) * 60_000;
  return Math.floor((at + o) / 86_400_000) * 86_400_000 - o;
}

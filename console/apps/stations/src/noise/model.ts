import type { NoiseChannel } from "@openkaldera/sdk";
import type { Tone } from "./MiniPsd";

export type NoiseState = "dead" | "noisy" | "ok" | "pending" | "none";

/** A channel's state: no response, a flag, waiting for its first hour, or fine. */
export function noiseState(c: Pick<NoiseChannel, "response" | "flags" | "segments" | "live">): NoiseState {
  if (c.response === "none") return "none";
  if (c.flags.some((f) => f.kind === "psd-dead")) return "dead";
  if (c.flags.some((f) => f.kind === "psd-noisy")) return "noisy";
  return c.segments > 0 ? "ok" : "pending";
}

export const STATE_TONE: Record<NoiseState, Tone> = { dead: "bad", noisy: "warn", ok: "ok", pending: "muted", none: "muted" };

export type SortOrder = "far" | "near";

/**
 * Channels with a PSD by their distance from the NLNM (furthest first, or nearest first), those still waiting after
 * them, and those without a response apart.
 */
export function sortByDistance(channels: NoiseChannel[], order: SortOrder): { ranked: NoiseChannel[]; noResponse: NoiseChannel[] } {
  const noResponse = channels.filter((c) => c.response === "none");
  const sign = order === "far" ? -1 : 1;
  const ranked = channels
    .filter((c) => c.response !== "none")
    .sort((a, b) => {
      const da = a.nlnm_distance_db;
      const db = b.nlnm_distance_db;
      if (da === null && db === null) return a.sid.localeCompare(b.sid);
      if (da === null) return 1;
      if (db === null) return -1;
      return sign * (da - db) || a.sid.localeCompare(b.sid);
    });
  return { ranked, noResponse };
}

/** A zone's offset from UTC now, in minutes: an IANA zone (the observatory's), or the browser's when empty or unknown. */
export function zoneOffset(tz: string, now = new Date()): number {
  if (tz) {
    try {
      const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" }).formatToParts(now);
      const v = (k: string) => Number(parts.find((p) => p.type === k)?.value ?? 0);
      return Math.round((Date.UTC(v("year"), v("month") - 1, v("day"), v("hour"), v("minute")) - Math.floor(now.getTime() / 60_000) * 60_000) / 60_000);
    } catch {
      // An unknown zone name: the browser's.
    }
  }
  return -now.getTimezoneOffset();
}

/** The local day's shift in half hours from UTC and its name ("Asia/Jakarta, UTC+7"). */
export function localZone(tz: string, now = new Date()): { shift: number; name: string } {
  const minutes = zoneOffset(tz, now);
  const h = Math.trunc(minutes / 60);
  const m = Math.abs(minutes % 60);
  const utc = `UTC${minutes >= 0 ? "+" : "−"}${Math.abs(h)}${m ? `:${String(m).padStart(2, "0")}` : ""}`;
  return { shift: Math.round(minutes / 30), name: tz ? `${tz}, ${utc}` : utc };
}

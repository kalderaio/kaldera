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

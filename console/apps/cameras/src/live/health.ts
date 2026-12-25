import type { FeedHealth } from "@openkaldera/sdk";

export type HealthSummary = {
  feeds: number;
  warm: number;
  /** What the warm feeds cost the links together, from their last measured bitrates. */
  warmKbps: number;
  firstFrameP50: number | null;
  warmP50: number | null;
  coldP50: number | null;
  slowKeyframes: number;
  offline: number;
};

function median(v: number[]): number | null {
  if (v.length === 0) return null;
  const s = [...v].sort((a, b) => a - b);
  return s[Math.ceil(s.length / 2) - 1]!;
}

const present = (v: (number | null)[]) => v.filter((x): x is number => x !== null);

/** Feeds that are offline for longer than the limit; a feed's own medians weigh equally, whatever its sessions. */
export function summarize(feeds: FeedHealth[], now: number, offlineMinutes: number): HealthSummary {
  const held = feeds.filter((f) => f.warm_held);
  return {
    feeds: feeds.length,
    warm: held.length,
    warmKbps: Math.round(held.reduce((n, f) => n + (f.kbps ?? 0) + (f.sub_kbps ?? 0), 0)),
    firstFrameP50: median(present(feeds.map((f) => f.first_frame_p50_ms))),
    warmP50: median(present(feeds.map((f) => f.warm_first_frame_p50_ms))),
    coldP50: median(present(feeds.map((f) => f.cold_first_frame_p50_ms))),
    slowKeyframes: feeds.filter((f) => f.keyframe_slow).length,
    offline: feeds.filter((f) => offlineMinutesOf(f, now) >= offlineMinutes).length,
  };
}

export function offlineMinutesOf(f: FeedHealth, now: number): number {
  return f.offline_since ? Math.floor((now - Date.parse(f.offline_since)) / 60_000) : 0;
}

/** The first-picture scale: the slowest 95th percentile, at least 2 s, rounded up to a whole second. */
export function firstFrameScale(feeds: FeedHealth[]): number {
  const max = Math.max(2000, ...present(feeds.map((f) => f.first_frame_p95_ms)));
  return Math.ceil(max / 1000) * 1000;
}

export type FeedMode = "warm" | "overLimit" | "onDemand";

export const modeOf = (f: Pick<FeedHealth, "warm" | "warm_held">): FeedMode => (f.warm_held ? "warm" : f.warm ? "overLimit" : "onDemand");

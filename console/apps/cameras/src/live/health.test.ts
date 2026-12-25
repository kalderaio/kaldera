import { describe, expect, it } from "vitest";
import { feedHealthSchema, liveFeedSchema, NO_STATS, type FeedHealth } from "@openkaldera/sdk";
import { firstFrameScale, modeOf, offlineMinutesOf, summarize } from "./health";
import { poorNetwork, streamOf } from "./useLivePicture";

const NOW = Date.parse("2026-12-06T10:00:00Z");
const health = (over: Partial<FeedHealth>): FeedHealth =>
  feedHealthSchema.parse({ id: "x", warm: false, warm_held: false, sessions: 1, failed: 0, stalls_per_min: 0, freeze_pct: 0, width: 0, height: 0, keyframe_slow: false, hls_sessions: 0, ...over });

describe("feed health summary", () => {
  const feeds = [
    health({ id: "a", warm: true, warm_held: true, kbps: 1200, sub_kbps: 300, first_frame_p50_ms: 200, first_frame_p95_ms: 600, warm_first_frame_p50_ms: 200 }),
    health({ id: "b", warm: true, warm_held: false, kbps: 900, first_frame_p50_ms: 2400, first_frame_p95_ms: 6100, cold_first_frame_p50_ms: 2400, keyframe_slow: true }),
    health({ id: "c", first_frame_p50_ms: 1800, cold_first_frame_p50_ms: 1800, offline_since: new Date(NOW - 12 * 60_000).toISOString() }),
  ];
  it("adds up what always-on feeds cost and how fast pictures come", () => {
    expect(summarize(feeds, NOW, 10)).toEqual({ feeds: 3, warm: 1, warmKbps: 1500, firstFrameP50: 1800, warmP50: 200, coldP50: 1800, slowKeyframes: 1, offline: 1 });
    expect(summarize(feeds, NOW, 15).offline).toBe(0);
  });
  it("scales first-picture bars to the slowest feed, at least 2 s", () => {
    expect(firstFrameScale(feeds)).toBe(7000);
    expect(firstFrameScale([health({ first_frame_p95_ms: 300 })])).toBe(2000);
  });
  it("names a feed's mode, and how long it has been offline", () => {
    expect(feeds.map(modeOf)).toEqual(["warm", "overLimit", "onDemand"]);
    expect(offlineMinutesOf(feeds[2]!, NOW)).toBe(12);
    expect(offlineMinutesOf(feeds[0]!, NOW)).toBe(0);
  });
});

describe("live player choices", () => {
  const feed = liveFeedSchema.parse({ id: "a", site_id: "s", label: "A", path: "live/a", sub_path: "live/a/sub", state: null });
  it("plays the sub stream in grids where the camera has one", () => {
    expect(streamOf(feed, "sub")).toEqual({ path: "live/a/sub", stream: "sub" });
    expect(streamOf(feed, "main")).toEqual({ path: "live/a", stream: "main" });
    expect(streamOf({ ...feed, sub_path: "" }, "sub")).toEqual({ path: "live/a", stream: "main" });
  });
  it("falls back to HLS on a long round trip or seconds of frozen video", () => {
    const base = { ...NO_STATS, rttMs: 80, freezeMs: 1000 };
    expect(poorNetwork(base, { ...base, rttMs: 200, freezeMs: 3000 })).toBe(false);
    expect(poorNetwork(base, { ...base, rttMs: 1600 })).toBe(true);
    expect(poorNetwork(base, { ...base, freezeMs: 5200 })).toBe(true);
    expect(poorNetwork(null, base)).toBe(false);
  });
});

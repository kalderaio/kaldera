import { describe, expect, it } from "vitest";
import { applyJitterTarget, feedIdFrom, liveFeedSchema, NO_STATS, readWhepStats, sessionUrl } from "./cameraLive";

describe("camera live", () => {
  it("makes a feed id from a name", () => {
    expect(feedIdFrom("Alpha crater view")).toBe("alpha-crater-view");
    expect(feedIdFrom("  Pos Bravo — kawah (utara) ")).toBe("pos-bravo-kawah-utara");
  });
  it("reaches the relay's session address through the console", () => {
    expect(sessionUrl("/live/st01-crater/whep/abc")).toBe("/api/live-relay/live/st01-crater/whep/abc");
    expect(sessionUrl("live/x/whep/1")).toBe("/api/live-relay/live/x/whep/1");
    expect(sessionUrl("https://relay.example/live/x/whep/1")).toBe("https://relay.example/live/x/whep/1");
    expect(sessionUrl(null)).toBeNull();
  });
  it("reads a viewer's feed without settings, and an admin's with them", () => {
    const viewer = liveFeedSchema.parse({ name: "//live.openkaldera.org/feeds/a", id: "a", site_id: "s", label: "A", path: "live/a", state: null });
    expect(viewer).toMatchObject({ name: "//live.openkaldera.org/feeds/a", source_url: null, has_password: null, state: null, asset_id: "" });
    const admin = liveFeedSchema.parse({ id: "a", site_id: "s", label: "A", path: "live/a", state: { ready: true, viewers: 2 }, source_url: "rtsp://h/s", has_password: true });
    expect(admin.has_password).toBe(true);
    expect(admin).toMatchObject({ sub_path: "", warm: false, jitter_ms: 500, hls: false, still_sid: "" });
    const full = liveFeedSchema.parse({ id: "a", site_id: "s", label: "A", path: "live/a", sub_path: "live/a/sub", warm: true, warm_held: true, jitter_ms: 800, hls: true,
      state: { ready: true, viewers: 1, kbps: 1200, sub: { ready: false, viewers: 0 } } });
    expect(full.state).toMatchObject({ ready: true, kbps: 1200, sub: { ready: false, kbps: null } });
    expect(full.sub_path).toBe("live/a/sub");
  });
});

describe("live stats", () => {
  it("reads round trip, jitter buffer, frame rate and size from a stats report", () => {
    const s = readWhepStats([
      { type: "candidate-pair", nominated: true, state: "succeeded", currentRoundTripTime: 0.042 },
      { type: "candidate-pair", nominated: false, state: "waiting", currentRoundTripTime: 9 },
      { type: "inbound-rtp", kind: "video", framesPerSecond: 25, frameWidth: 1280, frameHeight: 720, jitterBufferDelay: 12, jitterBufferEmittedCount: 100,
        freezeCount: 2, totalFreezesDuration: 0.75, keyFramesDecoded: 9, timestamp: 5000 },
      { type: "inbound-rtp", kind: "audio", jitterBufferDelay: 99, jitterBufferEmittedCount: 1 },
    ]);
    expect(s).toEqual({ rttMs: 42, bufferMs: 120, fps: 25, width: 1280, height: 720, freezes: 2, freezeMs: 750, keyFrames: 9, at: 5000 });
    expect(readWhepStats([])).toEqual(NO_STATS);
  });
  it("sets the playback buffer with jitterBufferTarget, or playoutDelayHint where that is missing", () => {
    const modern = { jitterBufferTarget: null } as unknown as RTCRtpReceiver & { jitterBufferTarget: number };
    applyJitterTarget(modern, 500);
    expect(modern.jitterBufferTarget).toBe(500);
    const older = {} as RTCRtpReceiver & { playoutDelayHint?: number };
    applyJitterTarget(older, 800);
    expect(older.playoutDelayHint).toBe(0.8);
  });
});

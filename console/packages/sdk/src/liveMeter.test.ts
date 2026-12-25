import { describe, expect, it } from "vitest";
import { NO_STATS } from "./cameraLive";
import { SessionMeter } from "./liveMeter";

describe("session meter", () => {
  it("measures the first picture, and WebRTC freezes and key frames relative to the session's start", () => {
    const m = new SessionMeter(1000, "webrtc", "main");
    m.stats({ ...NO_STATS, freezes: 4, freezeMs: 2000, keyFrames: 10, at: 100 });
    m.firstFrame(1450);
    m.stats({ ...NO_STATS, freezes: 4, freezeMs: 2000, keyFrames: 10, at: 2000 });
    m.stats({ ...NO_STATS, freezes: 6, freezeMs: 2600, keyFrames: 14, at: 10_000, rttMs: 30, fps: 5, width: 640, height: 360 });
    const r = m.report(61_450);
    expect(r).toMatchObject({ transport: "webrtc", stream: "main", first_frame_ms: 450, duration_ms: 60_000, stalls: 2, freeze_ms: 600, rtt_ms: 30, fps: 5, width: 640, keyframe_ms: 2000 });
  });

  it("counts HLS stalls from waiting to playing, only after the first picture", () => {
    const m = new SessionMeter(0, "hls", "sub");
    m.stall(100);
    m.firstFrame(2000);
    m.stall(3000);
    m.resume(3500);
    m.stall(5000);
    m.end(6000);
    expect(m.report(9000)).toMatchObject({ first_frame_ms: 2000, duration_ms: 4000, stalls: 2, freeze_ms: 1500, keyframe_ms: null });
  });

  it("reports a session with no picture as a failure only once the wait was long enough", () => {
    const m = new SessionMeter(0, "webrtc", "main");
    expect(m.worthReporting(1000)).toBe(false);
    expect(m.worthReporting(3000)).toBe(true);
    expect(m.report(3000)).toMatchObject({ first_frame_ms: null, duration_ms: 3000 });
  });
});

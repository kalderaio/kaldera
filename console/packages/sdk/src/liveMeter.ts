import type { WhepStats } from "./livePool";

export type LiveTransport = "webrtc" | "hls";

export type SessionReport = {
  transport: LiveTransport;
  stream: "main" | "sub";
  first_frame_ms: number | null;
  duration_ms: number;
  stalls: number;
  freeze_ms: number;
  rtt_ms: number | null;
  fps: number | null;
  width: number;
  height: number;
  keyframe_ms: number | null;
};

/**
 * What one player saw of one session: time to the first picture, stalls and frozen time, and the key frame
 * interval. WebRTC counters come from the stats reports (relative to the first report, as a shared session may
 * be older than this player); HLS stalls from the video's waiting events.
 */
export class SessionMeter {
  private firstAt: number | null = null;
  private base: WhepStats | null = null;
  private last: WhepStats | null = null;
  private keyBase: { frames: number; at: number } | null = null;
  private stalls = 0;
  private freezeMs = 0;
  private stalledAt: number | null = null;
  private endAt: number | null = null;

  constructor(
    private startAt: number,
    readonly transport: LiveTransport,
    readonly stream: "main" | "sub",
  ) {}

  get hasPicture(): boolean {
    return this.firstAt !== null;
  }

  firstFrame(at: number): void {
    if (this.firstAt === null) this.firstAt = Math.max(at, this.startAt);
  }

  stats(s: WhepStats): void {
    if (!this.base) this.base = s;
    this.last = s;
    if (this.firstAt !== null && s.keyFrames !== null && s.at !== null && !this.keyBase) this.keyBase = { frames: s.keyFrames, at: s.at };
  }

  stall(at: number): void {
    if (this.firstAt === null || this.stalledAt !== null) return;
    this.stalledAt = at;
    this.stalls++;
  }

  resume(at: number): void {
    if (this.stalledAt === null) return;
    this.freezeMs += Math.max(0, at - this.stalledAt);
    this.stalledAt = null;
  }

  end(at: number): void {
    this.resume(at);
    this.endAt ??= at;
  }

  keyframeMs(): number | null {
    const k = this.keyBase;
    const l = this.last;
    if (!k || !l || l.keyFrames === null || l.at === null) return null;
    const n = l.keyFrames - k.frames;
    return n >= 2 ? Math.round((l.at - k.at) / n) : null;
  }

  /** Worth sending: a picture came, or the wait was long enough to count as a failure. */
  worthReporting(now: number): boolean {
    return this.firstAt !== null || now - this.startAt >= 3000;
  }

  report(now: number): SessionReport {
    const end = this.endAt ?? now;
    const duration = Math.max(0, Math.round(end - (this.firstAt ?? this.startAt)));
    let stalls = this.stalls;
    let freeze = this.freezeMs + (this.stalledAt !== null ? end - this.stalledAt : 0);
    if (this.transport === "webrtc" && this.base && this.last) {
      stalls += Math.max(0, (this.last.freezes ?? 0) - (this.base.freezes ?? 0));
      freeze += Math.max(0, (this.last.freezeMs ?? 0) - (this.base.freezeMs ?? 0));
    }
    return {
      transport: this.transport,
      stream: this.stream,
      first_frame_ms: this.firstAt === null ? null : Math.round(this.firstAt - this.startAt),
      duration_ms: duration,
      stalls,
      freeze_ms: Math.min(duration, Math.round(freeze)),
      rtt_ms: this.last?.rttMs ?? null,
      fps: this.last?.fps ?? null,
      width: this.last?.width ?? 0,
      height: this.last?.height ?? 0,
      keyframe_ms: this.keyframeMs(),
    };
  }
}

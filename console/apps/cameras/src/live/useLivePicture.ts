import { useCallback, useEffect, useRef, useState } from "react";
import { reportLiveSession, SessionMeter, useHls, useWhep, type LiveFeed, type LiveTransport, type WhepState, type WhepStats } from "@openkaldera/sdk";

const PICTURE_TIMEOUT_MS = 12_000;

export type Quality = "main" | "sub";

export type LiveStatus = {
  state: WhepState;
  picture: boolean;
  stats: WhepStats | null;
  transport: LiveTransport;
  /** The page already had this stream open, so it showed at once. */
  reused: boolean;
  retry: () => void;
};

/** WebRTC this bad means buffered HLS will look better: a long round trip, or seconds of frozen video. */
export function poorNetwork(base: WhepStats | null, cur: WhepStats | null): boolean {
  if (!base || !cur) return false;
  return (cur.rttMs ?? 0) > 1500 || (cur.freezeMs ?? 0) - (base.freezeMs ?? 0) > 4000;
}

/** The relay path for a quality: the sub stream where the camera has one. */
export function streamOf(feed: LiveFeed, quality: Quality): { path: string; stream: Quality } {
  return quality === "sub" && feed.sub_path ? { path: feed.sub_path, stream: "sub" } : { path: feed.path, stream: "main" };
}

/**
 * One feed playing into a video element while `on`: WebRTC from the page's shared sessions with the feed's
 * playback buffer, or low-latency HLS where the feed allows it and it is preferred, WebRTC fails or the network is
 * poor. Each session's first-picture time, stalls and freezes are reported to the live service when it ends.
 */
export function useLivePlayer(feed: LiveFeed, quality: Quality, on: boolean, prefer: LiveTransport = "webrtc") {
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const { path, stream: streamName } = streamOf(feed, quality);
  const [fallback, setFallback] = useState(false);
  useEffect(() => setFallback(false), [path]);
  const transport: LiveTransport = feed.hls && (prefer === "hls" || fallback) ? "hls" : "webrtc";
  const whep = useWhep(path, on && transport === "webrtc", { jitterMs: feed.jitter_ms });
  const hls = useHls(video, path, on && transport === "hls");
  const state = !on ? "idle" : transport === "webrtc" ? whep.state : hls.state;
  const [picture, setPicture] = useState(false);

  const meter = useRef<SessionMeter | null>(null);
  const base = useRef<WhepStats | null>(null);
  useEffect(() => {
    if (!on) return;
    const m = new SessionMeter(performance.now(), transport, streamName);
    meter.current = m;
    base.current = null;
    return () => {
      const now = performance.now();
      m.end(now);
      if (m.worthReporting(now)) reportLiveSession(feed.id, m.report(now));
      if (meter.current === m) meter.current = null;
    };
  }, [on, feed.id, path, transport, streamName]);

  useEffect(() => {
    if (!video || transport !== "webrtc") return;
    if (video.srcObject !== whep.stream) video.srcObject = whep.stream;
  }, [video, whep.stream, transport]);

  useEffect(() => {
    setPicture(false);
    if (!video || !on) return;
    let done = false;
    const shown = () => {
      if (done) return;
      done = true;
      meter.current?.firstFrame(performance.now());
      setPicture(true);
    };
    const v = video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number; cancelVideoFrameCallback?: (h: number) => void };
    const handle = v.requestVideoFrameCallback?.(shown);
    const waiting = () => meter.current?.transport === "hls" && meter.current.stall(performance.now());
    const playing = () => meter.current?.resume(performance.now());
    video.addEventListener("loadeddata", shown);
    video.addEventListener("waiting", waiting);
    video.addEventListener("playing", playing);
    return () => {
      if (handle !== undefined) v.cancelVideoFrameCallback?.(handle);
      video.removeEventListener("loadeddata", shown);
      video.removeEventListener("waiting", waiting);
      video.removeEventListener("playing", playing);
    };
  }, [video, on, transport, whep.stream, path]);

  useEffect(() => {
    if (!whep.stats || transport !== "webrtc") return;
    meter.current?.stats(whep.stats);
    base.current ??= whep.stats;
    if (feed.hls && poorNetwork(base.current, whep.stats)) setFallback(true);
  }, [whep.stats, transport, feed.hls]);

  useEffect(() => {
    if (feed.hls && on && transport === "webrtc" && whep.state === "failed") setFallback(true);
  }, [feed.hls, on, transport, whep.state]);

  const waiting = on && transport === "webrtc" && whep.state === "playing" && !picture;
  const retryWhep = whep.retry;
  useEffect(() => {
    if (!waiting) return;
    const id = setTimeout(retryWhep, PICTURE_TIMEOUT_MS);
    return () => clearTimeout(id);
  }, [waiting, retryWhep]);

  const retry = useCallback(() => {
    if (transport === "webrtc") whep.retry();
    else hls.retry();
  }, [transport, whep, hls]);
  const status: LiveStatus = { state, picture: on && picture, stats: transport === "webrtc" ? whep.stats : null, transport, reused: whep.reused, retry };
  return { ref: setVideo, video, status };
}

/** Glass-to-glass delay as far as the browser can tell: half the round trip plus the jitter buffer. */
export function latencyMs(s: WhepStats | null): number | null {
  if (!s || (s.rttMs === null && s.bufferMs === null)) return null;
  return Math.round((s.rttMs ?? 0) / 2 + (s.bufferMs ?? 0));
}

/** The video's current picture as a PNG download. */
export function snapshot(video: HTMLVideoElement | null, name: string): boolean {
  if (!video || !video.videoWidth) return false;
  const c = document.createElement("canvas");
  c.width = video.videoWidth;
  c.height = video.videoHeight;
  c.getContext("2d")?.drawImage(video, 0, 0);
  c.toBlob((b) => {
    if (!b) return;
    const href = URL.createObjectURL(b);
    const a = document.createElement("a");
    a.href = href;
    a.download = `${name}_${new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  }, "image/png");
  return true;
}

export const pipSupported = () => typeof document !== "undefined" && !!document.pictureInPictureEnabled;

export function togglePip(video: HTMLVideoElement | null): void {
  if (!video) return;
  if (document.pictureInPictureElement) void document.exitPictureInPicture().catch(() => undefined);
  else void video.requestPictureInPicture?.().catch(() => undefined);
}

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch, getToken } from "./api";
import { WhepPool, type Lease, type SessionView, type WhepState, type WhepStats } from "./livePool";
import type { SessionReport } from "./liveMeter";

export { WhepPool, type Connector, type Lease, type SessionView, type WhepState, type WhepStats } from "./livePool";
export { SessionMeter, type LiveTransport, type SessionReport } from "./liveMeter";

const API = "/api/live/v1";
const LIVE = `${API}/feeds`;
const RELAY = "/api/live-relay";
export const LIVE_HLS = "/api/live-hls";

const streamStateSchema = z.object({
  ready: z.boolean(),
  viewers: z.number(),
  since: z.string().nullish().transform((v) => v ?? null),
  kbps: z.number().nullish().transform((v) => v ?? null),
});

export const liveFeedSchema = z.object({
  /** The feed's full resource name. */
  name: z.string().nullish().transform((v) => v ?? ""),
  id: z.string(),
  site_id: z.string(),
  asset_id: z.string().nullish().transform((v) => v ?? ""),
  label: z.string(),
  path: z.string(),
  /** The low-resolution stream's relay path; empty when the camera has none. */
  sub_path: z.string().nullish().transform((v) => v ?? ""),
  state: streamStateSchema
    .extend({ sub: streamStateSchema.nullish().transform((v) => v ?? null) })
    .nullish()
    .transform((v) => v ?? null),
  warm: z.boolean().nullish().transform((v) => v ?? false),
  /** False for a warm feed over its site's limit: the relay pulls it on demand. */
  warm_held: z.boolean().nullish().transform((v) => v ?? false),
  jitter_ms: z.number().nullish().transform((v) => v ?? 500),
  hls: z.boolean().nullish().transform((v) => v ?? false),
  still_sid: z.string().nullish().transform((v) => v ?? ""),
  source_url: z.string().nullish().transform((v) => v ?? null),
  sub_source_url: z.string().nullish().transform((v) => v ?? ""),
  username: z.string().nullish().transform((v) => v ?? ""),
  has_password: z.boolean().nullish().transform((v) => v ?? null),
  transport: z.string().nullish().transform((v) => v ?? "automatic"),
  updated_at: z.string().nullish().transform((v) => v ?? null),
  updated_by: z.string().nullish().transform((v) => v ?? ""),
});
export type LiveFeed = z.infer<typeof liveFeedSchema>;

const playerSchema = z
  .object({ page_sessions: z.number(), grace_seconds: z.number() })
  .nullish()
  .transform((v) => v ?? { page_sessions: 6, grace_seconds: 10 });

const listSchema = z.object({ feeds: z.array(liveFeedSchema).nullish().transform((v) => v ?? []), relay: z.string(), player: playerSchema });

export function useLiveFeeds() {
  return useQuery({
    queryKey: ["live", "feeds"],
    queryFn: async () => {
      const list = await apiFetch(LIVE, listSchema);
      whepPool.configure({ max: list.player.page_sessions, graceMs: list.player.grace_seconds * 1000 });
      return list;
    },
    refetchInterval: 10_000,
  });
}

export type LiveFeedInput = {
  site_id: string;
  asset_id: string;
  label: string;
  source_url: string;
  username: string;
  /** Omitted keeps the stored password; "" removes it. */
  password?: string;
  transport: "automatic" | "tcp" | "udp";
  sub_source_url: string;
  warm: boolean;
  jitter_ms: number;
  hls: boolean;
  still_sid: string;
};

const savedSchema = z.object({ id: z.string(), relay_error: z.string().nullish().transform((v) => v ?? null) });

export function useSaveLiveFeed() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: LiveFeedInput }) =>
      apiFetch(`${LIVE}/${encodeURIComponent(id)}`, savedSchema, { method: "PUT", body: JSON.stringify(input), headers: { "Content-Type": "application/json" } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["live"] }),
  });
}

export function useDeleteLiveFeed() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiFetch(`${LIVE}/${encodeURIComponent(id)}`, savedSchema, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["live"] }),
  });
}

export const liveSettingsSchema = z.object({
  warm_per_site: z.number(),
  offline_warn_minutes: z.number(),
  page_sessions: z.number(),
  updated_at: z.string().nullish().transform((v) => v ?? null),
  updated_by: z.string().nullish().transform((v) => v ?? ""),
});
export type LiveSettings = z.infer<typeof liveSettingsSchema>;

export function useLiveSettings(enabled = true) {
  return useQuery({ queryKey: ["live", "settings"], queryFn: () => apiFetch(`${API}/settings`, liveSettingsSchema), enabled });
}

export function useSaveLiveSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (s: Pick<LiveSettings, "warm_per_site" | "offline_warn_minutes" | "page_sessions">) =>
      apiFetch(`${API}/settings`, liveSettingsSchema, { method: "PUT", body: JSON.stringify(s) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["live"] }),
  });
}

const n = z.number().nullish().transform((v) => v ?? null);
export const feedHealthSchema = z.object({
  id: z.string(),
  name: z.string().nullish().transform((v) => v ?? ""),
  warm: z.boolean(),
  warm_held: z.boolean(),
  kbps: n,
  sub_kbps: n,
  offline_since: z.string().nullish().transform((v) => v ?? null),
  sessions: z.number(),
  failed: z.number(),
  first_frame_p50_ms: n,
  first_frame_p95_ms: n,
  warm_first_frame_p50_ms: n,
  cold_first_frame_p50_ms: n,
  stalls_per_min: z.number(),
  freeze_pct: z.number(),
  rtt_ms: n,
  fps: n,
  width: z.number(),
  height: z.number(),
  keyframe_ms: n,
  keyframe_slow: z.boolean(),
  hls_sessions: z.number(),
});
export type FeedHealth = z.infer<typeof feedHealthSchema>;

const healthSchema = z.object({
  window_hours: z.number(),
  offline_warn_minutes: z.number(),
  keyframe_limit_ms: z.number(),
  feeds: z.array(feedHealthSchema).nullish().transform((v) => v ?? []),
});

export function useLiveHealth() {
  return useQuery({ queryKey: ["live", "health"], queryFn: () => apiFetch(`${LIVE}/health`, healthSchema), refetchInterval: 15_000 });
}

/** Sent as the page goes too (keepalive), so a closed tab still counts. Failures are dropped: the figures are a sample. */
export function reportLiveSession(feedId: string, report: SessionReport): void {
  const token = getToken();
  void fetch(`${LIVE}/${encodeURIComponent(feedId)}/sessions`, {
    method: "POST",
    keepalive: true,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(report),
  }).catch(() => undefined);
}

/** A feed id from its name: "Alpha crater view" → "alpha-crater-view". */
export function feedIdFrom(label: string): string {
  return label
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63);
}

/** The relay may answer with a relative session path. */
export function sessionUrl(location: string | null): string | null {
  if (!location) return null;
  if (/^https?:/.test(location)) return location;
  return `${RELAY}${location.startsWith("/") ? "" : "/"}${location}`;
}

/** Waits for ICE candidates so the offer is sent whole (no trickle). */
function gathered(pc: RTCPeerConnection, ms = 2000): Promise<void> {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      pc.removeEventListener("icegatheringstatechange", check);
      resolve();
    };
    const check = () => pc.iceGatheringState === "complete" && done();
    pc.addEventListener("icegatheringstatechange", check);
    setTimeout(done, ms);
  });
}

type StatsEntry = Record<string, unknown> & { type: string };
const numOrNull = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export const NO_STATS: WhepStats = { rttMs: null, bufferMs: null, fps: null, width: null, height: null, freezes: null, freezeMs: null, keyFrames: null, at: null };

/** Round trip of the selected candidate pair; the video's jitter buffer, frame rate, size, freezes and key frames. */
export function readWhepStats(report: Iterable<StatsEntry>): WhepStats {
  const out: WhepStats = { ...NO_STATS };
  for (const s of report) {
    if (s.type === "candidate-pair" && (s.nominated || s.selected) && s.state === "succeeded") {
      const rtt = numOrNull(s.currentRoundTripTime);
      if (rtt !== null) out.rttMs = Math.round(rtt * 1000);
    }
    if (s.type === "inbound-rtp" && s.kind === "video") {
      out.fps = numOrNull(s.framesPerSecond);
      out.width = numOrNull(s.frameWidth);
      out.height = numOrNull(s.frameHeight);
      const delay = numOrNull(s.jitterBufferDelay);
      const emitted = numOrNull(s.jitterBufferEmittedCount);
      if (delay !== null && emitted) out.bufferMs = Math.round((delay / emitted) * 1000);
      out.freezes = numOrNull(s.freezeCount);
      const frozen = numOrNull(s.totalFreezesDuration);
      out.freezeMs = frozen === null ? null : Math.round(frozen * 1000);
      out.keyFrames = numOrNull(s.keyFramesDecoded);
      out.at = numOrNull(s.timestamp);
    }
  }
  return out;
}

/** The playback buffer target on a receiver: jitterBufferTarget (ms) where supported, else playoutDelayHint (s). */
export function applyJitterTarget(receiver: RTCRtpReceiver, ms: number): void {
  const r = receiver as unknown as { jitterBufferTarget?: number | null; playoutDelayHint?: number };
  try {
    if ("jitterBufferTarget" in receiver) r.jitterBufferTarget = ms;
    else r.playoutDelayHint = ms / 1000;
  } catch {
    // Out-of-range values throw on some browsers; the browser's own buffering then applies.
  }
}

const STATS_MS = 2000;

/** The relay checks the WHEP request's session token with the live service; ending the session lets it stop pulling. */
export const whepConnector = (path: string, jitterMs: number, update: (p: Partial<SessionView>) => void) => {
  if (typeof RTCPeerConnection === "undefined") {
    update({ state: "failed" });
    return { close: () => undefined };
  }
  let closed = false;
  let session: string | null = null;
  const pc = new RTCPeerConnection();
  pc.addTransceiver("video", { direction: "recvonly" });
  pc.addTransceiver("audio", { direction: "recvonly" });
  pc.ontrack = (e) => {
    applyJitterTarget(e.receiver, jitterMs);
    if (!closed && e.streams[0]) update({ stream: e.streams[0] });
  };
  let poll: ReturnType<typeof setInterval> | undefined;
  pc.onconnectionstatechange = () => {
    if (closed) return;
    if (pc.connectionState === "connected") {
      update({ state: "playing" });
      clearInterval(poll);
      poll = setInterval(() => {
        pc.getStats()
          .then((r) => !closed && update({ stats: readWhepStats(r.values() as Iterable<StatsEntry>) }))
          .catch(() => undefined);
      }, STATS_MS);
    }
    if (pc.connectionState === "failed" || pc.connectionState === "disconnected") update({ state: "failed" });
  };
  (async () => {
    await pc.setLocalDescription(await pc.createOffer());
    await gathered(pc);
    const token = getToken();
    const res = await fetch(`${RELAY}/${path}/whep`, {
      method: "POST",
      headers: { "Content-Type": "application/sdp", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: pc.localDescription?.sdp ?? "",
    });
    if (closed) return;
    if (res.status === 401 || res.status === 403) return update({ state: "denied" });
    if (!res.ok) return update({ state: "failed" });
    session = sessionUrl(res.headers.get("Location"));
    await pc.setRemoteDescription({ type: "answer", sdp: await res.text() });
    for (const r of pc.getReceivers()) applyJitterTarget(r, jitterMs);
  })().catch(() => !closed && update({ state: "failed" }));
  return {
    close: () => {
      closed = true;
      clearInterval(poll);
      pc.close();
      if (session) {
        const token = getToken();
        void fetch(session, { method: "DELETE", keepalive: true, headers: token ? { Authorization: `Bearer ${token}` } : {} }).catch(() => undefined);
      }
    },
  };
};

/** Every player on the page shares these sessions; limits come with the feed list (the live service's settings). */
export const whepPool = new WhepPool(whepConnector);

if (typeof window !== "undefined") window.addEventListener("pagehide", (e) => !e.persisted && whepPool.closeAll());

const IDLE: SessionView = { state: "idle", stream: null, stats: null };

/** Pre-connect a feed's stream (pointer over a tile, keyboard focus), so opening it shows a picture at once. */
export function preconnectLive(path: string, jitterMs = 500): void {
  if (path) whepPool.preconnect(path, jitterMs);
}

/**
 * A WebRTC session for `path` while `on`, from the page's shared pool: it stays open for the grace period after
 * this player lets go. `reused` is true when the session already had a picture.
 */
export function useWhep(
  path: string,
  on: boolean,
  opts: { jitterMs?: number } = {},
): { stream: MediaStream | null; state: WhepState; retry: () => void; stats: WhepStats | null; reused: boolean } {
  const jitterMs = opts.jitterMs ?? 500;
  const [lease, setLease] = useState<Lease | null>(null);
  useEffect(() => {
    if (!on || !path) return;
    const l = whepPool.acquire(path, jitterMs);
    setLease(l);
    return () => {
      l.release();
      setLease(null);
    };
  }, [path, on, jitterMs]);
  const subscribe = useCallback((fn: () => void) => (lease ? lease.subscribe(fn) : () => undefined), [lease]);
  const snapshot = useCallback(() => (lease ? lease.view() : IDLE), [lease]);
  const view = useSyncExternalStore(subscribe, snapshot, snapshot);
  const retry = useCallback(() => lease?.retry(), [lease]);
  return { stream: view.stream, state: view.state, retry, stats: view.stats, reused: lease?.reused ?? false };
}

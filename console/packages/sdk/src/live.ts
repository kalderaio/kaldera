/**
 * The live waveform feed (seedlink /v1/live, Server-Sent Events) read with fetch so the session token can be
 * sent. openLive keeps one connection open for a set of streams and reconnects with exponential backoff; on
 * reconnect it asks for backfill covering the time since the last sample, so the view fills the gap.
 */
import { onPageHide, pageHidden, pageShown } from "./pagelife";
import { getToken } from "./api";
import { backoffSeconds } from "./liveBuffer";
import { readSse } from "./sse";

export const LIVE_MAX_STREAMS = 48;
export const LIVE_MAX_BACKFILL = 600;
/** No bytes (records or heartbeats, sent every 15 s) for this long means the connection is dead. */
export const LIVE_SILENCE_MS = 45_000;

export type LiveRecord = { seq: number; sid: string; start: string; sample_rate: number; samples: number[] };

export type LiveStatus =
  | { state: "connecting" }
  | { state: "live" }
  | { state: "reconnecting"; retryAt: number; reason: number | "network" | "closed" | "silent" }
  | { state: "error"; status: number; message: string };

export function liveUrl(sids: string[], backfillSeconds: number): string {
  const q = new URLSearchParams();
  for (const s of sids) q.append("sid", s);
  q.set("backfill", String(Math.max(0, Math.min(LIVE_MAX_BACKFILL, Math.round(backfillSeconds)))));
  return `/api/seedlink/v1/live?${q}`;
}

/** Checks a record event's JSON. Malformed records are dropped rather than breaking the stream. */
export function parseRecord(data: string): LiveRecord | null {
  try {
    const r = JSON.parse(data) as Partial<LiveRecord>;
    if (typeof r.sid !== "string" || typeof r.start !== "string" || typeof r.sample_rate !== "number" || !(r.sample_rate > 0)) return null;
    if (!Array.isArray(r.samples)) return null;
    return { seq: Number(r.seq ?? 0), sid: r.sid, start: r.start, sample_rate: r.sample_rate, samples: r.samples as number[] };
  } catch {
    return null;
  }
}

export type LiveOptions = {
  sids: string[];
  /** Backfill for the first connection (the window length). */
  initialBackfill: number;
  /** Backfill for a reconnect, computed when it happens (see resumeBackfill). */
  resumeBackfill: () => number;
  onRecord: (r: LiveRecord) => void;
  onLost: (packets: number) => void;
  onStatus: (s: LiveStatus) => void;
  signal: AbortSignal;
  /** For tests. */
  fetchImpl?: typeof fetch;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
};

const defaultSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(t);
      resolve();
    }, { once: true });
  });

/**
 * Runs until the signal aborts or the server refuses the request (400, 401, 403: retrying cannot help, so the
 * status is "error" with the server's message). Everything else (network errors, 5xx, a closed or silent
 * stream) reconnects: after 1 s, 2 s, 4 s … up to 30 s, or after Retry-After on a 503.
 */
export async function openLive(o: LiveOptions): Promise<void> {
  const doFetch = o.fetchImpl ?? fetch;
  const sleep = o.sleep ?? defaultSleep;
  let attempt = 0;
  let first = true;
  while (!o.signal.aborted) {
    // Never hold a connection while the page sits in the back-forward cache (pagelife.ts).
    if (pageHidden()) {
      await pageShown(o.signal);
      if (o.signal.aborted) return;
      attempt = 0;
    }
    o.onStatus({ state: "connecting" });
    const conn = new AbortController();
    const abort = () => conn.abort();
    o.signal.addEventListener("abort", abort, { once: true });
    const offHide = onPageHide(() => {
      reason = "closed";
      conn.abort();
    });
    let reason: number | "network" | "closed" | "silent" = "closed";
    let retryAfter: number | null = null;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    const pet = () => {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => {
        reason = "silent";
        conn.abort();
      }, LIVE_SILENCE_MS);
    };
    try {
      const token = getToken();
      const res = await doFetch(liveUrl(o.sids, first ? o.initialBackfill : o.resumeBackfill()), {
        headers: { Accept: "text/event-stream", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        cache: "no-store",
        signal: conn.signal,
      });
      if (res.status === 400 || res.status === 401 || res.status === 403) {
        const message = (await res.text().catch(() => "")).trim();
        o.onStatus({ state: "error", status: res.status, message });
        return;
      }
      if (!res.ok || !res.body) {
        reason = res.status;
        const ra = Number(res.headers.get("Retry-After"));
        if (res.status === 503 && ra > 0) retryAfter = Math.min(ra, 300);
        await res.body?.cancel().catch(() => {});
      } else {
        first = false;
        o.onStatus({ state: "live" });
        pet();
        let got = false;
        await readSse(
          res.body,
          {
            onActivity: pet,
            onEvent: (e) => {
              if (e.event === "record") {
                const r = parseRecord(e.data);
                if (r) {
                  if (!got) attempt = 0; // a working connection resets the backoff
                  got = true;
                  o.onRecord(r);
                }
              } else if (e.event === "lost") {
                const n = Number((JSON.parse(e.data) as { packets?: number }).packets ?? 0);
                o.onLost(Number.isFinite(n) ? n : 0);
              }
            },
          },
          conn.signal,
        );
      }
    } catch {
      if (reason === "closed") reason = "network";
    } finally {
      clearTimeout(watchdog);
      o.signal.removeEventListener("abort", abort);
      offHide();
    }
    if (o.signal.aborted) return;
    if (pageHidden()) continue; // reconnect, with a resume backfill, once the page is shown again
    const delay = retryAfter ?? backoffSeconds(attempt++);
    o.onStatus({ state: "reconnecting", retryAt: Date.now() + delay * 1000, reason });
    await sleep(delay * 1000, o.signal);
  }
}

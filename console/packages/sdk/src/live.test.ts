import { afterEach, describe, expect, it, vi } from "vitest";
import { liveUrl, openLive, parseRecord, type LiveRecord, type LiveStatus } from "./live";
import { setToken } from "./api";

afterEach(() => sessionStorage.clear());

const enc = new TextEncoder();
function sse(text: string, keepOpen = false): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(c) {
      c.enqueue(enc.encode(text));
      if (!keepOpen) c.close();
    },
  });
}
const rec = (seq: number) => `event: record\ndata: ${JSON.stringify({ seq, sid: "FDSN:XX_ST01_00_H_H_Z", start: "2026-11-28T00:00:00Z", sample_rate: 100, samples: [1, 2, 3] })}\n\n`;

describe("liveUrl and parseRecord", () => {
  it("repeats sid and clamps backfill to 0..600", () => {
    expect(liveUrl(["FDSN:XX_ST01_00_H_H_Z", "FDSN:XX_ST02_00_H_H_Z"], 900)).toBe(
      "/api/seedlink/v1/live?sid=FDSN%3AXX_ST01_00_H_H_Z&sid=FDSN%3AXX_ST02_00_H_H_Z&backfill=600",
    );
    expect(liveUrl(["a"], -5)).toContain("backfill=0");
  });
  it("drops malformed records", () => {
    expect(parseRecord("{")).toBeNull();
    expect(parseRecord('{"sid":"x","start":"t","sample_rate":0,"samples":[]}')).toBeNull();
    expect(parseRecord('{"seq":1,"sid":"x","start":"t","sample_rate":100,"samples":[1]}')?.samples).toEqual([1]);
  });
});

describe("openLive", () => {
  it("sends the bearer token, delivers records and lost events, and reconnects with resume backfill after the stream closes", async () => {
    setToken("tok-1");
    const ac = new AbortController();
    const urls: string[] = [];
    const headers: Record<string, string>[] = [];
    let calls = 0;
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      urls.push(url);
      headers.push(init.headers as Record<string, string>);
      calls++;
      if (calls === 1) return new Response(sse(rec(1) + ": ping\n\n" + 'event: lost\ndata: {"packets":4}\n\n'), { status: 200 });
      ac.abort();
      return new Response(sse(rec(2)), { status: 200 });
    }) as unknown as typeof fetch;
    const records: LiveRecord[] = [];
    const lost: number[] = [];
    const statuses: LiveStatus["state"][] = [];
    const sleeps: number[] = [];
    await openLive({
      sids: ["FDSN:XX_ST01_00_H_H_Z"],
      initialBackfill: 300,
      resumeBackfill: () => 17,
      onRecord: (r) => records.push(r),
      onLost: (n) => lost.push(n),
      onStatus: (s) => statuses.push(s.state),
      signal: ac.signal,
      fetchImpl,
      sleep: async (ms) => void sleeps.push(ms),
    });
    expect(headers[0]!.Authorization).toBe("Bearer tok-1");
    expect(urls[0]).toContain("backfill=300");
    expect(urls[1]).toContain("backfill=17");
    expect(records.map((r) => r.seq)).toEqual([1, 2]);
    expect(lost).toEqual([4]);
    expect(sleeps).toEqual([1000]); // first retry after 1 s
    expect(statuses.slice(0, 4)).toEqual(["connecting", "live", "reconnecting", "connecting"]);
  });

  it("stops with the server's message on 403 and does not retry", async () => {
    const fetchImpl = vi.fn(async () => new Response("token cannot read station ST09", { status: 403 })) as unknown as typeof fetch;
    const statuses: LiveStatus[] = [];
    await openLive({
      sids: ["FDSN:XX_ST09_00_H_H_Z"],
      initialBackfill: 60,
      resumeBackfill: () => 60,
      onRecord: () => {},
      onLost: () => {},
      onStatus: (s) => statuses.push(s),
      signal: new AbortController().signal,
      fetchImpl,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(statuses.at(-1)).toEqual({ state: "error", status: 403, message: "token cannot read station ST09" });
  });

  it("waits Retry-After on 503, then backs off exponentially on further failures", async () => {
    const ac = new AbortController();
    let n = 0;
    const fetchImpl = vi.fn(async () => {
      n++;
      if (n === 1) return new Response("full", { status: 503, headers: { "Retry-After": "7" } });
      if (n >= 4) ac.abort();
      throw new TypeError("network");
    }) as unknown as typeof fetch;
    const sleeps: number[] = [];
    const reasons: unknown[] = [];
    await openLive({
      sids: ["a"],
      initialBackfill: 60,
      resumeBackfill: () => 60,
      onRecord: () => {},
      onLost: () => {},
      onStatus: (s) => s.state === "reconnecting" && reasons.push(s.reason),
      signal: ac.signal,
      fetchImpl,
      sleep: async (ms) => void sleeps.push(ms),
    });
    expect(sleeps).toEqual([7000, 1000, 2000]);
    expect(reasons).toEqual([503, "network", "network"]);
  });
});

describe("openLive and the back-forward cache", () => {
  it("closes its connection when the page is hidden and reconnects with resume backfill when it is shown", async () => {
    const { _simulatePage, pageHidden } = await import("./pagelife");
    const ac = new AbortController();
    const urls: string[] = [];
    const signals: AbortSignal[] = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      urls.push(url);
      signals.push(init.signal!);
      if (urls.length === 2) ac.abort();
      // An open stream that ends only when aborted.
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(enc.encode(rec(urls.length)));
          const fail = () => c.error(new DOMException("aborted", "AbortError"));
          if (init.signal!.aborted) fail();
          else init.signal!.addEventListener("abort", fail);
        },
      });
      return new Response(body, { status: 200 });
    }) as unknown as typeof fetch;
    const run = openLive({
      sids: ["FDSN:XX_ST01_00_H_H_Z"],
      initialBackfill: 300,
      resumeBackfill: () => 42,
      onRecord: () => {},
      onLost: () => {},
      onStatus: () => {},
      signal: ac.signal,
      fetchImpl,
      sleep: async () => {},
    });
    await vi.waitFor(() => expect(urls).toHaveLength(1));
    _simulatePage("hide");
    expect(pageHidden()).toBe(true);
    await vi.waitFor(() => expect(signals[0]!.aborted).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(urls).toHaveLength(1); // no connection while hidden
    _simulatePage("show");
    await run;
    expect(urls).toHaveLength(2);
    expect(urls[1]).toContain("backfill=42");
  });
});

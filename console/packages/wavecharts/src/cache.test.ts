import { describe, expect, it } from "vitest";
import { cacheNamespace, CACHE_PREFIX, MemoryCache } from "./cache";
import { FINAL_AFTER_MS, WaveEngine } from "./engine";
import { encodeEnvelope, encodeWaveform } from "./format";

const T0 = Date.UTC(2026, 10, 28, 0, 0);
const MIN = 60_000;

/** A fetch that answers from a function and records the URLs asked. */
function fakeFetch(answer: (url: string) => ArrayBuffer | null) {
  const urls: string[] = [];
  const f = (async (u: string | URL | Request) => {
    const url = String(u);
    urls.push(url);
    const body = answer(url);
    return body ? new Response(body, { status: 200 }) : new Response(null, { status: 204 });
  }) as typeof fetch;
  return { f, urls };
}

function envelope(startMs: number, n: number, bucketMs: number, v = (i: number) => i): ArrayBuffer {
  const min = Float32Array.from({ length: n }, (_, i) => -v(i));
  const max = Float32Array.from({ length: n }, (_, i) => v(i));
  return encodeEnvelope({ startMs, bucketMs, min, max });
}

describe("persistent chart cache", () => {
  it("evicts least recently used entries beyond its size", async () => {
    const c = new MemoryCache(1000);
    for (let i = 0; i < 5; i++) await c.put({ key: `k${i}`, group: "g", final: true, savedAt: i, bytes: new ArrayBuffer(300) });
    // The fourth put passes 1000 bytes: the oldest go until at most 800 remain (k2, k3); the fifth fits.
    expect(c.size).toBe(3);
    expect(await c.get("k0")).toBeUndefined();
    expect(await c.get("k1")).toBeUndefined();
    expect((await c.get("k4"))?.final).toBe(true);
    expect((await c.latest("g"))?.key).toBe("k4");
  });

  it("names one database per principal, never containing the token", () => {
    const claims = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, "") + ".signature";
    const a = cacheNamespace(claims({ sub: "ana", kind: "user", iat: 1 }));
    const a2 = cacheNamespace(claims({ sub: "ana", kind: "user", iat: 2 }));
    const b = cacheNamespace(claims({ sub: "budi", kind: "user", iat: 1 }));
    expect(a).toBe(a2); // a new sign-in of the same person keeps the cache
    expect(a).not.toBe(b); // someone else, other data
    expect(a.startsWith(CACHE_PREFIX)).toBe(true);
    expect(cacheNamespace("dev-admin-00000000000000000003")).not.toContain("dev-admin");
  });

  it("fetches contiguous rows as one envelope, caches each row, and needs no request for final rows later", async () => {
    const bucket = 1000;
    const rows = [0, 1, 2].map((i) => ({ start: T0 + i * 30 * MIN, end: T0 + (i + 1) * 30 * MIN }));
    const { f, urls } = fakeFetch(() => envelope(T0, 90 * 60, bucket, (i) => (i % 100) + 1));
    const cache = new MemoryCache();
    const e = new WaveEngine(f);
    e.setCache(cache);
    const now = rows[2]!.end + FINAL_AFTER_MS / 2; // the last row is not final yet
    const finals = await e.fetchRows("heli", "env|X|1000|", "/v1/envelope?x", null, bucket, rows, now);
    expect(finals).toEqual([true, true, false]);
    expect(urls).toHaveLength(1);
    expect(cache.size).toBe(3);

    // A new engine (a reload) draws every row from the cache, without a request.
    const fresh = fakeFetch(() => null);
    const e2 = new WaveEngine(fresh.f);
    e2.setCache(cache);
    expect(await e2.cachedRows("heli", "env|X|1000|", rows)).toEqual(["final", "final", "stale"]);
    expect(fresh.urls).toHaveLength(0);
    const r = e2.rows("heli", rows, 100);
    expect(r.rows.every((v) => v.kind === "minmax")).toBe(true);
    // Each row holds its own slice: the second row's first bucket is sample 1800 of the response.
    const second = e2.segments("heli").find((s) => s.startMs === rows[1]!.start);
    expect(second?.length).toBe(1800);
  });

  it("serves a final waveform window from the cache, and a growing one as stale until refreshed", async () => {
    const body = () => encodeWaveform([{ startMs: T0, sampleRate: 100, samples: Int32Array.from({ length: 6000 }, (_, i) => i % 50) }]);
    const cache = new MemoryCache();
    const { f } = fakeFetch(body);
    const e = new WaveEngine(f);
    e.setCache(cache);
    await e.fetchWaveformCached("seis|A", "/w1", null, `wave|A|${T0}|${T0 + MIN}`, `wave|A|${T0}`, true);
    await e.fetchWaveformCached("seis|B", "/w2", null, `wave|B|${T0}|${T0 + MIN}`, `wave|B|${T0}`, false);

    const e2 = new WaveEngine(fakeFetch(() => null).f);
    e2.setCache(cache);
    expect(await e2.cachedWaveform("seis|A", `wave|A|${T0}|${T0 + MIN}`, `wave|A|${T0}`)).toBe("final");
    // The same window asked later (its end moved with "now"): the newest copy is drawn, then refreshed.
    expect(await e2.cachedWaveform("seis|B", `wave|B|${T0}|${T0 + 2 * MIN}`, `wave|B|${T0}`)).toBe("stale");
    expect(await e2.cachedWaveform("seis|C", `wave|C|${T0}|${T0 + MIN}`, `wave|C|${T0}`)).toBe("none");
    expect(e2.segments("seis|A")).toHaveLength(1);
  });

  it("replaces a cached window by the refreshed one instead of drawing both", () => {
    const e = new WaveEngine();
    const seg = (n: number) => encodeWaveform([{ startMs: T0, sampleRate: 100, samples: new Int32Array(n) }]);
    e.loadWaveform("k", seg(3000)); // the cached copy, 30 s
    e.loadWaveform("k", seg(6000)); // the refresh, 60 s
    expect(e.segments("k")).toHaveLength(1);
    expect(e.segments("k")[0]!.length).toBe(6000);
  });
});

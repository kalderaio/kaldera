import { useEffect, useState } from "react";
import { useInfiniteQuery, useQueries, useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch, getToken } from "./api";
import { segmentSchema, type Segment } from "./segments";

const DATA = "/api/data/v1/segments";
const num = z.union([z.number(), z.string()]).transform((v) => Number(v));

export const mediaStreamSchema = z.object({
  sid: z.string(),
  network: z.string(),
  station: z.string(),
  kind: z.string(),
  format: z.string(),
  segment_seconds: z.number(),
  sensor: z.string().nullish().transform((v) => v ?? ""),
  restricted: z.boolean().nullish().transform((v) => v ?? false),
  files: num,
  bytes: num,
  files_24h: num,
  bytes_24h: num,
  latest: z.object({ start: z.string(), sha256: z.string(), size: num }).nullish().transform((v) => v ?? null),
  first: z.string().nullish().transform((v) => v ?? null),
});
export type MediaStream = z.infer<typeof mediaStreamSchema>;

export function useMediaStreams(kinds: string[] = ["image", "video"]) {
  return useQuery({
    queryKey: ["segments", "streams", kinds.join(",")],
    queryFn: async () =>
      (await apiFetch(`${DATA}/streams?${new URLSearchParams({ kind: kinds.join(",") })}`, z.object({ streams: z.array(mediaStreamSchema).nullish().transform((v) => v ?? []) })))
        .streams,
    refetchInterval: 15_000,
  });
}

const pageSchema = z.object({ segments: z.array(segmentSchema).nullish().transform((v) => v ?? []), more: z.boolean().nullish().transform((v) => !!v) });

/** Each page asks for files starting before the oldest shown, so files sharing that start repeat (see uniqueSegments). */
export function useMediaPages(sids: string[], from: string, to: string, pageSize = 60) {
  return useInfiniteQuery({
    queryKey: ["segments", "pages", sids.join(","), from, to, pageSize],
    enabled: sids.length > 0,
    initialPageParam: to,
    queryFn: async ({ pageParam }) => {
      const q = new URLSearchParams({ from, to: pageParam, order: "desc", limit: String(pageSize) });
      for (const s of sids) q.append("sid", s);
      return apiFetch(`${DATA}?${q}`, pageSchema);
    },
    getNextPageParam: (last) => (last.more && last.segments.length ? last.segments[last.segments.length - 1]!.start : undefined),
  });
}

export function uniqueSegments(pages: { segments: Segment[] }[]): Segment[] {
  const seen = new Set<string>();
  const out: Segment[] = [];
  for (const p of pages)
    for (const s of p.segments) {
      const k = `${s.sid}/${s.sha256}`;
      if (!seen.has(k)) {
        seen.add(k);
        out.push(s);
      }
    }
  return out;
}

/** Of two candidates around `at`, the closer one (either may be missing). */
export function closest(at: number, before: Segment | undefined, after: Segment | undefined): Segment | null {
  if (!before) return after ?? null;
  if (!after) return before;
  return at - Date.parse(before.start) <= Date.parse(after.start) - at ? before : after;
}

/** Each stream's file nearest to `at`, within `spanS` either side; null for a stream with none. */
export function useMediaNear(sids: string[], at: string | null, spanS = 3600) {
  return useQuery({
    queryKey: ["segments", "near", sids.join(","), at, spanS],
    enabled: sids.length > 0 && !!at,
    staleTime: 60_000,
    queryFn: async () => {
      const t = Date.parse(at ?? "");
      const iso = (ms: number) => new Date(ms).toISOString();
      const one = async (sid: string, order: "asc" | "desc") => {
        const q = new URLSearchParams(order === "asc" ? { sid, from: iso(t), to: iso(t + spanS * 1000) } : { sid, from: iso(t - spanS * 1000), to: iso(t + 1) });
        q.set("order", order);
        q.set("limit", "1");
        return (await apiFetch(`${DATA}?${q}`, pageSchema)).segments[0];
      };
      const out = await Promise.all(sids.map(async (sid) => [sid, closest(t, await one(sid, "desc"), await one(sid, "asc"))] as const));
      return new Map<string, Segment | null>(out);
    },
  });
}

export const histogramSchema = z.object({
  bucket_s: z.number(),
  buckets: z.array(z.object({ start: z.string(), files: num, bytes: num })).nullish().transform((v) => v ?? []),
});
export type Histogram = z.infer<typeof histogramSchema>;

/** Empty buckets are absent. */
export function useMediaHistogram(sid: string | null, from: string, to: string, bucketS: number) {
  return useQuery({
    queryKey: ["segments", "histogram", sid, from, to, bucketS],
    enabled: !!sid,
    queryFn: () => apiFetch(`${DATA}/histogram?${new URLSearchParams({ sid: sid ?? "", from, to, bucket_s: String(bucketS) })}`, histogramSchema),
    refetchInterval: 60_000,
  });
}

/** Histograms of several streams at once (one request each), for buckets under the usage API's hour. */
export function useMediaHistograms(sids: string[], from: string, to: string, bucketS: number) {
  return useQueries({
    queries: sids.map((sid) => ({
      queryKey: ["segments", "histogram", sid, from, to, bucketS],
      queryFn: () => apiFetch(`${DATA}/histogram?${new URLSearchParams({ sid, from, to, bucket_s: String(bucketS) })}`, histogramSchema),
      refetchInterval: 60_000,
    })),
    combine: (rs) => ({ streams: rs.map((r, i) => ({ sid: sids[i]!, buckets: r.data?.buckets ?? [] })), isPending: rs.some((r) => r.isPending) }),
  });
}

export function mediaUrl(sid: string, sha256: string, opts: { thumb?: boolean; download?: boolean } = {}): string {
  const q = new URLSearchParams({ sid, sha256 });
  if (opts.thumb) q.set("thumb", "1");
  if (opts.download) q.set("download", "1");
  return `${DATA}/content?${q}`;
}

/** Fetched with the session token, which an <img> or <video> cannot send; the previous file stays shown while the next loads, so a live picture does not flash. */
export function useMediaObjectUrl(url: string | null): { src: string | null; failed: boolean; loading: boolean } {
  const [state, setState] = useState<{ url: string | null; src: string | null; failed: boolean }>({ url: null, src: null, failed: false });
  useEffect(() => {
    if (!url) return;
    let live = true;
    let made: string | null = null;
    const token = getToken();
    fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
      .then((b) => {
        made = URL.createObjectURL(b);
        if (live) setState({ url, src: made, failed: false });
        else URL.revokeObjectURL(made);
      })
      .catch(() => live && setState((s) => ({ ...s, url, failed: true })));
    return () => {
      live = false;
    };
  }, [url]);
  useEffect(() => {
    const src = state.src;
    return () => {
      if (src) URL.revokeObjectURL(src);
    };
  }, [state.src]);
  return { src: state.src, failed: state.url === url && state.failed, loading: state.url !== url };
}

export const usageSchema = z.object({
  bucket_s: z.number(),
  streams: z
    .array(
      z.object({
        sid: z.string(),
        files: num,
        bytes: num,
        buckets: z.array(z.object({ start: z.string(), files: num, bytes: num })).nullish().transform((v) => v ?? []),
      }),
    )
    .nullish()
    .transform((v) => v ?? []),
});
export type MediaUsage = z.infer<typeof usageSchema>;

/** With bucketS (86400 for days), also per bucket. */
export function useMediaUsage(sids: string[], from: string, to: string, bucketS = 0) {
  return useQuery({
    queryKey: ["segments", "usage", sids.join(","), from, to, bucketS],
    enabled: sids.length > 0,
    queryFn: () => {
      const q = new URLSearchParams({ from, to });
      if (bucketS) q.set("bucket_s", String(bucketS));
      for (const s of sids) q.append("sid", s);
      return apiFetch(`${DATA}/usage?${q}`, usageSchema);
    },
    refetchInterval: 60_000,
  });
}

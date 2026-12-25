/**
 * Segment streams: streams whose data arrives as files per interval, starting with hourly GNSS RINEX.
 * The data API lists a stream's files, says which intervals have one, and serves each file by its SHA-256.
 */
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { format } from "@openkaldera/i18n";
import { ApiError, apiFetch, getToken } from "./api";
import { sdkMessages } from "./messages";

export const segmentSchema = z.object({
  sid: z.string(),
  start: z.string(),
  end: z.string(),
  format: z.string(),
  // The API sends the size as a decimal string (a 64-bit integer); a number is accepted too.
  size: z.union([z.number(), z.string()]).transform((v) => Number(v)),
  sha256: z.string(),
  key: z.string().nullish().transform((v) => v ?? ""),
  producer: z.string().nullish().transform((v) => v ?? ""),
  received_at: z.string().nullish().transform((v) => v ?? null),
});
export type Segment = z.infer<typeof segmentSchema>;

export const completenessSchema = z.object({
  sid: z.string(),
  interval_s: z.number(),
  expected: z.number(),
  present: z.number(),
  missing: z.array(z.string()).nullish().transform((v) => v ?? []),
});
export type Completeness = z.infer<typeof completenessSchema>;

const DATA = "/api/data/v1/segments";

/** A stream's files in [from, to), oldest first. */
export function useSegments(sid: string | null, from: string, to: string) {
  return useQuery({
    queryKey: ["segments", sid, from, to],
    enabled: !!sid,
    queryFn: async () => (await apiFetch(`${DATA}?${new URLSearchParams({ sid: sid ?? "", from, to })}`, z.object({ segments: z.array(segmentSchema).nullish().transform((v) => v ?? []) }))).segments,
    refetchInterval: 60_000,
  });
}

/** Which intervals of [from, to) have a file (hourly by default). */
export function useSegmentCompleteness(sid: string | null, from: string, to: string, intervalS = 3600) {
  return useQuery({
    queryKey: ["segments", "completeness", sid, from, to, intervalS],
    enabled: !!sid,
    queryFn: () => apiFetch(`${DATA}/completeness?${new URLSearchParams({ sid: sid ?? "", from, to, interval_s: String(intervalS) })}`, completenessSchema),
    refetchInterval: 60_000,
  });
}

export function segmentContentUrl(sid: string, sha256: string): string {
  return `${DATA}/content?${new URLSearchParams({ sid, sha256 })}`;
}

const EXTENSION: Record<string, string> = { "rinex3-obs": "rnx", "rinex3-nav": "rnx", rinex2: "obs", jpeg: "jpg", png: "png", mp4: "mp4" };

/**
 * A readable file name: the stream and the interval start in UTC, with the format's extension
 * ("XX_ST01_GN_RYX_20261127T1900Z.rnx"), instead of the content hash the API names it by.
 */
export function segmentFileName(s: Pick<Segment, "sid" | "start" | "format">): string {
  const parts = s.sid.replace(/^FDSN:/, "").split("_");
  const [net, sta, loc, ...cha] = parts;
  const stamp = new Date(s.start).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z").replace(/(\d{4})\d{2}Z$/, "$1Z");
  const ext = EXTENSION[s.format] ?? "bin";
  return `${[net, sta, loc, cha.join("")].filter((x) => x !== undefined && x !== "").join("_")}_${stamp}.${ext}`;
}

/** Downloads one file with the session token (a plain link would not carry it). */
export async function downloadSegment(s: Pick<Segment, "sid" | "sha256" | "start" | "format">): Promise<void> {
  const token = getToken();
  const res = await fetch(segmentContentUrl(s.sid, s.sha256), { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) throw new ApiError(res.status, format(sdkMessages, "downloadFailed", { status: res.status }));
  const href = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = href;
  a.download = segmentFileName(s);
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

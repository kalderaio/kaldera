import { useMemo } from "react";
import { keepPreviousData, useQueries } from "@tanstack/react-query";
import { fetchSeries, toColumns, type SeriesColumns, type SeriesRequest, type StreamInfo } from "@openkaldera/sdk";
import { pointStep } from "./spectral";

/** Points per band in the spectrogram: about one per pixel column of a wide screen. */
export const BAND_POINTS = 1600;
/** Points per trend: finer than the spectrogram, so a 1 h median still has samples over a week. */
export const TREND_POINTS = 2016;

export type Loaded = { columns: SeriesColumns | null; step: number; pending: boolean; error: unknown };

/** The request for one stream over [start, end) seconds: never more points than the range has minutes. */
export function seriesRequest(sid: string, start: number, end: number, maxPoints: number): SeriesRequest {
  const minutes = Math.ceil((end - start) / 60) + 1;
  return { sid, start: new Date(start * 1000).toISOString(), end: new Date(end * 1000).toISOString(), maxPoints: Math.max(16, Math.min(maxPoints, minutes)) };
}

/**
 * Reads derived streams over one range through the platform's series endpoint (shared cache with useSeries). A
 * stream that is not registered reads as no data.
 */
export function useDerivedSeries(streams: (StreamInfo | null)[], start: number, end: number, maxPoints: number): { items: Loaded[]; refetch: () => void } {
  const reqs = streams.map((s) => (s ? seriesRequest(s.sid, start, end, maxPoints) : null));
  const results = useQueries({
    queries: reqs.map((r) => ({
      queryKey: ["fdsnws", "series", r],
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchSeries(r!, signal),
      enabled: r !== null,
      placeholderData: keepPreviousData,
      staleTime: 30_000,
    })),
  });
  const key = JSON.stringify(reqs) + results.map((r) => `${r.dataUpdatedAt}:${r.status}:${r.isPlaceholderData}`).join(",");
  const items = useMemo(
    () =>
      results.map((r, i) => {
        const s = streams[i];
        const data = r.data ?? null;
        const req = reqs[i];
        return {
          columns: data ? toColumns(data) : null,
          step: data && req ? pointStep(data.sample_rate || s?.sample_rate || 0, data.decimated, start, end, req.maxPoints) : 60,
          pending: s !== null && r.isPending,
          error: r.error,
        };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  );
  return { items, refetch: () => results.forEach((r) => void r.refetch()) };
}

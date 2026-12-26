import { useMemo } from "react";
import { keepPreviousData, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch, ApiError } from "@openkaldera/sdk";
import type { AlertLevel } from "@openkaldera/registry";
import { gridFrom, toBins, transform, type Grid } from "../model/grid";
import { allSeries, type Mark, type Series, type Spec } from "../model/spec";
import { reader, sourceOf, SOURCES, type Target } from "./sources";

export type SourceTargets = { targets: Target[]; pending: boolean; error: unknown };

/** Where each source is measured at the volcano. Only the sources the person may read are asked. */
export function useTargets(volcano: string, can: (permission: string) => boolean): Map<string, SourceTargets> {
  const qc = useQueryClient();
  const results = useQueries({
    queries: SOURCES.map((s) => ({
      queryKey: ["correlate", "targets", s.id, volcano],
      queryFn: () => s.targets(reader(qc), volcano),
      enabled: !!volcano && can(s.permission),
      staleTime: 5 * 60_000,
      retry: 1,
    })),
  });
  const signature = results.map((r) => `${r.dataUpdatedAt}${r.status}${r.fetchStatus}`).join();
  return useMemo(() => new Map(SOURCES.map((s, i) => [s.id, { targets: results[i]!.data ?? [], pending: results[i]!.isLoading, error: results[i]!.error }])), [signature]); // eslint-disable-line react-hooks/exhaustive-deps
}

export type SeriesState = "ok" | "empty" | "pending" | "forbidden" | "failed";
export type Binned = {
  /** One value per bin, as measured and transformed; the shift is only drawn, never compared. */
  values: Float64Array;
  /** The compared period, bin for bin. */
  before: Float64Array | null;
  state: SeriesState;
  error: string;
  retry: () => void;
};

/** Every series of the board on its grid. A window that ends now is read again every five minutes. */
export function useBinned(spec: Spec, volcano: string, grid: Grid, live: boolean, can: (permission: string) => boolean): Map<string, Binned> {
  const qc = useQueryClient();
  const list = allSeries(spec);
  const compared = spec.compare?.from;
  const earlier = useMemo(() => (compared ? gridFrom(Date.parse(compared) / 1000, grid) : null), [compared, grid]);
  const query = (s: Series, g: Grid | null) => {
    const source = sourceOf(s.source);
    const w = g && { from: g.edges[0]!, to: Math.min(g.edges[g.n]!, Date.now() / 1000), step: g.step };
    return {
      queryKey: ["correlate", "series", volcano, s.source, s.target, w?.from, g?.edges[g.n], g?.step],
      queryFn: ({ signal }: { signal: AbortSignal }) => source!.load(reader(qc), volcano, s.target, w!, signal),
      enabled: !!volcano && !!source && !!w && w.from < w.to && can(source.permission),
      staleTime: 60_000,
      refetchInterval: live && g === grid ? 5 * 60_000 : (false as const),
      refetchOnWindowFocus: false,
      retry: 1,
    };
  };
  const now = useQueries({ queries: list.map((s) => query(s, grid)) });
  const then = useQueries({ queries: list.map((s) => query(s, earlier)) });
  const signature = [...now, ...then].map((r) => `${r.dataUpdatedAt}${r.status}`).join();
  return useMemo(() => {
    const out = new Map<string, Binned>();
    list.forEach((s, i) => {
      const source = sourceOf(s.source);
      const r = now[i]!;
      const e = then[i]!;
      const ready = !!r.data;
      const values = ready && source ? transform(toBins(r.data!, grid, source.bins), s.transform) : new Float64Array(grid.n).fill(NaN);
      const before = earlier && e.data && source ? transform(toBins(e.data, earlier, source.bins), s.transform) : null;
      const refused = !source || !can(source.permission) || (r.error instanceof ApiError && r.error.status === 403);
      const state: SeriesState = refused ? "forbidden" : r.isError ? "failed" : !ready ? "pending" : values.some((v) => !Number.isNaN(v)) ? "ok" : "empty";
      out.set(s.id, { values, before, state, error: r.error?.message ?? "", retry: () => void r.refetch() });
    });
    return out;
  }, [signature, grid, earlier, list.map((s) => `${s.id}${s.source}${s.target}${s.transform}`).join(), can]); // eslint-disable-line react-hooks/exhaustive-deps
}

const list = <T extends z.ZodTypeAny>(item: T) => z.array(item).nullish().transform((v) => v ?? []);
const levels = z.object({ history: list(z.object({ id: z.number(), level: z.string(), at: z.string() })) });
const eruptions = z.object({ eruptions: list(z.object({ id: z.string(), status: z.string(), began_at: z.string(), ended_at: z.string().nullish(), note: z.string() })) });
const entries = z.object({ entries: list(z.object({ id: z.string(), observed_at: z.string(), notes: z.string(), activity: list(z.object({ kind: z.string(), runout_m: z.number().nullish(), count: z.number() })) })) });
const schedules = z.object({ schedules: list(z.object({ id: z.string(), station: z.string(), title: z.string(), log: list(z.object({ id: z.string(), day: z.string() })) })) });

export type Eruption = { id: string; from: number; to: number | null; note: string };
export type Context = {
  levels: { at: number; level: AlertLevel }[];
  eruptions: Eruption[];
  observations: { id: string; at: number; kinds: string[]; runout: number | null; notes: string }[];
  maintenance: { id: string; at: number; station: string; title: string }[];
  failed: Mark[];
};

/** What happened around the measurements. A source the person may not read is left out, and one that fails is named. */
export function useContext(volcano: string, grid: Grid, stations: ReadonlySet<string>, can: (permission: string) => boolean): Context {
  const from = grid.edges[0]!;
  const to = grid.edges[grid.n]!;
  const one = <T,>(part: Mark, permission: string, url: string, schema: z.ZodType<T>, ...key: number[]) => ({
    queryKey: ["correlate", "context", part, volcano, ...key],
    queryFn: () => apiFetch(url, schema),
    enabled: !!volcano && can(permission),
    staleTime: 5 * 60_000,
    retry: 1,
    placeholderData: keepPreviousData,
  });
  const v = new URLSearchParams({ volcano });
  const l = useQuery(one("levels", "events.assessments.read", `/api/events/v1/activity-levels?${v}`, levels));
  const e = useQuery(one("eruptions", "events.eruptions.read", `/api/events/v1/eruptions?${v}`, eruptions));
  const span = new URLSearchParams({ volcano, from: new Date(from * 1000).toISOString(), to: new Date(to * 1000).toISOString(), limit: "500" });
  const o = useQuery(one("observations", "obslog.log.read", `/api/obslog/v1/entries?${span}`, entries, from, to));
  const m = useQuery(one("maintenance", "planner.maintenance.list", "/api/planner/v1/maintenance", schedules));
  return useMemo(
    () => ({
      levels: (l.data?.history ?? []).map((x) => ({ at: Date.parse(x.at) / 1000, level: x.level as AlertLevel })).sort((a, b) => a.at - b.at),
      eruptions: (e.data?.eruptions ?? []).filter((x) => x.status === "declared").map((x) => ({ id: x.id, from: Date.parse(x.began_at) / 1000, to: x.ended_at ? Date.parse(x.ended_at) / 1000 : null, note: x.note })),
      observations: (o.data?.entries ?? [])
        .filter((x) => x.activity.length > 0)
        .map((x) => ({ id: x.id, at: Date.parse(x.observed_at) / 1000, kinds: [...new Set(x.activity.map((a) => a.kind))], runout: x.activity.reduce<number | null>((far, a) => (a.runout_m == null ? far : Math.max(far ?? 0, a.runout_m)), null), notes: x.notes })),
      maintenance: (m.data?.schedules ?? []).filter((s) => stations.has(s.station)).flatMap((s) => s.log.map((x) => ({ id: x.id, at: Date.parse(`${x.day}T12:00:00Z`) / 1000, station: s.station, title: s.title }))),
      failed: ([["levels", l], ["eruptions", e], ["observations", o], ["maintenance", m]] as const).filter(([, q]) => q.isError).map(([k]) => k),
    }),
    [l.data, e.data, o.data, m.data, l.isError, e.isError, o.isError, m.isError, stations], // eslint-disable-line react-hooks/exhaustive-deps
  );
}

/** The volcano's time zone as the catalogue has it: days are cut there. */
export function useZone(volcano: string): { zone: string; pending: boolean } {
  const q = useQuery({
    queryKey: ["correlate", "zones"],
    queryFn: () => apiFetch("/api/events/v1/volcanoes", z.object({ volcanoes: list(z.object({ id: z.string(), timezone: z.string().nullish() })) })),
    staleTime: Infinity,
    retry: 1,
  });
  return { zone: q.data?.volcanoes.find((x) => x.id === volcano)?.timezone || "UTC", pending: q.isPending };
}

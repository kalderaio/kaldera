import { useMemo, type MouseEvent } from "react";
import clsx from "clsx";
import { useQueries } from "@tanstack/react-query";
import { formatNumber, useT } from "@openkaldera/app-sdk";
import { fetchSeries, toColumns, useStationStatus, useStreams, type SeriesColumns, type StreamInfo } from "@openkaldera/sdk";
import { EmptyState, ErrorState, Loading, sparkPath, useNow } from "@openkaldera/ui";
import { PANEL_BODY } from "./toolkit";
import { pickerMessages } from "../../../messages";
import { localTime } from "../../../shared/util";
import type { DockContext } from "../context";
import { linkedRange } from "../state";

const SPAN_MS = 3 * 3600_000;
const RECENT_MS = 6 * 3600_000;
const POINTS = 180;
const MAX_STATIONS = 8;

/** RSAM streams (location RS, channel UXZ), the seismogram's stations first, else every station's. */
export function rsamStreams(streams: StreamInfo[], stations: string[]): StreamInfo[] {
  const all = streams.filter((s) => s.location === "RS" && s.channel === "UXZ");
  const shown = all.filter((s) => stations.includes(s.station)).sort((a, b) => stations.indexOf(a.station) - stations.indexOf(b.station));
  return (shown.length ? shown : all.sort((a, b) => a.station.localeCompare(b.station))).slice(0, MAX_STATIONS);
}

/** The time of a series' largest value, for a keyboard jump to the peak. */
export function peakTime(c: SeriesColumns): number | null {
  let best = -Infinity;
  let at: number | null = null;
  for (let i = 0; i < c.t.length; i++)
    if (c.max[i]! > best) {
      best = c.max[i]!;
      at = c.t[i]! * 1000;
    }
  return at;
}

/** Each station's RSAM over the picker's time (or the last hours) with the picker's window shaded, and whether it reports. */
export function TrendPanel({ ctx }: { ctx: DockContext }) {
  const t = useT(pickerMessages);
  const streams = useStreams();
  const status = useStationStatus();
  const now = useNow(60_000);
  const range = linkedRange(ctx.focus, ctx.follow, now, SPAN_MS, RECENT_MS);
  const list = useMemo(() => rsamStreams(streams.data ?? [], ctx.stations), [streams.data, ctx.stations]);
  const series = useQueries({
    queries: list.map((s) => {
      const r = { sid: s.sid, start: new Date(range.from).toISOString(), end: new Date(range.to).toISOString(), maxPoints: POINTS };
      return { queryKey: ["fdsnws", "series", r], queryFn: ({ signal }: { signal: AbortSignal }) => fetchSeries(r, signal), staleTime: 30_000, refetchInterval: range.linked ? false : (60_000 as const) };
    }),
  });
  const online = new Map((status.data?.stations ?? []).map((s) => [s.station_id, s.status]));

  if (streams.isPending) return <Loading label={t("dockLoading")} />;
  if (streams.isError) return <ErrorState error={streams.error} onRetry={() => void streams.refetch()} />;
  if (list.length === 0) return <EmptyState title={t("dockNoRsam")} description={t("dockNoRsamBody")} />;

  return (
    <div className={PANEL_BODY}>
      <p className="text-xs text-fg-muted">
        {range.linked && ctx.focus ? t("dockRsamAround", { time: localTime(ctx.focus.at, ctx.timeZone) }) : t("dockRsamRecent")}
      </p>
      <ul className="flex flex-col gap-1">
        {list.map((s, i) => {
          const q = series[i]!;
          const cols = q.data ? toColumns(q.data) : null;
          const st = online.get(s.station);
          return (
            <li key={s.sid} className="rounded-md border border-line bg-surface px-2 py-1">
              <div className="mb-0.5 flex items-center gap-2 text-xs">
                {st && (
                  <span title={st === "online" ? t("dockOnline") : t("dockOffline")} className="inline-flex items-center">
                    <span aria-hidden className={clsx("size-2 rounded-full", st === "online" ? "bg-ok" : "bg-bad")} />
                    <span className="sr-only">{st === "online" ? t("dockOnline") : t("dockOffline")}</span>
                  </span>
                )}
                <span className="font-semibold text-fg">{s.station}</span>
                <span className="ms-auto tabular-nums text-fg-muted">{cols && cols.max.length ? formatNumber(cols.max[cols.max.length - 1]!, { maximumFractionDigits: 0 }) : "–"}</span>
              </div>
              {q.isPending ? (
                <div aria-hidden className="h-10 animate-pulse rounded bg-surface-2 motion-reduce:animate-none" />
              ) : q.isError ? (
                <p className="text-xs text-bad">{t("dockSeriesFailed")}</p>
              ) : (
                <Trend cols={cols} from={range.from} to={range.to} ctx={ctx} station={s.station} />
              )}
            </li>
          );
        })}
      </ul>
      <p aria-hidden className="flex justify-between font-mono text-xs tabular-nums text-fg-subtle">
        <span>{localTime(range.from, ctx.timeZone).slice(5, 16)}</span>
        <span>{localTime(range.to, ctx.timeZone).slice(5, 16)}</span>
      </p>
    </div>
  );
}

const W = 300;
const H = 40;

function Trend({ cols, from, to, ctx, station }: { cols: SeriesColumns | null; from: number; to: number; ctx: DockContext; station: string }) {
  const t = useT(pickerMessages);
  const x = (ms: number) => ((ms - from) / (to - from)) * W;
  const points = useMemo(() => {
    if (!cols || cols.t.length === 0) return null;
    const n = cols.t.length;
    const first = x(cols.t[0]! * 1000);
    const last = x(cols.t[n - 1]! * 1000);
    const p = sparkPath(Array.from(cols.max), last - first, H, 3);
    return p ? { d: p.d, shift: first } : null;
  }, [cols, from, to]); // eslint-disable-line react-hooks/exhaustive-deps
  const peak = cols ? peakTime(cols) : null;
  const focus = ctx.focus;
  const jump = (ev: MouseEvent<HTMLButtonElement>) => {
    const r = ev.currentTarget.getBoundingClientRect();
    if (ev.detail > 0 && r.width > 0) ctx.jumpTo(from + ((ev.clientX - r.left) / r.width) * (to - from));
    else if (peak !== null) ctx.jumpTo(peak);
  };
  if (!points) return <p className="flex h-10 items-center text-xs text-fg-muted">{t("dockNoData")}</p>;
  return (
    <button type="button" onClick={jump} aria-label={t("dockRsamJump", { station })} className="block w-full cursor-crosshair rounded">
      <svg aria-hidden viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-10 w-full">
        {focus && focus.end >= from && focus.start <= to && <rect x={x(focus.start)} width={Math.max(2, x(focus.end) - x(focus.start))} y={0} height={H} className="fill-accent/25" />}
        <path d={points.d} transform={`translate(${points.shift} 0)`} className="fill-none stroke-accent" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
        {focus && focus.at >= from && focus.at <= to && <line x1={x(focus.at)} x2={x(focus.at)} y1={0} y2={H} className="stroke-accent" strokeDasharray="3 2" vectorEffect="non-scaling-stroke" />}
      </svg>
    </button>
  );
}

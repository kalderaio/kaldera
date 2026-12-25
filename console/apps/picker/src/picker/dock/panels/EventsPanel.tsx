import { useMemo, type MouseEvent } from "react";
import clsx from "clsx";
import { useLocale, useT } from "@openkaldera/app-sdk";
import { EmptyState, ErrorState, Loading, useNow } from "@openkaldera/ui";
import { typeInfo, useEvents, type CatalogEvent } from "../../../api";
import { TypePill } from "../../../events/pills";
import { pickerMessages } from "../../../messages";
import { formatDuration, formatMagnitude, localTime } from "../../../shared/util";
import type { DockContext } from "../context";
import { eventsRange } from "../state";

const LIST_MAX = 150;
const STATUS_DOT: Record<string, string> = { final: "bg-ok", reviewed: "bg-ok", rejected: "bg-bad", preliminary: "bg-warn" };

/** The catalogue's events of the last day (live from the change stream) on a strip and as a list; a click opens one. */
export function EventsPanel({ ctx }: { ctx: DockContext }) {
  const t = useT(pickerMessages);
  const locale = useLocale();
  const now = useNow(60_000);
  const range = eventsRange(ctx.focus, ctx.follow, now);
  const q = useEvents(ctx.volcano ? { volcano: ctx.volcano.id, catalogue: ctx.catalogue, start: range.from, end: range.to, limit: 1000 } : null);
  const events = useMemo(() => (q.data?.events ?? []).filter((e) => !e.deleted_at).sort((a, b) => Date.parse(b.time) - Date.parse(a.time)), [q.data]);
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of events) m.set(e.type, (m.get(e.type) ?? 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1]);
  }, [events]);

  if (!ctx.volcano) return <EmptyState title={t("noVolcano")} description={t("noVolcanoBody")} />;
  if (q.isPending) return <Loading label={t("dockLoading")} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;

  const focus = ctx.focus;
  const inWindow = (e: CatalogEvent) => {
    if (!focus) return false;
    const s = Date.parse(e.time);
    return s + e.duration_s * 1000 >= focus.start && s <= focus.end;
  };
  const end = Math.min(range.to, Math.max(now, range.from + 3600_000));
  return (
    <div className="flex h-full min-h-0 flex-col gap-[var(--d-gap-s)] p-[var(--d-pad)]">
      <Strip events={events} from={range.from} to={end} focus={focus} ctx={ctx} label={t("dockEventStrip", { count: events.length, from: localTime(range.from, ctx.timeZone), to: localTime(end, ctx.timeZone) })} />
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-fg-muted">
        <span>{range.linked ? t("dockEventsAround") : t("dockEventsDay")}</span>
        {counts.map(([code, n]) => {
          const info = typeInfo(ctx.types, code, locale);
          return (
            <span key={code} className="inline-flex items-center gap-1">
              <TypePill code={code} color={info.color} title={info.name} />
              <span className="tabular-nums text-fg">{n}</span>
            </span>
          );
        })}
      </div>
      {events.length === 0 ? (
        <p className="rounded-md border border-dashed border-line p-[var(--d-pad)] text-center text-sm text-fg-muted">{t("dockNoEvents")}</p>
      ) : (
        <ul aria-label={t("dockEventList")} className="-mx-1 flex min-h-0 flex-1 flex-col overflow-y-auto">
          {events.slice(0, LIST_MAX).map((e) => {
            const info = typeInfo(ctx.types, e.type, locale);
            const open = e.id === ctx.openEventId;
            const inside = !open && inWindow(e);
            return (
              <li key={e.id}>
                <button
                  type="button"
                  onClick={() => ctx.openEvent(e)}
                  aria-current={open ? "true" : undefined}
                  className={clsx(
                    "grid h-6 w-full grid-cols-[3.25rem_1fr_auto_auto_auto] items-center gap-2 rounded px-1 text-start text-sm leading-none",
                    open ? "bg-accent-soft" : inside ? "bg-surface-2" : "hover:bg-surface-2",
                  )}
                >
                  <TypePill code={e.type} color={info.color} title={info.name} />
                  <span className="min-w-0 truncate font-mono text-xs tabular-nums text-fg">{shortTime(e.time, ctx.timeZone, now)}</span>
                  <span className="text-xs tabular-nums text-fg-subtle">{formatDuration(e.duration_s)}</span>
                  <span className="text-xs tabular-nums text-fg-muted">{e.magnitude != null ? `${e.magnitude_type || "M"} ${formatMagnitude(e.magnitude)}` : ""}</span>
                  <span className="inline-flex items-center" title={t(`status.${e.evaluation_status}` as "status.final")}>
                    <span aria-hidden className={clsx("size-2 rounded-full", STATUS_DOT[e.evaluation_status] ?? "bg-accent")} />
                    <span className="sr-only">{t(`status.${e.evaluation_status}` as "status.final")}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Today's events by their time alone; older ones with the date. */
function shortTime(iso: string, tz: string, now: number): string {
  const s = localTime(iso, tz);
  return s.slice(0, 10) === localTime(now, tz).slice(0, 10) ? s.slice(11) : s.slice(5, 16);
}

const W = 1000;
const H = 44;

function Strip({ events, from, to, focus, ctx, label }: { events: CatalogEvent[]; from: number; to: number; focus: DockContext["focus"]; ctx: DockContext; label: string }) {
  const locale = useLocale();
  const x = (t: number) => ((t - from) / (to - from)) * W;
  const mags = events.map((e) => e.magnitude).filter((m): m is number => m != null);
  const lo = mags.length ? Math.min(...mags) : 0;
  const hi = mags.length ? Math.max(...mags) : 1;
  const height = (m: number | null | undefined) => (m == null ? 0.35 : 0.3 + (0.7 * (m - lo)) / (hi - lo || 1)) * (H - 6);
  const jump = (ev: MouseEvent<SVGSVGElement>) => {
    const r = ev.currentTarget.getBoundingClientRect();
    if (r.width > 0) ctx.jumpTo(from + ((ev.clientX - r.left) / r.width) * (to - from));
  };
  const hours = [];
  for (let h = Math.ceil(from / 3600_000) * 3600_000; h < to; h += 3 * 3600_000) hours.push(h);
  return (
    <div>
    <svg role="img" aria-label={label} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-11 w-full cursor-crosshair rounded-md bg-surface-2" onClick={jump}>
      {hours.map((h) => (
        <line key={h} x1={x(h)} x2={x(h)} y1={0} y2={H} className="stroke-line" vectorEffect="non-scaling-stroke" />
      ))}
      {focus && focus.end >= from && focus.start <= to && (
        <rect x={x(focus.start)} width={Math.max(3, x(focus.end) - x(focus.start))} y={0} height={H} className="fill-accent/25 stroke-accent" vectorEffect="non-scaling-stroke" />
      )}
      {events.map((e) => {
        const t = Date.parse(e.time);
        const h = height(e.magnitude);
        return <rect key={e.id} x={x(t) - 2} y={H - h} width={4} height={h} fill={typeInfo(ctx.types, e.type, locale).color} className="stroke-fg-subtle" strokeWidth={0.5} vectorEffect="non-scaling-stroke" />;
      })}
    </svg>
    <div aria-hidden className="relative h-4 overflow-hidden text-xs tabular-nums text-fg-subtle">
      {hours.filter((h) => x(h) > 40 && x(h) < W - 40).map((h) => (
        <span key={h} className="absolute top-0.5 -translate-x-1/2" style={{ left: `${(x(h) / W) * 100}%` }}>
          {localTime(h, ctx.timeZone).slice(11, 16)}
        </span>
      ))}
    </div>
    </div>
  );
}

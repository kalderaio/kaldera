import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useMediaHistogram, useMediaNear, type MediaStream } from "@openkaldera/sdk";
import { Button, IconButton, inputClass } from "@openkaldera/ui";
import { KIND_ICON } from "./CameraList";
import { cameraName, dayWindow, isStill, localDay } from "../model";
import { MediaImage } from "../shared/MediaImage";
import { fmt, useCamerasT } from "../text";
import { cells, fractionOf, snap, timeAt } from "../timeline";

const BUCKET_S = 600;
const STEP_MS = BUCKET_S * 1000;

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

/**
 * A day of a place's recordings under the video, one lane per stream in ten-minute bars. Hovering shows the still
 * nearest that moment; a click (or Enter on the focused strip) opens the recording there. Arrow keys move ten
 * minutes, with Shift an hour.
 */
export function TimelineStrip({
  streams,
  day,
  at,
  now,
  onPick,
  onDay,
}: {
  streams: MediaStream[];
  day: string;
  at: number | null;
  now: number;
  onPick: (t: number, sid: string) => void;
  onDay: (day: string) => void;
}) {
  const t = useCamerasT();
  const { from, to } = dayWindow(day);
  const f = Date.parse(from);
  const e = Date.parse(to);
  const today = localDay(now);
  const track = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ t: number; x: number } | null>(null);
  const still = streams.find(isStill);
  const primary = still ?? streams[0];
  const preview = useDebounced(hover ? snap(hover.t, 60_000) : null, 150);
  const near = useMediaNear(still && preview !== null ? [still.sid] : [], preview !== null ? new Date(preview).toISOString() : null, 900);
  const shownStill = still ? near.data?.get(still.sid) : null;
  const cursor = at ?? (day === today ? now : f);

  const shift = (days: number) => {
    const [y, m, d] = day.split("-").map(Number) as [number, number, number];
    onDay(localDay(new Date(y, m - 1, d + days)));
  };
  const timeOf = (clientX: number) => {
    const r = track.current?.getBoundingClientRect();
    if (!r || r.width === 0) return null;
    return { t: timeAt((clientX - r.left) / r.width, f, e), x: clientX - r.left };
  };
  const onMove = (ev: PointerEvent) => setHover(timeOf(ev.clientX));
  const onClick = (ev: MouseEvent) => {
    const p = timeOf(ev.clientX);
    const sid = (ev.target as HTMLElement).closest<HTMLElement>("[data-sid]")?.dataset.sid ?? primary?.sid;
    if (p && sid && p.t <= now) onPick(p.t, sid);
  };
  const onKey = (ev: KeyboardEvent) => {
    if (!primary) return;
    const big = ev.shiftKey ? 6 : 1;
    let next: number | null = null;
    if (ev.key === "ArrowRight" || ev.key === "ArrowUp") next = snap(cursor, STEP_MS) + STEP_MS * big;
    else if (ev.key === "ArrowLeft" || ev.key === "ArrowDown") next = snap(cursor, STEP_MS) - STEP_MS * big;
    else if (ev.key === "PageUp") next = cursor + 3600_000;
    else if (ev.key === "PageDown") next = cursor - 3600_000;
    else if (ev.key === "Home") next = f;
    else if (ev.key === "End") next = Math.min(e - 1, now);
    else if (ev.key === "Enter") next = cursor;
    else return;
    ev.preventDefault();
    ev.stopPropagation();
    onPick(Math.max(f, Math.min(next, e - 1, now)), primary.sid);
  };

  const futureFrom = day === today ? fractionOf(now, f, e) : day > today ? 0 : 1;
  return (
    <div className="shrink-0 border-t border-line bg-surface px-3 pb-2 pt-1.5">
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">{t("recordings")}</h2>
        <div className="flex items-center gap-0.5">
          <IconButton icon={ChevronLeft} label={t("previousDay")} onClick={() => shift(-1)} />
          <input type="date" aria-label={t("day")} value={day} max={today} onChange={(ev) => ev.target.value && onDay(ev.target.value)} className={`${inputClass} h-7 w-auto py-0 text-xs`} />
          <IconButton icon={ChevronRight} label={t("nextDay")} disabled={day >= today} onClick={() => shift(1)} />
        </div>
        {day !== today && (
          <Button size="sm" variant="ghost" onClick={() => onDay(today)}>
            {t("today")}
          </Button>
        )}
        <span className="ms-auto text-xs text-fg-muted max-sm:hidden">{t("timelineHint")}</span>
      </div>
      {streams.length === 0 ? (
        <p className="py-2 text-sm text-fg-muted">{t("noRecordings")}</p>
      ) : (
        <div className="flex gap-2">
          <ul aria-hidden className="w-24 shrink-0 sm:w-36">
            {streams.map((s) => {
              const Icon = KIND_ICON[isStill(s) ? "still" : "clip"];
              return (
                <li key={s.sid} className="flex h-6 items-center gap-1.5 text-xs text-fg-muted">
                  <Icon className="size-3.5 shrink-0" />
                  <span className="truncate">{cameraName(s)}</span>
                </li>
              );
            })}
          </ul>
          <div className="relative min-w-0 flex-1">
            <div
              ref={track}
              role="slider"
              tabIndex={0}
              aria-label={t("timelineLabel", { day: fmt.day(f) })}
              aria-valuemin={f}
              aria-valuemax={e}
              aria-valuenow={cursor}
              aria-valuetext={at === null ? t("timelineLive", { time: fmt.time(cursor) }) : fmt.time(cursor)}
              onKeyDown={onKey}
              onPointerMove={onMove}
              onPointerLeave={() => setHover(null)}
              onClick={onClick}
              className="relative cursor-crosshair rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              {streams.map((s) => (
                <Lane key={s.sid} s={s} from={from} to={to} />
              ))}
              {futureFrom < 1 && <div aria-hidden className="pointer-events-none absolute inset-y-0 end-0 bg-canvas/70" style={{ insetInlineStart: `${futureFrom * 100}%` }} />}
              <div aria-hidden className={`pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 ${at === null ? "bg-bad" : "bg-accent"}`} style={{ insetInlineStart: `${fractionOf(cursor, f, e) * 100}%` }} />
              {hover && <div aria-hidden className="pointer-events-none absolute inset-y-0 w-px bg-fg/60" style={{ left: hover.x }} />}
            </div>
            <div aria-hidden className="mt-0.5 flex justify-between text-xs tabular-nums text-fg-muted">
              {[0, 3, 6, 9, 12, 15, 18, 21, 24].map((h) => (
                <span key={h} className={h % 6 ? "max-sm:hidden" : ""}>
                  {String(h).padStart(2, "0")}:00
                </span>
              ))}
            </div>
            {hover && (
              <div
                aria-hidden
                className="pointer-events-none absolute bottom-full z-20 mb-2 w-44 -translate-x-1/2 overflow-hidden rounded-md border border-line bg-surface shadow-card"
                style={{ left: Math.max(88, Math.min(hover.x, (track.current?.clientWidth ?? 0) - 88)) }}
              >
                {still && (shownStill ? <MediaImage sid={still.sid} sha256={shownStill.sha256} alt="" thumb className="aspect-video w-full" /> : <div className="aspect-video w-full bg-surface-2" />)}
                <p className="px-2 py-1 text-xs tabular-nums text-fg">
                  {fmt.time(hover.t)}
                  {shownStill && <span className="text-fg-muted"> · {t("stillAt", { time: fmt.time(shownStill.start) })}</span>}
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function Lane({ s, from, to }: { s: MediaStream; from: string; to: string }) {
  const q = useMediaHistogram(s.sid, from, to, BUCKET_S);
  const list = cells(q.data?.buckets ?? [], from, to, BUCKET_S);
  const expected = Math.max(1, BUCKET_S / s.segment_seconds);
  const still = isStill(s);
  return (
    <div data-sid={s.sid} className="flex h-6 items-end gap-px border-b border-line/60 last:border-b-0">
      {list.map((c) => (
        <span
          key={c.start}
          className={`block flex-1 rounded-t-[1px] ${c.files ? (still ? "bg-accent/70" : "bg-ok/70") : ""}`}
          style={{ height: c.files ? `${Math.max(20, Math.min(1, c.files / expected) * 100)}%` : 0 }}
        />
      ))}
    </div>
  );
}

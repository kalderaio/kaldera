import { useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { ChevronLeft, ChevronRight, Crosshair, Film } from "lucide-react";
import { useT } from "@kalderaio/app-sdk";
import { uniqueSegments, useMediaPages, useMediaStreams, type Segment } from "@kalderaio/sdk";
import { EmptyState, ErrorState, fieldClassXs, IconButton, Loading, useNow } from "@kalderaio/ui";
import { pickerMessages } from "../../../messages";
import { formatDuration, localTime } from "../../../shared/util";
import { galleryStreams, stillName } from "../cameras";
import type { DockContext } from "../context";
import { MediaClip, MediaImg } from "../media";
import { linkedRange, nearestIndex } from "../state";

const SPAN_MS = 10 * 60_000;
const RECENT_MS = 3600_000;

/** A camera's stills or clips around the picker's time (or the last hour): the nearest one large and marked. */
export function GalleryPanel({ ctx }: { ctx: DockContext }) {
  const t = useT(pickerMessages);
  const streams = useMediaStreams();
  const list = useMemo(() => galleryStreams(streams.data ?? []), [streams.data]);
  const stream = list.find((s) => s.sid === ctx.settings.dockStream) ?? list[0] ?? null;
  const now = useNow(60_000);
  const span = Math.max(SPAN_MS, (stream?.segment_seconds ?? 0) * 3000);
  const range = linkedRange(ctx.focus, ctx.follow, now, span, RECENT_MS);
  const pages = useMediaPages(stream ? [stream.sid] : [], new Date(range.from).toISOString(), new Date(range.to).toISOString(), 80);
  const frames = useMemo(() => {
    const all = uniqueSegments(pages.data?.pages ?? []);
    return range.linked ? [...all].reverse() : all;
  }, [pages.data, range.linked]);
  const near = range.linked && ctx.focus ? nearestIndex(frames, ctx.focus.at, (s) => Date.parse(s.start)) : -1;
  const [openKey, setOpenKey] = useState<string | null>(null);
  const keyOf = (f: Segment) => `${f.sid}/${f.sha256}`;
  const found = openKey ? frames.findIndex((f) => keyOf(f) === openKey) : -1;
  // The capture shown large: the one chosen, else the one nearest the picker's time, else the newest.
  const open = found >= 0 ? found : near >= 0 ? near : frames.length ? 0 : null;
  const nearRef = useRef<HTMLLIElement>(null);
  const focusAt = ctx.focus?.at;
  useEffect(() => {
    setOpenKey(null);
  }, [focusAt, stream?.sid]);
  useEffect(() => {
    nearRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [near, frames]);

  if (streams.isPending) return <Loading label={t("dockLoading")} />;
  if (streams.isError) return <ErrorState error={streams.error} onRetry={() => void streams.refetch()} />;
  if (!stream) return <EmptyState title={t("dockNoCameras")} description={t("dockNoCamerasBody")} />;

  const still = stream.kind === "image";
  const name = stillName(stream);
  const shown = open !== null ? frames[open] : undefined;
  return (
    <div className="flex h-full min-h-0 flex-col gap-[var(--d-gap-s)] p-[var(--d-pad)]">
      <div className="flex items-center gap-2">
        <select aria-label={t("dockCamera")} className={clsx(fieldClassXs, "flex-1")} value={stream.sid} onChange={(e) => ctx.setSettings({ dockStream: e.target.value })}>
          {list.map((s) => (
            <option key={s.sid} value={s.sid}>
              {s.station} · {stillName(s)}
            </option>
          ))}
        </select>
      </div>
      <p className="text-xs text-fg-muted">
        {range.linked && ctx.focus
          ? t(ctx.focus.event ? "dockAroundEvent" : "dockAroundWindow", { time: localTime(ctx.focus.at, ctx.timeZone) })
          : t("dockLastHour")}
        {" · "}
        {t("dockFrames", { count: frames.length })}
      </p>

      {shown && (
        <Viewer
          frame={shown}
          still={still}
          name={name}
          timeZone={ctx.timeZone}
          onStep={(d) => {
            const f = frames[Math.max(0, Math.min(frames.length - 1, open! + d))];
            if (f) setOpenKey(keyOf(f));
          }}
          canPrev={open! > 0}
          canNext={open! < frames.length - 1}
          offset={range.linked && ctx.focus ? Date.parse(shown.start) - ctx.focus.at : null}
          onJump={() => ctx.jumpTo(Date.parse(shown.start))}
        />
      )}

      {pages.isPending ? (
        <Loading label={t("dockLoading")} />
      ) : pages.isError ? (
        <ErrorState error={pages.error} onRetry={() => void pages.refetch()} />
      ) : frames.length === 0 ? (
        <p className="rounded-md border border-dashed border-line p-[var(--d-pad)] text-center text-sm text-fg-muted">{t("dockNoFrames")}</p>
      ) : (
        <ul className="-mx-1 grid min-h-0 flex-1 grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] content-start gap-1.5 overflow-y-auto p-1">
          {frames.map((f, i) => {
            const time = localTime(f.start, ctx.timeZone).slice(11);
            return (
              <li key={keyOf(f)} ref={i === near ? nearRef : undefined}>
                <button
                  type="button"
                  onClick={() => setOpenKey(keyOf(f))}
                  aria-label={t("dockOpenFrame", { time })}
                  aria-current={i === near ? "time" : undefined}
                  className={clsx("block w-full overflow-hidden rounded-md border text-start", i === near ? "border-accent ring-2 ring-accent" : i === open ? "border-fg ring-1 ring-fg" : "border-line hover:border-fg-subtle")}
                >
                  <span className="relative block aspect-video bg-black">
                    {still ? (
                      <MediaImg thumb sid={f.sid} sha256={f.sha256} alt="" className="size-full" />
                    ) : (
                      <span className="flex size-full items-center justify-center text-white/70">
                        <Film aria-hidden className="size-5" />
                      </span>
                    )}
                  </span>
                  <span className={clsx("block px-1 py-0.5 font-mono text-xs tabular-nums", i === near ? "bg-accent-soft font-semibold text-accent" : "text-fg-muted")}>{time}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function Viewer(p: { frame: Segment; still: boolean; name: string; timeZone: string; offset: number | null; onStep: (d: number) => void; canPrev: boolean; canNext: boolean; onJump: () => void }) {
  const t = useT(pickerMessages);
  const time = localTime(p.frame.start, p.timeZone);
  return (
    <figure
      className="shrink-0 overflow-hidden rounded-lg border border-line bg-black"
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" && p.canPrev) p.onStep(-1);
        else if (e.key === "ArrowRight" && p.canNext) p.onStep(1);
        else return;
        e.preventDefault();
      }}
    >
      {p.still ? (
        <MediaImg sid={p.frame.sid} sha256={p.frame.sha256} alt={t("dockStillOf", { name: p.name, time })} className="aspect-video w-full object-contain" />
      ) : (
        <MediaClip sid={p.frame.sid} sha256={p.frame.sha256} label={t("dockStillOf", { name: p.name, time })} className="aspect-video w-full" />
      )}
      <figcaption className="flex items-center gap-1 bg-surface px-1.5 py-1">
        <IconButton label={t("dockPrevFrame")} icon={ChevronLeft} disabled={!p.canPrev} onClick={() => p.onStep(-1)} />
        <span className="min-w-0 flex-1 truncate text-center font-mono text-xs tabular-nums text-fg">
          {time}
          {p.offset !== null && <span className="ms-1.5 text-fg-muted">{`${p.offset < 0 ? "−" : "+"}${formatDuration(Math.round(Math.abs(p.offset) / 1000))}`}</span>}
        </span>
        <IconButton label={t("dockNextFrame")} icon={ChevronRight} disabled={!p.canNext} onClick={() => p.onStep(1)} />
        <IconButton label={t("dockShowInSeismogram")} icon={Crosshair} onClick={p.onJump} />
      </figcaption>
    </figure>
  );
}

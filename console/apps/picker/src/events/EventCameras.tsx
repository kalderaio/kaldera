import { useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { BookmarkCheck, BookmarkPlus, ChevronLeft, ChevronRight, Film, Pin, Video } from "lucide-react";
import { useNotify, useT } from "@openkaldera/app-sdk";
import {
  CLIP_TONE, hasFiles, isActive, mediaUrl, uniqueSegments, useBuffers, useClipsBetween, useKeepClip, useMediaNear, useMediaPages, useMediaStreams, usePlatformPermissions, useRequestClip,
  type Clip, type MediaStream, type Segment,
} from "@openkaldera/sdk";
import { useNetwork } from "@openkaldera/registry";
import { Badge, Button, Card, CardHeader, ErrorState, IconButton, Loading } from "@openkaldera/ui";
import { zoneLabel } from "@openkaldera/wavecharts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { addEventFile, eventFilesKey, fetchBlob, useEventFiles, type CatalogEvent } from "../api";
import { pickerMessages } from "../messages";
import { galleryStreams, stillName } from "../picker/dock/cameras";
import { MediaClip, MediaImg } from "../picker/dock/media";
import { nearestIndex } from "../picker/dock/state";
import { localTime } from "../shared/util";
import { clipSpan, gettable, isSaved, offsetText, pictureSpan, volcanoStreams } from "./cameraTimes";

const READ = "live.recordings.read";
const REQUEST = "live.recordings.request";
const MANAGE = "live.recordings.manage";
const FIRST_CAMERAS = 6;
const MAX_FRAMES = 120;

const iso = (ms: number) => new Date(ms).toISOString();
const nameOf = (s: MediaStream) => `${s.station} · ${stillName(s)}`;

/** What the volcano's cameras took around the event. Nothing is shown for a volcano without cameras. */
export function EventCameras({ event, timeZone, title }: { event: CatalogEvent; timeZone: string; title: string }) {
  const t = useT(pickerMessages);
  const streams = useMediaStreams();
  const network = useNetwork();
  const start = Date.parse(event.time);
  const cams = useMemo(() => galleryStreams(volcanoStreams(streams.data ?? [], network.data?.sites, event.volcano)), [streams.data, network.data, event.volcano]);
  const [all, setAll] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  if (network.isPending || cams.length === 0) return null;

  const shown = all ? cams : cams.slice(0, FIRST_CAMERAS);
  return (
    <Card className="mb-4">
      <CardHeader title={t("evcTitle")} description={t("evcBody", { zone: zoneLabel(timeZone) })} />
      <div className="flex flex-col gap-4 p-4">
        <Pictures event={event} cams={shown} start={start} chosen={chosen} choose={setChosen} timeZone={timeZone} />
        {!all && cams.length > shown.length && (
          <Button variant="ghost" size="sm" onClick={() => setAll(true)}>
            {t("evcMore", { count: cams.length })}
          </Button>
        )}
        <Clips event={event} cams={cams} start={start} title={title} timeZone={timeZone} watch={(sid) => { setAll(true); setChosen(sid); }} />
      </div>
    </Card>
  );
}

/** Each camera's picture nearest the start of the event; the chosen camera's pictures under them. */
function Pictures(p: { event: CatalogEvent; cams: MediaStream[]; start: number; chosen: string | null; choose: (sid: string) => void; timeZone: string }) {
  const t = useT(pickerMessages);
  const spans = new Map(p.cams.map((c) => [c.sid, pictureSpan(p.start, p.event.duration_s, c)]));
  const near = useMediaNear(p.cams.map((c) => c.sid), iso(p.start), Math.max(...[...spans.values()].map((s) => (s.to - p.start) / 1000)));
  if (near.isPending) return <Loading />;
  if (near.isError) return <ErrorState error={near.error} onRetry={() => void near.refetch()} />;
  const nearest = (sid: string) => {
    const f = near.data.get(sid);
    const s = spans.get(sid)!;
    return f && Date.parse(f.start) >= s.from && Date.parse(f.start) < s.to ? f : null;
  };
  // Video without a file here is the clips list's business.
  const tiles = p.cams.filter((c) => c.kind === "image" || c.sid === p.chosen || nearest(c.sid));
  const cam = tiles.find((c) => c.sid === p.chosen) ?? tiles.find((c) => nearest(c.sid)) ?? tiles[0];
  if (!cam) return null;
  const span = spans.get(cam.sid)!;
  return (
    <>
      <div role="group" aria-label={t("evcCameras")} className="flex gap-2 overflow-x-auto p-0.5 sm:grid sm:grid-cols-3 lg:grid-cols-6">
        {tiles.map((c) => {
          const f = nearest(c.sid);
          return (
            <button
              key={c.sid}
              type="button"
              aria-pressed={c === cam}
              onClick={() => p.choose(c.sid)}
              className="w-40 shrink-0 overflow-hidden rounded-md border border-line bg-surface text-start sm:w-auto hover:border-fg-subtle aria-pressed:border-accent aria-pressed:ring-1 aria-pressed:ring-accent"
            >
              <span className="flex aspect-video items-center justify-center bg-surface-2 text-xs text-fg-muted">
                {!f ? t("evcNothing") : c.kind === "image" ? <MediaImg thumb sid={f.sid} sha256={f.sha256} alt="" className="size-full" /> : <Film aria-hidden className="size-6" />}
              </span>
              <span className="block px-2 py-1.5">
                <span className="block truncate text-xs font-medium text-fg" title={stillName(c)}>
                  {stillName(c)}
                </span>
                <span className="block text-xs tabular-nums text-fg-muted">{f ? `${c.station} · ${offsetText(Date.parse(f.start) - p.start)}` : c.station}</span>
              </span>
            </button>
          );
        })}
      </div>
      <Frames key={cam.sid} event={p.event} cam={cam} start={p.start} from={iso(span.from)} to={iso(span.to)} timeZone={p.timeZone} />
    </>
  );
}

function Frames({ event, cam, start, from, to, timeZone }: { event: CatalogEvent; cam: MediaStream; start: number; from: string; to: string; timeZone: string }) {
  const t = useT(pickerMessages);
  const pages = useMediaPages([cam.sid], from, to, MAX_FRAMES);
  const frames = useMemo(() => uniqueSegments(pages.data?.pages ?? []).reverse(), [pages.data]);
  const near = nearestIndex(frames, start, (f) => Date.parse(f.start));
  const [chosen, setChosen] = useState<string | null>(null);
  const strip = useRef<HTMLUListElement>(null);
  const found = frames.findIndex((f) => f.sha256 === chosen);
  const at = found >= 0 ? found : near;
  useEffect(() => {
    const ul = strip.current;
    const li = ul?.children[at] as HTMLElement | undefined;
    if (ul && li) ul.scrollLeft = li.offsetLeft - ul.offsetLeft - (ul.clientWidth - li.clientWidth) / 2;
  }, [at, frames.length]);

  if (pages.isPending) return <Loading />;
  if (pages.isError) return <ErrorState error={pages.error} onRetry={() => void pages.refetch()} />;
  const f = frames[at];
  if (!f) return <p className="rounded-md border border-dashed border-line p-4 text-center text-sm text-fg-muted">{t("evcNoFrames")}</p>;
  const still = cam.kind === "image";
  const step = (d: number) => setChosen(frames[at + d]?.sha256 ?? null);
  const label = t("dockStillOf", { name: nameOf(cam), time: localTime(f.start, timeZone) });
  return (
    <div className="flex flex-col gap-2">
      <figure
        className="overflow-hidden rounded-lg border border-line bg-black"
        onKeyDown={(e) => {
          if (e.target instanceof HTMLVideoElement) return;
          const d = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
          if (!d || !frames[at + d]) return;
          e.preventDefault();
          step(d);
        }}
      >
        <div className="h-[min(60vh,32rem)] max-sm:h-auto max-sm:aspect-video">
          {still ? <MediaImg sid={f.sid} sha256={f.sha256} alt={label} className="size-full !object-contain" /> : <MediaClip sid={f.sid} sha256={f.sha256} label={label} className="size-full" />}
        </div>
        <figcaption className="flex flex-wrap items-center gap-x-3 gap-y-1 bg-surface px-3 py-2">
          <span className="flex items-center gap-1">
            <IconButton label={t("dockPrevFrame")} icon={ChevronLeft} disabled={at === 0} onClick={() => step(-1)} />
            <IconButton label={t("dockNextFrame")} icon={ChevronRight} disabled={at === frames.length - 1} onClick={() => step(1)} />
          </span>
          <span className="min-w-0 grow basis-40 text-sm text-fg">
            {nameOf(cam)}
            <span className="block text-xs tabular-nums text-fg-muted">
              {localTime(f.start, timeZone)} · {offsetText(Date.parse(f.start) - start)}
            </span>
          </span>
          {still && <SaveButton event={event} cam={cam} frame={f} timeZone={timeZone} />}
        </figcaption>
      </figure>
      {pages.hasNextPage && <p className="text-xs text-fg-muted">{t("evcFirst", { count: frames.length })}</p>}
      {frames.length > 1 && (
        <ul ref={strip} aria-label={t("evcFrames", { name: nameOf(cam) })} className="flex gap-1.5 overflow-x-auto p-0.5 pb-1.5">
          {frames.map((x, i) => {
            const offset = offsetText(Date.parse(x.start) - start);
            return (
              <li key={x.sha256} className="w-24 shrink-0">
                <button
                  type="button"
                  aria-label={t("evcOpenFrame", { name: stillName(cam), offset })}
                  aria-current={i === at ? "true" : undefined}
                  onClick={() => setChosen(x.sha256)}
                  className={clsx("block w-full overflow-hidden rounded-md border", i === at ? "border-accent ring-1 ring-accent" : "border-line hover:border-fg-subtle")}
                >
                  <span className="flex aspect-video items-center justify-center bg-surface-2 text-fg-muted">
                    {still ? <MediaImg thumb sid={x.sid} sha256={x.sha256} alt="" className="size-full" /> : <Film aria-hidden className="size-5" />}
                  </span>
                  <span className={clsx("block py-0.5 text-center text-xs tabular-nums", i === near ? "font-semibold text-fg" : "text-fg-muted")}>{offset}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Puts a camera's picture with the event's files, where it stays when the camera's own copy is deleted. */
function SaveButton({ event, cam, frame, timeZone }: { event: CatalogEvent; cam: MediaStream; frame: Segment; timeZone: string }) {
  const t = useT(pickerMessages);
  const notify = useNotify();
  const qc = useQueryClient();
  const files = useEventFiles(event.id);
  const save = useMutation({
    mutationFn: async () => {
      const png = frame.format === "png";
      const time = localTime(frame.start, timeZone).replace(/[^\d]+/g, "-");
      return addEventFile(event.id, {
        body: await fetchBlob(mediaUrl(frame.sid, frame.sha256)),
        filename: `${cam.station}-${time}.${png ? "png" : "jpg"}`,
        contentType: png ? "image/png" : "image/jpeg",
        capturedAt: frame.start,
        camera: frame.sid,
      });
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: eventFilesKey(event.id) });
      notify({ type: "success", header: t("evcSavedDone") });
    },
    onError: (e) => notify({ type: "error", header: t("evcSaveFailed"), content: e.message }),
  });
  if (isSaved(files.data?.files ?? [], frame.sid, frame.start))
    return (
      <span className="inline-flex items-center gap-1.5 text-sm text-ok">
        <BookmarkCheck aria-hidden className="size-4" />
        {t("evcSaved")}
      </span>
    );
  if (!files.data?.can_add) return null;
  return (
    <Button size="sm" loading={save.isPending} onClick={() => save.mutate()}>
      <BookmarkPlus aria-hidden className="size-4" />
      {t("evcSave")}
    </Button>
  );
}

function Clips({ event, cams, start, title, timeZone, watch }: { event: CatalogEvent; cams: MediaStream[]; start: number; title: string; timeZone: string; watch: (sid: string) => void }) {
  const t = useT(pickerMessages);
  const notify = useNotify();
  const perms = usePlatformPermissions([READ, REQUEST, MANAGE]);
  const canRead = perms.can(READ);
  const window = clipSpan(start, event.duration_s);
  const videos = cams.filter((c) => c.kind === "video");
  const clips = useClipsBetween(event.time, iso(start + Math.max(1, event.duration_s) * 1000), canRead && videos.length > 0);
  const buffers = useBuffers(canRead && perms.can(REQUEST) && videos.length > 0);
  const keep = useKeepClip();
  const request = useRequestClip();
  if (!canRead || videos.length === 0 || !clips.data) return null;

  const byId = new Map(videos.map((v) => [v.sid, v]));
  const mine = clips.data.filter((c) => byId.has(c.sid));
  const offered = perms.can(REQUEST) ? gettable(buffers.data?.stations ?? [], mine, [...byId.keys()], start) : [];
  const label = (sid: string) => nameOf(byId.get(sid)!);
  const setKeep = (c: Clip) => keep.mutate({ id: c.id, keep: !c.keep }, { onError: (e) => notify({ type: "error", header: t("evcKeepFailed"), content: e.message }) });
  return (
    <section aria-label={t("evcClips")} className="border-t border-line pt-3">
      <h3 className="text-sm font-semibold text-fg">{t("evcClips")}</h3>
      <p className="text-xs text-fg-muted">{mine.length ? t("evcKeepHint") : t("evcClipsNone")}</p>
      {mine.length > 0 && (
        <ul className="mt-2 divide-y divide-line">
          {mine.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2">
              <span className="min-w-0 grow basis-56 text-sm text-fg">
                {label(c.sid)}
                <span className="block text-xs tabular-nums text-fg-muted">
                  {localTime(c.from, timeZone)} – {localTime(c.to, timeZone).slice(11)}
                </span>
              </span>
              <span title={c.detail || undefined}>
                <Badge tone={CLIP_TONE[c.state]}>{t(`evcClip_${c.state}`)}</Badge>
              </span>
              {hasFiles(c.state) && (
                <Button size="sm" variant="ghost" aria-label={t("evcWatchOf", { name: label(c.sid) })} onClick={() => watch(c.sid)}>
                  {t("evcWatch")}
                </Button>
              )}
              {(hasFiles(c.state) || isActive(c.state)) &&
                (perms.can(MANAGE) ? (
                  <Button size="sm" aria-pressed={c.keep} aria-label={t("evcKeepOf", { name: label(c.sid) })} disabled={keep.isPending} onClick={() => setKeep(c)}>
                    <Pin aria-hidden className={clsx("size-4", c.keep && "fill-current")} />
                    {t(c.keep ? "evcKept" : "evcKeep")}
                  </Button>
                ) : (
                  c.keep && <span className="text-xs text-fg-muted">{t("evcKept")}</span>
                ))}
            </li>
          ))}
        </ul>
      )}
      {offered.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {offered.map((sid) => (
            <Button
              key={sid}
              size="sm"
              disabled={request.isPending}
              onClick={() =>
                request.mutate(
                  { sid, from: iso(window.from), to: iso(window.to), keep: perms.can(MANAGE), note: title },
                  { onSuccess: () => notify({ type: "success", header: t("evcGetDone") }), onError: (e) => notify({ type: "error", header: t("evcGetFailed"), content: e.message }) },
                )
              }
            >
              <Video aria-hidden className="size-4" />
              {t("evcGet", { name: label(sid) })}
            </Button>
          ))}
          <span className="text-xs text-fg-muted">{t("evcGetHint")}</span>
        </div>
      )}
    </section>
  );
}

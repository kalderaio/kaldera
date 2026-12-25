import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { Camera, ChevronLeft, ChevronRight, Images, Loader2, Maximize, Minimize, PictureInPicture2, Play, Radio, RotateCcw, ShieldOff, Square, VideoOff } from "lucide-react";
import { downloadSegment, useMediaNear, type LiveTransport, type MediaStream, type Segment } from "@openkaldera/sdk";
import { ageText, Button, buttonClass, IconButton, StatusBadge } from "@openkaldera/ui";
import { camStatus, type Cam } from "../cams";
import { cameraName, isStill } from "../model";
import { useFullscreen, useOnScreen } from "../shared/hooks";
import { MediaImage, MediaVideo } from "../shared/MediaImage";
import { useAppPath } from "../shared/ViewSwitch";
import { fmt, useCamerasT } from "../text";
import { LiveVideo, type Still } from "./LiveVideo";
import { useStreamT } from "./streamMessages";
import { latencyMs, pipSupported, snapshot, togglePip, type LiveStatus } from "./useLivePicture";

export type StageHandle = { fullscreen: () => void; playPause: () => void; snapshot: () => void; pip: () => void };

type Props = {
  cam: Cam;
  live: Cam | undefined;
  src: MediaStream | undefined;
  at: number | null;
  now: number;
  relayDown: boolean;
  /** The live feed's newest archived still, shown until the video plays. */
  still?: Still | null;
  prefer?: LiveTransport;
  hrefs: { gallery: string };
  onLive: () => void;
  onStep: (ms: number) => void;
  timeline: ReactNode;
};

/** The chosen camera as large as the space allows (its aspect kept), its bar above and the day's recordings below. */
export const Stage = forwardRef<StageHandle, Props>(function Stage({ cam, live, src, at, now, relayDown, still, prefer, hrefs, onLive, onStep, timeline }, ref) {
  const t = useCamerasT();
  const ts = useStreamT();
  const path = useAppPath();
  const root = useRef<HTMLElement>(null);
  const fs = useFullscreen(root);
  const onScreen = useOnScreen(root);
  const [wanted, setWanted] = useState(true);
  const feed = at === null && cam.kind === "live" ? cam.feed : undefined;
  const playOn = !!feed && wanted && onScreen && !relayDown;
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [liveStatus, setLiveStatus] = useState<LiveStatus | null>(null);
  useEffect(() => setLiveStatus(null), [feed?.id]);
  const pic = { state: liveStatus?.state ?? (playOn ? "connecting" : "idle"), picture: !!liveStatus?.picture, stats: liveStatus?.stats ?? null, retry: () => liveStatus?.retry() };
  const clip = useRef<HTMLDivElement>(null);
  const iso = at === null ? null : new Date(at).toISOString();
  const near = useMediaNear(at !== null && src ? [src.sid] : [], iso, Math.max(3600, (src?.segment_seconds ?? 60) * 4));
  const frame: Segment | null | undefined = src ? near.data?.get(src.sid) : undefined;
  const newest = cam.stream?.latest ?? null;

  const takeSnapshot = () => {
    if (feed) snapshot(videoRef.current, feed.id);
    else if (at !== null && frame) void downloadSegment(frame);
    else if (cam.stream && newest) void downloadSegment({ sid: cam.stream.sid, sha256: newest.sha256, start: newest.start, format: cam.stream.format });
  };
  useImperativeHandle(ref, () => ({
    fullscreen: fs.toggle,
    playPause: () => {
      if (feed) setWanted((w) => !w);
      const v = clip.current?.querySelector("video");
      if (v) void (v.paused ? v.play().catch(() => undefined) : v.pause());
    },
    snapshot: takeSnapshot,
    pip: () => feed && togglePip(videoRef.current),
  }));

  const status = camStatus(cam, now, relayDown);
  const latency = latencyMs(pic.stats);
  const playing = !!feed && pic.state === "playing" && pic.picture;
  let stateText: string;
  if (at !== null) stateText = t("recordedAt", { camera: src ? cameraName(src) : cam.name, time: fmt.time(frame ? frame.start : at) });
  else if (feed) {
    stateText =
      relayDown ? t("status_offline")
      : !wanted ? t("liveStopped")
      : playing ? [t("status_live"), liveStatus?.transport === "hls" ? ts("viaHlsLong") : null, latency !== null ? t("latency", { ms: latency }) : null, pic.stats?.width ? `${pic.stats.width}×${pic.stats.height}` : null].filter(Boolean).join(" · ")
      : pic.state === "queued" ? ts("queued")
      : pic.state === "denied" ? t("liveDenied")
      : pic.state === "failed" ? t("liveFailed")
      : t("liveConnecting");
  } else stateText = [t(`status_${status.label}`), status.at ? ageText(Math.max(0, (now - Date.parse(status.at)) / 1000), status.status === "unknown" ? "ok" : status.status) : null].filter(Boolean).join(" · ");
  const tone = at !== null ? "unknown" : feed ? (playing ? "ok" : relayDown || pic.state === "failed" || pic.state === "denied" ? "stopped" : "unknown") : status.status;

  const step = (dir: 1 | -1) => src && at !== null && onStep((frame ? Date.parse(frame.start) : at) + dir * src.segment_seconds * 1000);
  return (
    <section ref={root} aria-label={cam.name} className="flex min-w-0 flex-1 flex-col bg-canvas">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-surface px-3 py-1.5">
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold text-fg">{cam.name}</h2>
          <p className="truncate text-xs text-fg-muted">{cam.place}</p>
        </div>
        <StatusBadge status={tone}>
          {stateText}
        </StatusBadge>
        <span role="status" className="sr-only">
          {stateText.split(" · ")[0]}
        </span>
        <div className="ms-auto flex flex-wrap items-center gap-1">
          {at !== null && (
            <>
              <IconButton icon={ChevronLeft} label={t("older")} onClick={() => step(-1)} />
              <IconButton icon={ChevronRight} label={t("newer")} disabled={at + (src?.segment_seconds ?? 0) * 1000 > now} onClick={() => step(1)} />
              <Button size="sm" variant="primary" onClick={onLive}>
                <Radio aria-hidden className="size-4" />
                {t("backToLive")}
              </Button>
            </>
          )}
          {feed && <IconButton icon={wanted ? Square : Play} label={wanted ? t("liveStop") : t("liveWatch")} onClick={() => setWanted(!wanted)} />}
          <IconButton icon={Camera} label={t("snapshot")} onClick={takeSnapshot} disabled={feed ? !playing : at !== null ? !frame : !newest} />
          {feed && pipSupported() && <IconButton icon={PictureInPicture2} label={t("pictureInPicture")} disabled={!playing} onClick={() => togglePip(videoRef.current)} />}
          <Link to={path(hrefs.gallery)} className={buttonClass("ghost", "sm", true)} aria-label={t("openInGallery")} title={t("openInGallery")}>
            <Images aria-hidden className="size-4" />
          </Link>
          {fs.supported && <IconButton icon={fs.on ? Minimize : Maximize} label={fs.on ? t("exitFullscreen") : t("fullscreen")} onClick={fs.toggle} />}
        </div>
      </div>
      <div ref={clip} className="relative min-h-0 flex-1 bg-black max-lg:aspect-video max-lg:flex-none">
        {feed ? (
          <>
            <LiveVideo
              key={feed.id}
              feed={feed}
              quality="main"
              on={playOn}
              prefer={prefer}
              still={still}
              now={now}
              label={t("liveVideoOf", { camera: cam.name })}
              videoRef={videoRef}
              onStatus={setLiveStatus}
            />
            {!playing && (
              <Overlay state={relayDown ? "failed" : wanted ? pic.state : "idle"} waiting={pic.state === "playing"} over={!!still} onPlay={() => setWanted(true)} onRetry={pic.retry} />
            )}
          </>
        ) : at !== null ? (
          !src ? null : frame === undefined ? (
            <Centered>
              <Loader2 aria-hidden className="size-6 animate-spin motion-reduce:animate-none" />
            </Centered>
          ) : frame === null ? (
            <Centered>{t("nothingNear")}</Centered>
          ) : isStill(src) ? (
            <MediaImage sid={frame.sid} sha256={frame.sha256} alt={t("stillOfAt", { camera: cam.name, time: fmt.dateTime(frame.start) })} className="size-full" />
          ) : (
            <MediaVideo sid={frame.sid} sha256={frame.sha256} label={t("clipOfAt", { camera: cam.name, time: fmt.dateTime(frame.start) })} autoPlay className="size-full" />
          )
        ) : newest && cam.stream ? (
          isStill(cam.stream) ? (
            <MediaImage sid={cam.stream.sid} sha256={newest.sha256} alt={t("latestFrameOf", { camera: cam.name })} className="size-full" />
          ) : (
            <MediaVideo sid={cam.stream.sid} sha256={newest.sha256} label={t("latestClipOf", { camera: cam.name })} className="size-full" />
          )
        ) : (
          <Centered>{t("nothingYet")}</Centered>
        )}
        {at !== null && frame && (
          <span className="absolute start-2 top-2 rounded bg-black/70 px-1.5 py-0.5 text-xs tabular-nums text-white">{fmt.dateTime(frame.start)}</span>
        )}
        {at === null && !feed && live && (
          <Link to={path(`live?cam=${encodeURIComponent(live.key)}`)} className="absolute end-2 top-2 inline-flex items-center gap-1.5 rounded bg-black/70 px-2 py-1 text-xs font-medium text-white hover:bg-black/85 focus-visible:outline-2 focus-visible:outline-accent">
            <Radio aria-hidden className="size-3.5" />
            {t("watchLiveFeed", { name: live.name })}
          </Link>
        )}
      </div>
      {timeline}
    </section>
  );
});

function Centered({ children }: { children: ReactNode }) {
  return <div className="absolute inset-0 z-[2] flex flex-col items-center justify-center gap-3 bg-black/40 p-4 text-center text-sm text-white">{children}</div>;
}

function Overlay({ state, waiting, over, onPlay, onRetry }: { state: string; waiting: boolean; over: boolean; onPlay: () => void; onRetry: () => void }) {
  const t = useCamerasT();
  const ts = useStreamT();
  // Over a still, connecting is a quiet chip so the picture stays in view.
  if (over && (state === "connecting" || state === "queued" || waiting))
    return (
      <span className="absolute end-2 top-2 z-[2] inline-flex items-center gap-1.5 rounded bg-black/70 px-2 py-1 text-xs text-white">
        <Loader2 aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />
        {state === "queued" ? ts("queued") : ts("connectingShort")}
      </span>
    );
  if (state === "idle")
    return (
      <Centered>
        <Button variant="primary" onClick={onPlay}>
          <Play aria-hidden className="size-4" />
          {t("liveWatch")}
        </Button>
      </Centered>
    );
  return (
    <Centered>
      {(state === "connecting" || waiting) && <Loader2 aria-hidden className="size-6 animate-spin motion-reduce:animate-none" />}
      {state === "denied" && <ShieldOff aria-hidden className="size-6" />}
      {state === "failed" && <VideoOff aria-hidden className="size-6" />}
      <span>{state === "denied" ? t("liveDenied") : state === "failed" ? t("liveFailed") : state === "queued" ? ts("queued") : waiting ? t("liveWaitingPicture") : t("liveConnecting")}</span>
      {state === "failed" && (
        <Button size="sm" onClick={onRetry}>
          <RotateCcw aria-hidden className="size-4" />
          {t("liveRetry")}
        </Button>
      )}
    </Centered>
  );
}

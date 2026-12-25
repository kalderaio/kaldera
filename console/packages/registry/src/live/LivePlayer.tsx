import { useEffect, useRef, useState } from "react";
import { Loader2, Play, RotateCcw, ShieldOff, Square, VideoOff } from "lucide-react";
import { useT } from "@openkaldera/i18n";
import { useWhep, type LiveFeed } from "@openkaldera/sdk";
import { Button, IconButton } from "@openkaldera/ui";
import { registryMessages } from "../messages";

const PICTURE_TIMEOUT_MS = 12_000;

/** Connects only when asked: watching an idle camera makes the relay pull it over the place's link. */
export function LivePlayer({ feed, autoPlay = false, className = "" }: { feed: Pick<LiveFeed, "path" | "label">; autoPlay?: boolean; className?: string }) {
  const t = useT(registryMessages);
  const [on, setOn] = useState(autoPlay);
  const { stream, state, retry } = useWhep(feed.path, on);
  const video = useRef<HTMLVideoElement>(null);
  const [picture, setPicture] = useState(false);
  useEffect(() => {
    if (video.current) video.current.srcObject = stream;
    setPicture(false);
  }, [stream]);
  // A connected session can still send no picture (camera starting, key frame lost): retry rather than show black.
  const waiting = on && state === "playing" && !picture;
  useEffect(() => {
    if (!waiting) return;
    const id = setTimeout(retry, PICTURE_TIMEOUT_MS);
    return () => clearTimeout(id);
  }, [waiting, retry]);

  return (
    <div className={`relative aspect-video overflow-hidden bg-black ${className}`}>
      <video
        ref={video}
        autoPlay
        muted
        playsInline
        onLoadedData={() => setPicture(true)}
        aria-label={t("livePlayerLabel", { name: feed.label })}
        className={`size-full object-contain ${picture ? "" : "invisible"}`}
      />
      {!on && (
        <div className="absolute inset-0 flex items-center justify-center">
          <Button variant="primary" onClick={() => setOn(true)}>
            <Play aria-hidden className="size-4" />
            {t("liveWatch")}
          </Button>
        </div>
      )}
      {on && (state !== "playing" || !picture) && (
        <div role="status" className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-4 text-center text-sm text-white/85">
          {(state === "connecting" || waiting) && <Loader2 aria-hidden className="size-6 animate-spin motion-reduce:animate-none" />}
          {state === "denied" && <ShieldOff aria-hidden className="size-6" />}
          {state === "failed" && <VideoOff aria-hidden className="size-6" />}
          <span>{state === "denied" ? t("liveDenied") : state === "failed" ? t("liveFailed") : waiting ? t("liveWaitingPicture") : t("liveConnecting")}</span>
          {state === "failed" && (
            <Button size="sm" onClick={retry}>
              <RotateCcw aria-hidden className="size-4" />
              {t("liveRetry")}
            </Button>
          )}
        </div>
      )}
      {on && (
        <div className="absolute end-2 top-2 flex items-center gap-2">
          {state === "playing" && picture && (
            <span className="flex items-center gap-1.5 rounded bg-black/70 px-1.5 py-0.5 text-xs font-semibold text-white">
              <span aria-hidden className="size-2 rounded-full bg-bad motion-safe:animate-pulse" />
              {t("liveBadge")}
            </span>
          )}
          <IconButton variant="secondary" icon={Square} label={t("liveStop")} onClick={() => setOn(false)} />
        </div>
      )}
    </div>
  );
}

export function useLiveStateText(): (feed: Pick<LiveFeed, "state">) => string {
  const t = useT(registryMessages);
  return (feed) => (!feed.state ? t("liveRelayDown") : feed.state.ready ? t("liveStreaming", { count: feed.state.viewers }) : t("liveStandby"));
}

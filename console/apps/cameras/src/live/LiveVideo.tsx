import { useEffect, useRef, useState, type MutableRefObject } from "react";
import type { LiveFeed, LiveTransport } from "@openkaldera/sdk";
import { ageText } from "@openkaldera/ui";
import { MediaImage } from "../shared/MediaImage";
import { fmt } from "../text";
import { useStreamT } from "./streamMessages";
import { streamOf, useLivePlayer, type LiveStatus, type Quality } from "./useLivePicture";

export type Still = { sid: string; sha256: string; start: string };

type Props = {
  feed: LiveFeed;
  quality: Quality;
  on: boolean;
  prefer?: LiveTransport;
  /** The newest archived still, shown at once and faded out on the first live frame. */
  still?: Still | null;
  thumb?: boolean;
  /** The still's time and age over it; off where the view shows them already. */
  ageBadge?: boolean;
  now: number;
  /** Accessible name of the video; without it the video is decorative (a tile's button names it). */
  label?: string;
  videoRef?: MutableRefObject<HTMLVideoElement | null>;
  onStatus?: (s: LiveStatus) => void;
};

/**
 * A live feed over its newest still. Switching between the main and sub stream keeps the old picture until the
 * new stream has a frame, so there is no black gap.
 */
export function LiveVideo({ feed, quality, on, prefer, still, thumb = false, ageBadge = true, now, label, videoRef, onStatus }: Props) {
  const t = useStreamT();
  const want = streamOf(feed, quality).stream;
  const [layers, setLayers] = useState<Quality[]>([want]);
  const [shown, setShown] = useState<Partial<Record<Quality, boolean>>>({});
  useEffect(() => setLayers((ls) => (ls[ls.length - 1] === want ? ls : [...ls.filter((l) => l !== want), want])), [want]);
  const top = layers[layers.length - 1]!;
  useEffect(() => {
    if (shown[top] && layers.length > 1) setLayers([top]);
  }, [shown, top, layers.length]);
  const picture = on && layers.some((l) => shown[l]);

  return (
    <>
      {still && (
        <>
          <MediaImage
            sid={still.sid}
            sha256={still.sha256}
            alt={label ? t("stillOf", { camera: feed.label }) : ""}
            thumb={thumb}
            className={`absolute inset-0 size-full transition-opacity duration-500 motion-reduce:transition-none ${picture ? "opacity-0" : ""}`}
          />
          {!picture && ageBadge && (
            <span className="pointer-events-none absolute start-2 top-2 rounded bg-black/70 px-1.5 py-0.5 text-xs tabular-nums text-white">
              {t("stillAge", { time: fmt.hour(Date.parse(still.start)), age: ageText(Math.max(0, (now - Date.parse(still.start)) / 1000), "ok") })}
            </span>
          )}
        </>
      )}
      {layers.map((q) => (
        <Layer
          key={q}
          feed={feed}
          quality={q}
          on={on}
          prefer={prefer}
          top={q === top}
          label={label}
          videoRef={q === top ? videoRef : undefined}
          onStatus={q === top ? onStatus : undefined}
          onShown={(v) => setShown((s) => (s[q] === v ? s : { ...s, [q]: v }))}
        />
      ))}
    </>
  );
}

function Layer({
  feed,
  quality,
  on,
  prefer,
  top,
  label,
  videoRef,
  onStatus,
  onShown,
}: {
  feed: LiveFeed;
  quality: Quality;
  on: boolean;
  prefer?: LiveTransport;
  top: boolean;
  label?: string;
  videoRef?: MutableRefObject<HTMLVideoElement | null>;
  onStatus?: (s: LiveStatus) => void;
  onShown: (v: boolean) => void;
}) {
  const player = useLivePlayer(feed, quality, on, prefer);
  const { status } = player;
  const report = useRef({ onStatus, onShown });
  report.current = { onStatus, onShown };
  useEffect(() => report.current.onShown(status.picture), [status.picture]);
  useEffect(() => report.current.onStatus?.(status), [status.state, status.picture, status.stats, status.transport, status.reused, top]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (videoRef) videoRef.current = player.video;
  }, [videoRef, player.video]);
  return (
    <video
      ref={player.ref}
      autoPlay
      muted
      playsInline
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={`absolute inset-0 size-full object-contain transition-opacity duration-300 motion-reduce:transition-none ${status.picture ? "" : "opacity-0"} ${top ? "z-[1]" : ""}`}
    />
  );
}

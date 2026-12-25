import { useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { ImageOff } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { mediaUrl, useMediaObjectUrl, useWhep, type WhepState } from "@openkaldera/sdk";
import { pickerMessages } from "../../messages";

export function MediaImg({ sid, sha256, alt, thumb = false, className }: { sid: string; sha256: string; alt: string; thumb?: boolean; className?: string }) {
  const t = useT(pickerMessages);
  const { src, failed } = useMediaObjectUrl(mediaUrl(sid, sha256, { thumb }));
  if (failed && !src)
    return (
      <div role="img" aria-label={t("dockFrameFailed")} className={clsx("flex items-center justify-center bg-surface-2 text-fg-subtle", className)}>
        <ImageOff aria-hidden className="size-5" />
      </div>
    );
  if (!src) return <div aria-hidden className={clsx("animate-pulse bg-surface-2 motion-reduce:animate-none", className)} />;
  return <img src={src} alt={alt} className={clsx("bg-black object-cover", className)} />;
}

export function MediaClip({ sid, sha256, label, className }: { sid: string; sha256: string; label: string; className?: string }) {
  const t = useT(pickerMessages);
  const { src, failed } = useMediaObjectUrl(mediaUrl(sid, sha256));
  if (failed && !src) return <p className="p-4 text-sm text-bad">{t("dockFrameFailed")}</p>;
  if (!src) return <div aria-hidden className={clsx("animate-pulse bg-surface-2 motion-reduce:animate-none", className)} />;
  return <video key={src} src={src} aria-label={label} controls muted playsInline className={clsx("bg-black", className)} />;
}

const PICTURE_TIMEOUT_MS = 12_000;

/** A WebRTC picture while `on`; a session that connects but shows nothing is retried. */
export function useLiveVideo(path: string, on: boolean): { video: React.RefObject<HTMLVideoElement | null>; state: WhepState; picture: boolean; retry: () => void } {
  const { stream, state, retry } = useWhep(path, on);
  const video = useRef<HTMLVideoElement>(null);
  const [picture, setPicture] = useState(false);
  useEffect(() => {
    const v = video.current;
    setPicture(false);
    if (!v) return;
    v.srcObject = stream;
    if (!stream) return;
    const shown = () => setPicture(true);
    v.addEventListener("loadeddata", shown);
    return () => v.removeEventListener("loadeddata", shown);
  }, [stream]);
  const waiting = on && state === "playing" && !picture;
  useEffect(() => {
    if (!waiting) return;
    const id = setTimeout(retry, PICTURE_TIMEOUT_MS);
    return () => clearTimeout(id);
  }, [waiting, retry]);
  return { video, state, picture, retry };
}

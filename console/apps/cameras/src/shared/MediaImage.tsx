import { ImageOff } from "lucide-react";
import { mediaUrl, useMediaObjectUrl } from "@openkaldera/sdk";
import { useCamerasT } from "../text";

export function MediaImage({ sid, sha256, alt, thumb = false, className = "" }: { sid: string; sha256: string; alt: string; thumb?: boolean; className?: string }) {
  const t = useCamerasT();
  const { src, failed } = useMediaObjectUrl(mediaUrl(sid, sha256, { thumb }));
  if (failed && !src)
    return (
      <div role="img" aria-label={t("frameFailed")} className={`flex items-center justify-center bg-surface-2 text-fg-muted ${className}`}>
        <ImageOff aria-hidden className="size-6" />
      </div>
    );
  if (!src) return <div aria-hidden className={`animate-pulse bg-surface-2 motion-reduce:animate-none ${className}`} />;
  return <img src={src} alt={alt} className={`bg-black object-contain ${className}`} />;
}

export function MediaVideo({ sid, sha256, label, autoPlay = false, className = "" }: { sid: string; sha256: string; label: string; autoPlay?: boolean; className?: string }) {
  const t = useCamerasT();
  const { src, failed } = useMediaObjectUrl(mediaUrl(sid, sha256));
  if (failed && !src) return <p className="p-6 text-sm text-bad">{t("clipFailed")}</p>;
  if (!src) return <div aria-hidden className={`animate-pulse bg-surface-2 motion-reduce:animate-none ${className}`} />;
  return <video key={src} src={src} aria-label={label} controls autoPlay={autoPlay} muted playsInline className={`bg-black ${className}`} />;
}

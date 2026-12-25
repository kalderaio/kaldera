import { useEffect, useState } from "react";
import { Link } from "react-router";
import { CalendarDays, ChevronLeft, ChevronRight, Clock, Download, Pause, Play } from "lucide-react";
import { downloadSegment, segmentFileName, type MediaStream, type Segment } from "@openkaldera/sdk";
import { Button, buttonClass, Dialog } from "@openkaldera/ui";
import { cameraName, localDay } from "../model";
import { fmt, useCamerasT } from "../text";
import { MediaImage, MediaVideo } from "./MediaImage";
import { useAppPath } from "./ViewSwitch";

const PLAY_MS = 500;

/** Items are newest first, so "older" moves right through the list. */
export function Viewer({
  items,
  index,
  cameras,
  onIndex,
  onClose,
  onNeedOlder,
  onMoment,
}: {
  items: Segment[];
  index: number;
  cameras: Map<string, MediaStream>;
  onIndex: (i: number) => void;
  onClose: () => void;
  onNeedOlder?: () => void;
  /** Shows every camera around this file's time. */
  onMoment?: (at: string) => void;
}) {
  const t = useCamerasT();
  const path = useAppPath();
  const [playing, setPlaying] = useState(false);
  const s = items[index];
  const cam = s ? cameras.get(s.sid) : undefined;
  const still = s?.format !== "mp4";
  const newer = () => index > 0 && onIndex(index - 1);
  const older = () => index < items.length - 1 && onIndex(index + 1);

  useEffect(() => {
    if (index >= items.length - 3) onNeedOlder?.();
  }, [index, items.length, onNeedOlder]);

  useEffect(() => {
    if (!playing) return;
    if (index === 0) {
      setPlaying(false);
      return;
    }
    const id = setTimeout(() => onIndex(index - 1), PLAY_MS);
    return () => clearTimeout(id);
  }, [playing, index, onIndex]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest("video, input, textarea, select")) return;
      if (e.key === "ArrowLeft") older();
      else if (e.key === "ArrowRight") newer();
      else if (e.key === " " && still && !(e.target as HTMLElement | null)?.closest("button, a")) {
        e.preventDefault();
        setPlaying((p) => !p);
      } else return;
      if (e.key !== " ") setPlaying(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  if (!s) return null;
  const name = cam ? cameraName(cam) : s.sid;
  const title = `${name} · ${fmt.dateTime(s.start)}`;
  const day = localDay(Date.parse(s.start));
  return (
    <Dialog
      open
      size="xl"
      title={title}
      description={t("viewerPosition", { n: index + 1, total: items.length, size: fmt.bytes(s.size) })}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={older} disabled={index >= items.length - 1}>
            <ChevronLeft aria-hidden className="size-4" />
            {t("older")}
          </Button>
          {still && (
            <Button onClick={() => setPlaying((p) => !p)} disabled={index === 0 && !playing}>
              {playing ? <Pause aria-hidden className="size-4" /> : <Play aria-hidden className="size-4" />}
              {playing ? t("pause") : t("playForward")}
            </Button>
          )}
          <Button variant="ghost" onClick={newer} disabled={index === 0}>
            {t("newer")}
            <ChevronRight aria-hidden className="size-4" />
          </Button>
          <span className="flex-1" />
          {onMoment && (
            <Button onClick={() => onMoment(s.start)}>
              <Clock aria-hidden className="size-4" />
              {t("momentAll")}
            </Button>
          )}
          <Button onClick={() => void downloadSegment(s)}>
            <Download aria-hidden className="size-4" />
            {t("download")}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_14rem]">
        <div className="overflow-hidden rounded-lg bg-black">
          {still ? (
            <MediaImage sid={s.sid} sha256={s.sha256} alt={title} className="aspect-video w-full" />
          ) : (
            <MediaVideo sid={s.sid} sha256={s.sha256} label={title} autoPlay className="aspect-video w-full" />
          )}
        </div>
        <dl className="grid content-start gap-x-3 gap-y-2 text-sm max-lg:grid-cols-2">
          <Meta label={t("metaCamera")}>{name}</Meta>
          <Meta label={t("metaStation")}>{cam?.station ?? "–"}</Meta>
          <Meta label={t("metaTime")}>{fmt.dateTime(s.start)}</Meta>
          {s.received_at && <Meta label={t("metaReceived")}>{fmt.dateTime(s.received_at)}</Meta>}
          <Meta label={t("metaFormat")}>
            {s.format.toUpperCase()} · {fmt.bytes(s.size)}
          </Meta>
          <Meta label={t("metaFile")}>
            <span className="break-all font-mono text-xs">{segmentFileName(s)}</span>
          </Meta>
          <div className="max-lg:col-span-2">
            <Link to={path(`camera/${encodeURIComponent(s.sid)}?day=${day}`)} className={buttonClass("ghost", "sm")}>
              <CalendarDays aria-hidden className="size-4" />
              {t("openDay")}
            </Link>
          </div>
        </dl>
      </div>
    </Dialog>
  );
}

function Meta({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-fg-muted">{label}</dt>
      <dd className="text-fg">{children}</dd>
    </div>
  );
}

import { useMemo } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { ChevronLeft, ChevronRight, MonitorPlay } from "lucide-react";
import { useDisplayZone } from "@openkaldera/app-sdk";
import { useMediaStreams, type MediaStream } from "@openkaldera/sdk";
import { ageText, buttonClass, Container, EmptyState, ErrorState, IconButton, inputClass, Loading, PageHeader, StatTile, StatusBadge, useNow } from "@openkaldera/ui";
import { addDays, ageOf, cameraName, cameraState, dayWindow, firstHour, isStill, localDay } from "../model";
import { liveHref } from "../links";
import { FrameGrid } from "../shared/FrameGrid";
import { useAppPath } from "../shared/ViewSwitch";
import { MediaImage, MediaVideo } from "../shared/MediaImage";
import { fmt, useCamerasT } from "../text";
import { DayStrip } from "./DayStrip";

export function CameraPage() {
  const t = useCamerasT();
  const { sid = "" } = useParams();
  const q = useMediaStreams();
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const s = q.data.find((x) => x.sid === sid);
  if (!s) return <EmptyState title={t("cameraNotFound")} description={sid} />;
  return <Camera s={s} />;
}

function Camera({ s }: { s: MediaStream }) {
  const t = useCamerasT();
  const now = useNow(15_000);
  const [params, setParams] = useSearchParams();
  const zone = useDisplayZone();
  const today = localDay(now);
  const day = params.get("day") ?? today;
  const hourParam = params.get("hour");
  const hour = hourParam === null ? null : Number(hourParam);
  const set = (next: { day?: string; hour?: number | null }) => {
    const p = new URLSearchParams(params);
    if (next.day !== undefined) {
      p.set("day", next.day);
      p.delete("hour");
    }
    if (next.hour !== undefined) {
      if (next.hour === null) p.delete("hour");
      else p.set("hour", String(next.hour));
    }
    setParams(p, { replace: true });
  };
  const shift = (days: number) => set({ day: addDays(day, days) });
  const window = useMemo(() => {
    const w = dayWindow(day);
    if (hour === null) return w;
    const from = firstHour(day) + hour * 3600_000;
    return { from: new Date(from).toISOString(), to: new Date(from + 3600_000).toISOString() };
  }, [day, hour, zone]);
  const status = cameraState(s, now);
  const name = cameraName(s);
  const still = isStill(s);
  const perDay = s.bytes_24h;
  const path = useAppPath();

  return (
    <>
      <PageHeader
        title={name}
        description={`${s.station} · ${s.sid} · ${still ? t("stillEvery", { every: fmt.every(s.segment_seconds) }) : t("clipEvery", { every: fmt.every(s.segment_seconds) })}`}
        actions={
          <Link to={path(liveHref(s.sid))} className={buttonClass("secondary")}>
            <MonitorPlay aria-hidden className="size-4" />
            {t("navLive")}
          </Link>
        }
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Container
          title={still ? t("latestFrame") : t("latestClip")}
          description={s.latest ? fmt.dateTime(s.latest.start) : t("nothingYet")}
          actions={
            <StatusBadge status={status}>
              {t(`state_${status}`)}
              {s.latest && ` · ${ageText(ageOf(s, now), status === "unknown" ? "ok" : status)}`}
            </StatusBadge>
          }
          flush
        >
          {s.latest ? (
            still ? (
              <MediaImage sid={s.sid} sha256={s.latest.sha256} alt={t("latestFrameOf", { camera: name })} className="aspect-video w-full rounded-b-xl" />
            ) : (
              <MediaVideo sid={s.sid} sha256={s.latest.sha256} label={t("latestClipOf", { camera: name })} className="aspect-video w-full rounded-b-xl" />
            )
          ) : (
            <p className="p-5 text-sm text-fg-muted">{t("nothingYetHint")}</p>
          )}
        </Container>
        <div className="grid content-start gap-4 sm:grid-cols-2 lg:grid-cols-1">
          <StatTile label={t("statLast24h")} value={t("frameCount", { count: s.files_24h })} hint={fmt.bytes(s.bytes_24h)} />
          <StatTile label={t("statStored")} value={fmt.bytes(s.bytes)} hint={t("statStoredHint", { count: s.files })} />
          <StatTile label={t("statPerYear")} value={fmt.bytes(perDay * 365)} hint={t("statPerYearHint")} />
        </div>
      </div>

      <Container
        className="mt-6"
        title={t("dayTitle")}
        description={hour === null ? t("dayDescription") : t("hourDescription", { from: fmt.hour(Date.parse(window.from)), to: fmt.hour(Date.parse(window.to)) })}
        actions={
          <div className="flex items-center gap-1">
            <IconButton variant="ghost" icon={ChevronLeft} label={t("previousDay")} onClick={() => shift(-1)} />
            <input type="date" className={`${inputClass} w-auto`} value={day} max={today} aria-label={t("day")} onChange={(e) => e.target.value && set({ day: e.target.value })} />
            <IconButton variant="ghost" icon={ChevronRight} label={t("nextDay")} disabled={day >= today} onClick={() => shift(1)} />
          </div>
        }
      >
        <DayStrip sid={s.sid} day={day} intervalS={s.segment_seconds} since={s.first} hour={hour} onHour={(h) => set({ hour: h })} now={now} />
        <div className="mt-6">
          <FrameGrid cameras={[s]} from={window.from} to={window.to} />
        </div>
      </Container>
    </>
  );
}

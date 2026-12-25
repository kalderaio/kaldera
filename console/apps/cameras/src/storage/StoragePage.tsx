import { useMemo, useState } from "react";
import { Link } from "react-router";
import { HardDrive } from "lucide-react";
import { formatDateTime } from "@openkaldera/i18n";
import { useMediaStreams, useMediaUsage, useStorage, type MediaStream, type MediaUsage } from "@openkaldera/sdk";
import { Container, EmptyState, ErrorState, Loading, PageHeader, StatTile, buttonClass } from "@openkaldera/ui";
import { bytesPerDay, cameraName, isStill, storageSummary } from "../model";
import { fmt, useCamerasT } from "../text";
import { cameraPath } from "../links";
import { DayBytes } from "./DayBytes";
import { useRetention, type Retention } from "../recordings/api";
import { useRecT } from "../recordings/messages";
import { classOfKind, effective } from "../recordings/model";
import { ProjectionChart } from "./ProjectionChart";
import { dailyRate, projectStorage } from "./projection";

const DAYS = 30;

export function StoragePage() {
  const t = useCamerasT();
  const q = useMediaStreams();
  return (
    <>
      <PageHeader
        title={t("storageTitle")}
        description={t("storageDescription")}
        actions={
          <Link to="/storage" className={buttonClass("secondary")}>
            <HardDrive aria-hidden className="size-4" />
            {t("allStorage")}
          </Link>
        }
      />
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : q.data.length === 0 ? (
        <EmptyState title={t("noCameras")} description={t("noCamerasHint")} />
      ) : (
        <Body list={q.data} />
      )}
    </>
  );
}

function Body({ list }: { list: MediaStream[] }) {
  const t = useCamerasT();
  const rt = useRecT();
  const s = storageSummary(list);
  const stores = useStorage();
  const platformBytes = (stores.data?.stores ?? []).filter((x) => x.configured).reduce((n, x) => n + x.bytes, 0);
  const win = useMemo(() => {
    const to = Date.now();
    return { from: new Date(to - (DAYS - 1) * 86_400_000).toISOString().slice(0, 10) + "T00:00:00Z", to: new Date(to).toISOString() };
  }, []);
  const usage = useMediaUsage(
    list.map((c) => c.sid),
    win.from,
    win.to,
    86_400,
  );
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        <StatTile label={t("statStored")} value={fmt.bytes(s.bytes)} hint={t("statStoredHint", { count: s.files })} />
        <StatTile label={t("statLast24h")} value={fmt.bytes(s.day)} hint={t("statCameras", { count: list.length })} />
        <StatTile label={t("statPerYear")} value={fmt.bytes(s.perYear)} hint={t("statPerYearHint")} />
        <StatTile label={t("statAverage")} value={s.files ? fmt.bytes(s.bytes / s.files) : "–"} hint={t("statAverageHint")} />
        <StatTile label={rt("statCameraShare")} value={platformBytes ? fmt.pct(s.bytes / platformBytes) : "–"} hint={platformBytes ? rt("statCameraShareHint", { total: fmt.bytes(platformBytes) }) : undefined} />
      </div>

      <Container className="mt-6" title={t("addedTitle", { days: DAYS })} description={t("addedDescription")}>
        {usage.isPending ? <Loading /> : usage.isError ? <ErrorState error={usage.error} onRetry={() => usage.refetch()} /> : <DayBytes days={bytesPerDay(usage.data.streams, win.from, win.to)} />}
      </Container>

      {usage.data && <Projection list={list} usage={usage.data} store={stores.data?.stores.find((x) => x.id === "segments")} />}

      <Container className="mt-6" title={t("perCameraTitle")} description={t("perCameraDescription")} flush>
        <table className="w-full text-sm">
          <thead className="text-start text-xs text-fg-muted">
            <tr className="border-b border-line">
              <th scope="col" className="px-5 py-2 text-start font-medium">{t("colCamera")}</th>
              <th scope="col" className="px-3 py-2 text-start font-medium">{t("colShare")}</th>
              <th scope="col" className="px-3 py-2 text-end font-medium">{t("colStored")}</th>
              <th scope="col" className="px-3 py-2 text-end font-medium">{t("colLast24h")}</th>
              <th scope="col" className="px-5 py-2 text-end font-medium">{t("colPerYear")}</th>
            </tr>
          </thead>
          <tbody>
            {s.rows.map(({ stream: c, share, perYear }) => (
              <tr key={c.sid} className="border-b border-line last:border-0">
                <td className="px-5 py-2.5">
                  <Link to={`../${cameraPath(c.sid)}`} relative="path" className="font-medium text-fg hover:underline">
                    {cameraName(c)}
                  </Link>
                  <p className="text-xs text-fg-muted">
                    {c.station} · {isStill(c) ? t("kindStills") : t("kindClips")} · {t("frameCount", { count: c.files })}
                  </p>
                </td>
                <td className="w-1/4 px-3 py-2.5">
                  <div className="flex items-center gap-2">
                    <span aria-hidden className="h-2 rounded-sm bg-accent/80" style={{ width: `${share * 100}%`, minWidth: 2 }} />
                    <span className="tabular-nums text-fg-muted">{fmt.pct(share)}</span>
                  </div>
                </td>
                <td className="px-3 py-2.5 text-end tabular-nums">{fmt.bytes(c.bytes)}</td>
                <td className="px-3 py-2.5 text-end tabular-nums">{fmt.bytes(c.bytes_24h)}</td>
                <td className="px-5 py-2.5 text-end tabular-nums">{fmt.bytes(perYear)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Container>
      <p className="mt-3 text-xs text-fg-muted">{t("storageNote")}</p>
    </>
  );
}

const YEARS = 5;

function Projection({ list, usage, store }: { list: MediaStream[]; usage: MediaUsage; store: { bytes: number; growth_per_day: number | null; disk?: { free: number; total: number } | null } | undefined }) {
  const t = useRecT();
  const retention = useRetention();
  const [now] = useState(() => Date.now());
  const r: Retention | undefined = retention.data;
  const p = useMemo(() => {
    const byStream = new Map(usage.streams.map((u) => [u.sid, u.buckets]));
    const flows = list.map((s) => ({
      bytes: s.bytes,
      perDay: dailyRate(byStream.get(s.sid) ?? [], now, s.first, DAYS - 1),
      deleteAfterDays: r ? effective(r.defaults, r.overrides.find((o) => o.sid === s.sid), classOfKind(s.kind)).delete : 0,
    }));
    const cameraBytes = flows.reduce((n, f) => n + f.bytes, 0);
    const cameraPerDay = flows.reduce((n, f) => n + f.perDay, 0);
    const capacity = store?.disk?.total || r?.defaults.capacity_bytes || 0;
    const used = store?.disk ? store.disk.total - store.disk.free : Math.max(store?.bytes ?? 0, cameraBytes);
    const otherPerDay = Math.max(0, (store?.growth_per_day ?? cameraPerDay) - cameraPerDay);
    return { capacity, ...projectStorage({ now, capacity, used, otherPerDay, flows, deleteDelayDays: r?.defaults.delete_delay_days ?? 0, years: YEARS }) };
  }, [list, usage, store, r, now]);
  if (retention.isPending) return null;
  const verdict = p.capacity <= 0 ? t("projNoCapacity") : p.full ? t("projAlready") : p.fullAt !== null ? t("projFull", { date: formatDateTime(p.fullAt, { dateStyle: "medium" }) }) : t("projNotFull", { years: YEARS });
  return (
    <Container className="mt-6" title={t("projTitle")} description={t("projHint")}>
      <p className={`mb-2 text-sm font-medium ${p.fullAt !== null ? "text-bad" : "text-fg"}`}>{verdict}</p>
      <ProjectionChart p={p} capacity={p.capacity} verdict={verdict} />
      <p className="mt-2 text-xs text-fg-muted">
        {!r ? t("projNoRetention") : p.cameraPlateau === null ? t("projGrows") : t("projPlateau", { bytes: fmt.bytes(p.cameraPlateau) })}
      </p>
    </Container>
  );
}

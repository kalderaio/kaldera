import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Camera, Images } from "lucide-react";
import { formatDateTime, formatRelative, formatNumber } from "@openkaldera/app-sdk";
import { Button, Container, EmptyState, ErrorState, KeyValuePairs, Loading, useNow } from "@openkaldera/ui";
import { useFlowEvent } from "../api/client";
import { AlarmActions } from "../alarms/AlarmActions";
import { kmh } from "../model/flow";
import { cameraHref, galleryHref, nearestCamera, useCameras } from "../shared/cameras";
import { LaharPage, useLaharPermissions, useLT } from "../shared/frame";
import { km, pointKindLabel, useMinutesText } from "../shared/ui";
import { riverGauges, useLaharData } from "../shared/useLaharData";
import { RiverSchematic } from "../shared/RiverSchematic";
import { DetectorPanel } from "./DetectorPanel";
import { ReviewBadge } from "./ReviewBadge";
import { ReviewDialog } from "./ReviewDialog";

const time = (iso: string) => formatDateTime(iso, { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });

export function FlowEventPage() {
  const t = useLT();
  const { id = "" } = useParams();
  const q = useLaharData();
  const ev = useFlowEvent(id);
  const now = useNow(15_000);
  const perms = useLaharPermissions();
  const navigate = useNavigate();
  const minutes = useMinutesText();
  const cams = useCameras();
  const [decision, setDecision] = useState<"confirm" | "reject" | null>(null);
  if (ev.error) return <LaharPage title={t("detectionTitle")}><ErrorState error={ev.error} onRetry={() => ev.refetch()} /></LaharPage>;
  if (q.error) return <LaharPage title={t("detectionTitle")}><ErrorState error={q.error} onRetry={q.refetch} /></LaharPage>;
  if (!ev.data || !q.data) return <LaharPage title={t("detectionTitle")}><Loading label={t("loading")} /></LaharPage>;
  const e = ev.data;
  const d = q.data;
  const river = d.rivers.find((r) => r.id === e.river_id);
  if (!river) return <LaharPage title={t("detectionTitle")}><EmptyState title={t("riverGone")} description={t("riverGoneBody")} headingLevel={2} /></LaharPage>;
  const detectors = d.detectors.filter((x) => x.river_id === river.id).sort((a, b) => a.distance_km - b.distance_km);
  const points = d.points.filter((p) => p.river_id === river.id);
  const alarm = d.overview.alarms.find((a) => a.river_id === river.id);
  const seen = e.stations.map((s) => ({ ...s, det: detectors.find((x) => x.id === s.detector_id) })).sort((a, b) => (a.det?.distance_km ?? 0) - (b.det?.distance_km ?? 0));
  const lastDet = seen[seen.length - 1]?.det;
  const cam = lastDet ? nearestCamera(cams, lastDet) : null;
  const onset = seen[0]?.onset ?? e.detected_at;
  const winFrom = new Date(Date.parse(onset) - 45 * 60_000).toISOString();
  const winTo = new Date(Math.min(now, Date.parse(onset) + 2.5 * 3_600_000)).toISOString();
  const title = t("detectionHeading", { river: river.display_name, when: formatDateTime(e.detected_at, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) });

  return (
    <LaharPage
      title={title}
      description={t("detectionDescription")}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <ReviewBadge status={e.status} />
          {e.status === "pending" && perms.can("lahar.detections.review") && (
            <>
              <Button onClick={() => setDecision("reject")}>{t("reject")}</Button>
              <Button variant="primary" onClick={() => setDecision("confirm")}>{t("confirm")}</Button>
            </>
          )}
          {e.status === "confirmed" && !e.lahar_id && perms.can("lahar.lahars.update") && <Button onClick={() => navigate(`/lahar/events?record=${e.id}`)}>{t("recordLahar")}</Button>}
          {e.lahar_id && <Link to={`/lahar/events?open=${e.lahar_id}`} className="text-sm text-link hover:underline">{t("openLahar")}</Link>}
        </div>
      }
    >
      <div className="flex flex-col gap-6">
        {alarm && alarm.flow_event_id === e.id && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-bad bg-bad-soft px-4 py-3">
            <p className="text-sm font-semibold text-bad">{t("detectionHoldsAlarm", { river: river.display_name })}</p>
            <AlarmActions river={river} alarm={alarm} points={points} event={e} volcano={d.volcano.name} size="md" />
          </div>
        )}
        <Container title={t("profileTitle", { river: river.display_name })}>
          <RiverSchematic river={river} detectors={detectors} detectorStatus={d.overview.detectors} points={points} gauges={riverGauges(d, river.id)} event={e} now={now} />
        </Container>
        <div className="grid gap-6 xl:grid-cols-2">
          <Container title={t("detectionFacts")}>
            <KeyValuePairs
              columns={2}
              items={[
                { label: t("detectedAt"), value: `${time(e.detected_at)} (${formatRelative(e.detected_at, now)})` },
                { label: t("frontSpeed"), value: e.front_speed_ms === null ? t("speedUnknown") : t("speedValue", { ms: e.front_speed_ms, kmh: kmh(e.front_speed_ms) }) },
                { label: t("peakAmplitude"), value: `${formatNumber(Math.max(...e.stations.map((s) => s.peak)))} ${t("unitCounts")}` },
                { label: t("review"), value: e.review ? t("reviewNote", { who: e.review.by, note: e.review.note || "–" }) : t("notReviewed") },
              ]}
            />
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[520px] text-sm">
                <caption className="sr-only">{t("stationsTable")}</caption>
                <thead className="text-left text-xs text-fg-muted">
                  <tr className="border-b border-line">
                    <th scope="col" className="py-2 pe-3 font-medium">{t("detector")}</th>
                    <th scope="col" className="py-2 pe-3 text-right font-medium">{t("distance")}</th>
                    <th scope="col" className="py-2 pe-3 font-medium">{t("onset")}</th>
                    <th scope="col" className="py-2 pe-3 font-medium">{t("peak")}</th>
                    <th scope="col" className="py-2 text-right font-medium">{t("duration")}</th>
                  </tr>
                </thead>
                <tbody>
                  {seen.map((s) => (
                    <tr key={s.detector_id} className="border-b border-line last:border-0">
                      <td className="py-2 pe-3">{s.det?.display_name ?? s.detector_id}</td>
                      <td className="py-2 pe-3 text-right tabular-nums">{t("kmShort", { km: km(s.det?.distance_km) })}</td>
                      <td className="py-2 pe-3 tabular-nums">{time(s.onset)}</td>
                      <td className="py-2 pe-3 tabular-nums">{time(s.peak_at)} · {formatNumber(s.peak)}</td>
                      <td className="py-2 text-right tabular-nums">{minutes(s.duration_s * 1000)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Container>
          <Container title={t("arrivalsTitle")} description={e.front_speed_ms === null ? t("arrivalsAssumed") : t("arrivalsDescription")}>
            {e.arrivals.length === 0 ? (
              <EmptyState title={t("noArrivals")} description={t("noArrivalsBody")} />
            ) : (
              <ul className="flex flex-col divide-y divide-line">
                {e.arrivals.map((a) => {
                  const p = points.find((x) => x.id === a.point_id);
                  if (!p) return null;
                  const ms = Date.parse(a.eta) - now;
                  return (
                    <li key={a.point_id} className="flex items-center justify-between gap-3 py-2">
                      <div className="min-w-0">
                        <div className="font-medium text-fg">{p.display_name}</div>
                        <div className="text-xs text-fg-muted">{pointKindLabel(t, p.kind)} · {t("kmFromSummit", { km: km(p.distance_km) })}{p.population ? ` · ${t("population", { n: p.population })}` : ""}</div>
                      </div>
                      <div className="text-end">
                        <div className={`text-sm font-semibold tabular-nums ${a.passed ? "text-fg-muted" : "text-bad"}`}>{a.passed ? t("etaPassed") : t("etaIn", { time: minutes(ms) })}</div>
                        <div className="text-xs tabular-nums text-fg-muted">{formatDateTime(a.eta, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}</div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            <div className="mt-4 flex flex-wrap gap-4 text-sm">
              {cam && (
                <Link to={cameraHref(cam.key)} className="inline-flex items-center gap-1 text-link hover:underline">
                  <Camera aria-hidden className="size-4" />
                  {t("nearestCamera", { name: cam.place || cam.name, km: cam.km })}
                </Link>
              )}
              <Link to={galleryHref(onset, cam?.key)} className="inline-flex items-center gap-1 text-link hover:underline">
                <Images aria-hidden className="size-4" />
                {t("photosAround")}
              </Link>
            </div>
          </Container>
        </div>
        <section aria-label={t("signalsTitle")} className="grid gap-4 xl:grid-cols-2">
          {seen.flatMap((s) => (s.det ? [s.det] : [])).map((x) => (
            <DetectorPanel key={x.id} d={x} status={d.overview.detectors.find((s) => s.detector_id === x.id)} river={river} events={[e]} from={winFrom} to={winTo} />
          ))}
        </section>
      </div>
      <ReviewDialog event={e} decision={decision} river={river.display_name} onClose={() => setDecision(null)} />
    </LaharPage>
  );
}

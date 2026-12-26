import { ErrorNote } from "@openkaldera/ui";
import { Link } from "react-router";
import { Camera, ExternalLink } from "lucide-react";
import { useObservations } from "@openkaldera/sdk";
import type { Detector, DetectorStatus, FlowEvent, River } from "../api/schemas";
import { useFlowSeries } from "../api/client";
import { cameraHref, nearestCamera, useCameras } from "../shared/cameras";
import { TimeChart } from "../shared/charts";
import { useLT } from "../shared/frame";
import { DetectorBadge, km } from "../shared/ui";

/**
 * One detector's signal over the window, against the river's flow thresholds, with onsets of detections marked,
 * the nearest camera, and what the platform itself receives from the station when the detector is one.
 */
export function DetectorPanel({ d, status, river, events, from, to }: { d: Detector & { inRegistry: boolean; siteName: string | null }; status?: DetectorStatus; river: River; events: FlowEvent[]; from: string; to: string }) {
  const t = useLT();
  const s = useFlowSeries(d.id, from, to);
  const cams = useCameras();
  const cam = d.camera ? { key: d.camera, name: d.camera, place: "", km: 0, live: d.camera.startsWith("feed:") } : nearestCamera(cams, d);
  const th = river.thresholds.flow;
  const markers = events.flatMap((e) => e.stations.filter((st) => st.detector_id === d.id).map((st) => ({ at: Date.parse(st.onset), label: t(`review_${e.status}`) })));
  return (
    <article aria-labelledby={`lh-det-${d.id}`} className="min-w-0 rounded-xl border border-line bg-surface p-4 shadow-card">
      <header className="mb-2 flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 id={`lh-det-${d.id}`} className="type-subheading text-fg">{d.display_name}</h3>
          <p className="text-xs text-fg-muted">
            {t(`kind_${d.kind}`)} · {t("kmFromSummit", { km: km(d.distance_km) })}
            {d.site_id && d.inRegistry && (
              <>
                {" · "}
                <Link to={`/network/sites/${d.site_id}`} className="text-link hover:underline">{d.siteName ?? d.site_id}</Link>
              </>
            )}
            {!d.inRegistry && ` · ${t("notInRegistry")}`}
          </p>
        </div>
        {status && <DetectorBadge state={status.state} />}
      </header>
      {s.error ? (
        <ErrorNote error={s.error} />
      ) : !s.data ? (
        <div className="h-40 animate-pulse rounded bg-surface-2" />
      ) : (
        <TimeChart
          label={t("amplitudeChart", { name: d.display_name })}
          unit={s.data.unit === "cm" ? t("unitCm") : t("unitCounts")}
          digits={0}
          height={170}
          from={Date.parse(s.data.from)}
          stepMs={s.data.step_s * 1000}
          series={[{ id: d.id, label: d.display_name, values: s.data.values, color: "var(--c-fg)", kind: "line" }]}
          thresholds={d.kind === "water_level" ? [] : [{ value: th.watch, label: t("thWatch", { v: th.watch }), tone: "warn" }, { value: th.detection, label: t("thDetection", { v: th.detection }), tone: "bad" }]}
          gaps={s.data.gaps}
          markers={markers}
        />
      )}
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        {cam && (
          <Link to={cameraHref(cam.key)} className="inline-flex items-center gap-1 text-link hover:underline">
            <Camera aria-hidden className="size-4" />
            {d.camera ? t("openCamera") : t("nearestCamera", { name: cam.place || cam.name, km: cam.km })}
          </Link>
        )}
        {d.cctv_url && (
          <a href={d.cctv_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-link hover:underline">
            <ExternalLink aria-hidden className="size-4" />
            {t("openCctv")}
          </a>
        )}
        {d.station && d.channel && <PlatformTelemetry station={d.station} channel={d.channel} />}
      </div>
    </article>
  );
}

/** What the platform's own telemetry holds for the station's channel in the last hour. */
function PlatformTelemetry({ station, channel }: { station: string; channel: string }) {
  const t = useLT();
  const to = new Date(Math.floor(Date.now() / 60_000) * 60_000);
  const q = useObservations({ station, channel, from: new Date(to.getTime() - 3_600_000).toISOString(), to: to.toISOString(), limit: 1000 });
  const n = q.data?.count ?? 0;
  return <span className="text-xs text-fg-muted">{q.isPending ? t("telemetryChecking") : q.error ? t("telemetryUnavailable") : t("telemetryCount", { n, station, channel })}</span>;
}

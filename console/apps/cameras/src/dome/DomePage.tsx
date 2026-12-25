import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { Activity, Mountain, Ruler, Sparkles } from "lucide-react";
import { formatDateTime, formatNumber } from "@openkaldera/i18n";
import { useT } from "@openkaldera/app-sdk";
import { mediaUrl, useMediaObjectUrl, useMediaStreams, usePlatformPermissions } from "@openkaldera/sdk";
import { useNetwork } from "@openkaldera/registry";
import { Container, EmptyState, ErrorState, Flashbar, Loading, SegmentedControl, Select, StatTile } from "@openkaldera/ui";
import { useCameraDetections, useCounts, useDomeCameras, useProfiles, type CameraBody, type DomeCamera } from "./api";
import { CountsChart, CountsLegend, VolumeChart } from "./Charts";
import { DetectionList } from "./Detections";
import { bodyKeyed, Editor, StartTracking } from "./Editor";
import { domeMessages } from "./messages";
import { hourSpan, nextRoiId } from "./model";
import { OverlayLegend, StillOverlay } from "./StillOverlay";

const UPDATE = "infrasound.cameras.update";
const RANGES = [24, 168, 720] as const;
type Hours = (typeof RANGES)[number];

/**
 * Dome growth and rockfall seen by a station camera, drawn over that camera's own newest still: the foot, the
 * regions and recent outlines on the image, the volume and height over time, and hourly rockfalls beside the
 * seismic ones. Reviewers draw and adjust what is measured right on the still.
 */
export function DomePage() {
  const t = useT(domeMessages);
  const [params, setParams] = useSearchParams();
  const cams = useDomeCameras();
  const media = useMediaStreams(["image"]);
  const net = useNetwork();
  const perms = usePlatformPermissions([UPDATE]);
  const can = perms.can(UPDATE);
  const reason = perms.reason(UPDATE);
  const [hours, setHours] = useState<Hours>(168);
  const [now] = useState(() => Date.now());
  const { from, to } = useMemo(() => hourSpan(hours, now), [hours, now]);

  const tracked = cams.data?.cameras ?? [];
  const untracked = (cams.data?.streams ?? []).filter((s) => !s.configured);
  const options = [
    ...tracked.map((c) => ({ value: c.sid, label: c.label || c.sid })),
    ...untracked.map((s) => ({ value: s.sid, label: t("notTracked", { label: [s.station, s.sensor].filter(Boolean).join(" ") || s.sid }) })),
  ];
  const sid = options.find((o) => o.value === params.get("sid"))?.value ?? options[0]?.value ?? null;
  const camera = tracked.find((c) => c.sid === sid) ?? null;
  const stream = untracked.find((s) => s.sid === sid) ?? null;
  const latest = (media.data ?? []).find((s) => s.sid === sid)?.latest ?? null;
  const volcanoes = (net.data?.volcanoes ?? []).map((v) => ({ value: v.id, label: v.display_name || v.name || v.id }));

  if (cams.isPending) return <Loading label={t("loading")} />;
  return (
    <div className="flex flex-col gap-[var(--d-gap-s)] p-[min(0.75rem,var(--d-pad))]">
      <header className="flex flex-wrap items-center gap-x-[var(--d-gap-s)] gap-y-2 border-b border-line pb-2">
        <h1 className="text-lg font-semibold text-fg">{t("title")}</h1>
        {options.length > 0 && (
          <label className="flex items-center gap-2 text-sm text-fg-muted">
            <span>{t("camera")}</span>
            <Select width="auto" options={options} value={sid ?? ""} onChange={(e) => setParams((p) => (p.set("sid", e.target.value), p), { replace: true })} />
          </label>
        )}
        {camera && (
          <SegmentedControl
            label={t("range")}
            value={String(hours)}
            onChange={(h) => setHours(Number(h) as typeof hours)}
            options={RANGES.map((h) => ({ value: String(h), label: t(`range${h}`) }))}
          />
        )}
        {camera?.processed_to && <span className="ms-auto text-xs text-fg-muted">{t("processedTo", { time: formatDateTime(camera.processed_to) })}</span>}
      </header>
      {cams.isError ? (
        <ErrorState error={cams.error} onRetry={() => cams.refetch()} />
      ) : !sid ? (
        <EmptyState title={t("noCameras")} description={t("noCamerasHint")} />
      ) : camera ? (
        <Tracked key={`${camera.sid}:${camera.version}`} camera={camera} latest={latest} from={from} to={to} volcanoes={volcanoes} can={can} reason={reason} onReload={() => cams.refetch()} />
      ) : (
        <div className="grid gap-[var(--d-gap-s)] lg:grid-cols-[minmax(0,3fr)_minmax(20rem,2fr)]">
          <StillPanel sid={sid} label={stream?.station ?? sid} latest={latest} body={null} profiles={[]} />
          <StartTracking sid={sid} label={[stream?.station, stream?.sensor].filter(Boolean).join(" ")} thermal={/thermal|ir/i.test(stream?.sensor ?? "")} volcanoes={volcanoes} can={can} reason={reason} />
        </div>
      )}
    </div>
  );
}

type Latest = { start: string; sha256: string } | null;

function Tracked({ camera, latest, from, to, volcanoes, can, reason, onReload }: { camera: DomeCamera; latest: Latest; from: string; to: string; volcanoes: { value: string; label: string }[]; can: boolean; reason?: string; onReload: () => void }) {
  const t = useT(domeMessages);
  const [draft, setDraft] = useState<CameraBody>(() => bodyKeyed(camera));
  const [drawing, setDrawing] = useState(false);
  const profiles = useProfiles(camera.sid, from, to, 8);
  const counts = useCounts(camera.sid, from, to);
  const dets = useCameraDetections(camera.sid, from, to);
  const rows = profiles.data?.profiles ?? [];
  const last = rows[rows.length - 1] ?? null;
  const c = counts.data;
  const sum = (a: number[] | null | undefined) => (a ?? []).reduce((s, v) => s + v, 0);
  const m = (v: number) => formatNumber(v, { maximumFractionDigits: 1 });
  const vol = (v: number) => (v > 0 ? "+" : "") + formatNumber(v, { notation: "compact", maximumFractionDigits: 1 });

  return (
    <div className="grid items-start gap-[var(--d-gap-s)] lg:grid-cols-[minmax(0,3fr)_minmax(20rem,2fr)]">
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-[var(--d-gap-s)]">
        <StillPanel
          sid={camera.sid}
          label={camera.label || camera.sid}
          latest={latest}
          body={draft}
          profiles={rows}
          editable={can}
          drawing={drawing}
          onChange={setDraft}
          onDrawn={(r) => {
            setDrawing(false);
            const id = nextRoiId(draft.rois);
            setDraft({ ...draft, rois: [...draft.rois, { id, name: id, kind: "rockfall", ...r }] });
          }}
        />
        <Editor camera={camera} draft={draft} setDraft={setDraft} volcanoes={volcanoes} can={can} reason={reason} drawing={drawing} setDrawing={setDrawing} onReload={onReload} />
      </div>
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-[var(--d-gap-s)]">
        <div className="grid grid-cols-2 gap-[var(--d-gap-s)]">
          <StatTile label={t("tileHeight")} icon={Mountain} value={last ? t("metres", { m: m(last.height_m) }) : "—"} hint={last ? formatDateTime(last.time) : t("noProfile")} />
          <StatTile
            label={t("tileVolume")}
            icon={Ruler}
            value={last ? t("cubicMetres", { v: vol(last.volume_change_m3) }) : "—"}
            hint={profiles.data?.reference ? t("sinceRef", { time: formatDateTime(profiles.data.reference) }) : t("noProfile")}
            tone={last && last.volume_change_m3 > 0 ? "warn" : undefined}
          />
          <StatTile label={t("tileQuality")} icon={Sparkles} value={last ? formatNumber(last.quality, { style: "percent", maximumFractionDigits: 0 }) : "—"} tone={last && last.quality < 0.4 ? "warn" : undefined} />
          <StatTile
            label={t("tileRockfall")}
            icon={Activity}
            value={c ? formatNumber(sum(c.rockfall)) : "—"}
            hint={c ? (c.seismic ? t("rockfallSub", { seismic: formatNumber(sum(c.seismic)), linked: formatNumber(sum(c.linked)) }) : t("rockfallSubNoSeismic", { linked: formatNumber(sum(c.linked)) })) : undefined}
          />
        </div>
        <Container title={t("volumeTitle")} description={t("volumeHint")}>
          {profiles.isError ? <ErrorState error={profiles.error} onRetry={() => profiles.refetch()} /> : rows.length ? <VolumeChart profiles={rows} from={Date.parse(from)} to={Date.parse(to)} /> : <p className="text-sm text-fg-muted">{t("noData")}</p>}
        </Container>
        <Container title={t("countsTitle")} description={c ? t("countsHint", { type: c.seismic_type }) : undefined}>
          {counts.isError ? (
            <ErrorState error={counts.error} onRetry={() => counts.refetch()} />
          ) : c ? (
            <div className="grid gap-2">
              {c.seismic === null && <Flashbar tone="warn" title={t("countsNoSeismic")} />}
              <CountsChart counts={c} />
              <CountsLegend seismic={c.seismic !== null} />
            </div>
          ) : (
            <Loading label={t("loading")} />
          )}
        </Container>
        <Container title={t("detTitle", { n: dets.data?.length ?? 0 })} description={t("detHint")}>
          {dets.isError ? (
            <ErrorState error={dets.error} onRetry={() => dets.refetch()} />
          ) : dets.data ? (
            <DetectionList detections={dets.data} rois={camera.rois} from={Date.parse(from)} to={Date.parse(to)} />
          ) : (
            <Loading label={t("loading")} />
          )}
        </Container>
      </div>
    </div>
  );
}

function StillPanel({
  sid,
  label,
  latest,
  body,
  profiles,
  editable = false,
  drawing = false,
  onChange = () => {},
  onDrawn = () => {},
}: {
  sid: string;
  label: string;
  latest: Latest;
  body: CameraBody | null;
  profiles: NonNullable<ReturnType<typeof useProfiles>["data"]>["profiles"];
  editable?: boolean;
  drawing?: boolean;
  onChange?: (b: CameraBody) => void;
  onDrawn?: (r: { x: number; y: number; w: number; h: number }) => void;
}) {
  const t = useT(domeMessages);
  const { src, failed } = useMediaObjectUrl(latest ? mediaUrl(sid, latest.sha256) : null);
  const alt = latest ? t("stillAlt", { label, time: formatDateTime(latest.start) }) : t("noStill");
  const shaped = profiles.filter((p) => p.x_m).length;
  return (
    <Container title={t("stillTitle")} description={latest ? formatDateTime(latest.start) : undefined} actions={<OverlayLegend profiles={shaped} />}>
      {!latest || (failed && !src) ? (
        <EmptyState title={t("noStill")} description={t("noStillHint")} />
      ) : (
        <StillOverlay
          src={src}
          alt={alt}
          body={body ?? EMPTY}
          profiles={profiles}
          editable={editable}
          drawing={drawing}
          onChange={onChange}
          onDrawn={onDrawn}
        />
      )}
    </Container>
  );
}

const EMPTY: CameraBody = {
  volcano: "",
  label: "",
  kind: "visible",
  enabled: false,
  baseline: null,
  sky: "bright",
  distance_m: 5000,
  hfov_deg: 45,
  rois: [],
  levels: { change: 25, min_changed: 0.004, glow: 200, min_hot_px: 20 },
  profile_every_min: 10,
  link_window_s: 60,
};

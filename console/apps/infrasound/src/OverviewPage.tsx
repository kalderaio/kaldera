import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { Activity, Bell, Flame, Wind } from "lucide-react";
import { formatDateTime, formatNumber } from "@kalderaio/i18n";
import { useT } from "@kalderaio/app-sdk";
import { Badge, Container, EmptyState, ErrorState, Flashbar, Loading, PageHeader, SegmentedControl, Select, StatTile } from "@kalderaio/ui";
import { useAlarms, useArrays, useDetections, useWindows } from "./api";
import { ArrayGeometry } from "./ArrayGeometry";
import { ArrayMap } from "./ArrayMap";
import { DetectionsTable } from "./DetectionsTable";
import { infrasoundMessages } from "./messages";
import { RANGES, span, windowPoints, type RangeH } from "./model";
import { PmccPlot } from "./PmccPlot";

/** The arrays of a volcano: where they are, what arrives from where, and what was detected. */
export function OverviewPage() {
  const t = useT(infrasoundMessages);
  const [params, setParams] = useSearchParams();
  const arrays = useArrays();
  const [hours, setHours] = useState<RangeH>(6);
  const [now] = useState(() => Date.now());
  const { from, to } = useMemo(() => span(hours, now), [hours, now]);
  const vols = arrays.data?.volcanoes ?? [];
  const volcano = vols.find((v) => v.id === params.get("volcano"))?.id ?? vols[0]?.id ?? null;
  const mine = (arrays.data?.arrays ?? []).filter((a) => a.volcano === volcano);
  const arr = mine.find((a) => a.id === params.get("array")) ?? mine[0] ?? null;
  const windows = useWindows(arr?.id ?? null, from, to);
  const detections = useDetections(volcano, from, to);
  const alarms = useAlarms(volcano);
  const points = useMemo(() => windowPoints(windows.data), [windows.data]);
  const set = (k: string, v: string) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        n.set(k, v);
        if (k === "volcano") n.delete("array");
        return n;
      },
      { replace: true },
    );

  if (arrays.isPending) return <Loading label={t("loading")} />;
  if (arrays.isError)
    return (
      <>
        <PageHeader title={t("overviewTitle")} />
        <ErrorState error={arrays.error} onRetry={() => arrays.refetch()} />
      </>
    );
  if (!volcano || !arr)
    return (
      <>
        <PageHeader title={t("overviewTitle")} description={t("overviewDescription")} />
        <EmptyState title={t("noArrays")} description={t("noArraysHint")} />
      </>
    );

  const names = new Map((arrays.data?.arrays ?? []).map((a) => [a.id, a.label]));
  const dets = detections.data ?? [];
  const alarm = alarms.data?.[0];
  const lastExp = mine.map((a) => a.last_detection).filter((d) => d?.kind === "explosion")[0] ?? dets.find((d) => d.kind === "explosion");
  const counts = mine.reduce((s, a) => ({ explosion: s.explosion + a.counts_24h.explosion, degassing: s.degassing + a.counts_24h.degassing }), { explosion: 0, degassing: 0 });
  const geo = arr.elements.map((e) => ({ sid: e.sid, x: e.x_m, y: e.y_m }));

  return (
    <>
      <PageHeader
        title={t("overviewTitle")}
        description={t("overviewDescription")}
        actions={
          <>
            {vols.length > 1 && (
              <label className="flex items-center gap-2 text-sm">
                <span className="text-fg-muted">{t("volcano")}</span>
                <Select width="auto" value={volcano} onChange={(e) => set("volcano", e.target.value)} options={vols.map((v) => ({ value: v.id, label: v.display_name }))} />
              </label>
            )}
            {mine.length > 1 && (
              <label className="flex items-center gap-2 text-sm">
                <span className="text-fg-muted">{t("array")}</span>
                <Select width="auto" value={arr.id} onChange={(e) => set("array", e.target.value)} options={mine.map((a) => ({ value: a.id, label: a.label }))} />
              </label>
            )}
            <SegmentedControl
              label={t("range")}
              value={String(hours)}
              onChange={(h) => setHours(Number(h) as RangeH)}
              options={RANGES.map((h) => ({ value: String(h), label: t(`range${h}`) }))}
            />
          </>
        }
      />
      {(arr.error || arr.missing.length > 0) && (
        <div className="mb-[var(--d-gap)]">
          <Flashbar tone="warn" title={t("arrayProblem", { array: arr.label })}>
            {arr.error || t("missingElements", { list: arr.missing.join(", ") })}
          </Flashbar>
        </div>
      )}
      <div className="mb-[var(--d-gap)] grid grid-cols-2 gap-[var(--d-gap-s)] lg:grid-cols-4">
        <StatTile
          label={t("tileAlarm")}
          icon={Bell}
          tone={alarm ? (alarm.level === "warning" ? "bad" : "warn") : "ok"}
          value={alarm ? t(`level_${alarm.level}`) : t("alarmNone")}
          hint={alarm ? alarm.detail : t("alarmNoneHint")}
        />
        <StatTile label={t("tileExplosions")} icon={Flame} value={formatNumber(counts.explosion)} hint={t("last24h")} />
        <StatTile label={t("tileDegassing")} icon={Wind} value={formatNumber(counts.degassing)} hint={t("last24h")} />
        <StatTile
          label={t("tileLargest")}
          icon={Activity}
          value={lastExp ? t("paAt1km", { pa: formatNumber(lastExp.reduced_pa, { maximumFractionDigits: 1 }) }) : "—"}
          hint={lastExp ? formatDateTime(lastExp.onset, { dateStyle: "short", timeStyle: "short" }) : t("noExplosion")}
        />
      </div>
      <div className="grid grid-cols-1 items-start gap-[var(--d-gap)] xl:grid-cols-[minmax(0,1fr)_minmax(0,2.2fr)]">
        <div className="grid min-w-0 grid-cols-1 gap-[var(--d-gap)] md:grid-cols-2 xl:grid-cols-1">
          <Container
            title={arr.label}
            description={t("arrayLine", { channel: arr.channel, n: arr.elements.length, aperture: formatNumber(Math.round(arr.aperture_m)) })}
            actions={arr.simulated ? <Badge tone="info">{t("simulated")}</Badge> : undefined}
            flush
          >
            <div className="p-[min(0.75rem,var(--d-pad))]">
              <ArrayGeometry elements={geo} vent={arr.vent} label={t("geometryLabel", { array: arr.label })} />
            </div>
            <dl className="grid grid-cols-2 gap-x-[var(--d-gap)] gap-y-1 border-t border-line px-[min(1rem,var(--d-pad))] py-[min(0.75rem,var(--d-pad))] text-xs">
              <dt className="text-fg-muted">{t("band")}</dt>
              <dd className="tabular-nums">{t("bandValue", { lo: formatNumber(arr.processing.band_hz[0]), hi: formatNumber(arr.processing.band_hz[1]) })}</dd>
              <dt className="text-fg-muted">{t("windowStep")}</dt>
              <dd className="tabular-nums">{t("windowStepValue", { w: formatNumber(arr.processing.window_s), s: formatNumber(arr.processing.step_s) })}</dd>
              <dt className="text-fg-muted">{t("velocityRange")}</dt>
              <dd className="tabular-nums">{t("velocityValue", { lo: formatNumber(arr.processing.velocity_m_s[0]), hi: formatNumber(arr.processing.velocity_m_s[1]) })}</dd>
              <dt className="text-fg-muted">{t("seismicChannel")}</dt>
              <dd className="break-all">{arr.seismic ?? "—"}</dd>
              <dt className="text-fg-muted">{t("processedTo")}</dt>
              <dd className="tabular-nums">{arr.processed_to ? formatDateTime(arr.processed_to, { timeStyle: "medium" }) : "—"}</dd>
            </dl>
          </Container>
          <Container title={t("mapTitle")} description={t("mapHint")} flush>
            <ArrayMap data={{ volcanoes: vols.filter((v) => v.id === volcano), arrays: mine }} detections={dets} selected={arr.id} onSelect={(id) => set("array", id)} />
          </Container>
        </div>
        <div className="grid min-w-0 grid-cols-1 gap-[var(--d-gap)]">
          <Container title={t("pmccTitle")} description={t("pmccHint", { tol: formatNumber(arr.processing.baz_tolerance_deg) })} flush>
            <div className="p-[min(0.75rem,var(--d-pad))]">
              {windows.isError ? (
                <ErrorState error={windows.error} onRetry={() => windows.refetch()} />
              ) : windows.isPending ? (
                <Loading label={t("loading")} />
              ) : (
                <PmccPlot
                  points={points}
                  from={Date.parse(from)}
                  to={Date.parse(to)}
                  vent={arr.vent?.azimuth_deg ?? null}
                  tolerance={arr.processing.baz_tolerance_deg}
                  detections={dets.filter((d) => d.array_id === arr.id)}
                />
              )}
            </div>
          </Container>
          <Container title={t("detectionsTitle")} description={t("detectionsHint", { n: dets.length })} flush>
            {detections.isError ? (
              <div className="p-[min(1rem,var(--d-pad))]">
                <ErrorState error={detections.error} onRetry={() => detections.refetch()} />
              </div>
            ) : dets.length === 0 ? (
              <p className="px-[var(--d-pad)] py-[var(--d-gap-l)] text-sm text-fg-muted">{t("noDetections")}</p>
            ) : (
              <DetectionsTable rows={dets} arrays={names} />
            )}
          </Container>
        </div>
      </div>
    </>
  );
}

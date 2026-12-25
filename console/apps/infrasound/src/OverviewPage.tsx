import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { formatDateTime, formatNumber } from "@kalderaio/i18n";
import { useT } from "@kalderaio/app-sdk";
import { Badge, ChartStack, EmptyState, ErrorState, Flashbar, Loading, SegmentedControl, Select, Workspace, type StackedChart } from "@kalderaio/ui";
import { useAlarms, useArrays, useDetections, useWindows } from "./api";
import { ArrayGeometry } from "./ArrayGeometry";
import { ArrayMap } from "./ArrayMap";
import { DetectionsTable } from "./DetectionsTable";
import { infrasoundMessages } from "./messages";
import { RANGES, span, windowPoints, type RangeH } from "./model";
import { CorrLegend, PmccPlot } from "./PmccPlot";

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
      <Workspace title={t("overviewTitle")}>
        <ErrorState error={arrays.error} onRetry={() => arrays.refetch()} />
      </Workspace>
    );
  if (!volcano || !arr)
    return (
      <Workspace title={t("overviewTitle")}>
        <EmptyState title={t("noArrays")} description={t("noArraysHint")} />
      </Workspace>
    );

  const names = new Map((arrays.data?.arrays ?? []).map((a) => [a.id, a.label]));
  const dets = detections.data ?? [];
  const alarm = alarms.data?.[0];
  const lastExp = mine.map((a) => a.last_detection).filter((d) => d?.kind === "explosion")[0] ?? dets.find((d) => d.kind === "explosion");
  const counts = mine.reduce((s, a) => ({ explosion: s.explosion + a.counts_24h.explosion, degassing: s.degassing + a.counts_24h.degassing }), { explosion: 0, degassing: 0 });
  const geo = arr.elements.map((e) => ({ sid: e.sid, x: e.x_m, y: e.y_m }));

  const pmcc: StackedChart = {
    id: "pmcc",
    title: t("pmccTitle"),
    minHeight: 220,
    fallback: 320,
    footer: (
      <>
        <CorrLegend />
        <p className="mt-1">{t("pmccHint", { tol: formatNumber(arr.processing.baz_tolerance_deg) })}</p>
      </>
    ),
    render: (h) =>
      windows.isError ? (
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
          height={h}
        />
      ),
  };

  return (
    <Workspace
      title={t("overviewTitle")}
      controls={
        <>
          {vols.length > 1 && <Select aria-label={t("volcano")} width="auto" value={volcano} onChange={(e) => set("volcano", e.target.value)} options={vols.map((v) => ({ value: v.id, label: v.display_name }))} />}
          {mine.length > 1 && <Select aria-label={t("array")} width="auto" value={arr.id} onChange={(e) => set("array", e.target.value)} options={mine.map((a) => ({ value: a.id, label: a.label }))} />}
          <SegmentedControl
            label={t("range")}
            value={String(hours)}
            onChange={(h) => setHours(Number(h) as RangeH)}
            options={RANGES.map((h) => ({ value: String(h), label: t(`range${h}`) }))}
          />
        </>
      }
      side={{
        label: t("array"),
        storageKey: "infrasound.array",
        children: (
          <div className="flex flex-col gap-[var(--d-gap)]">
            <section>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-fg">{arr.label}</h2>
                {arr.simulated && <Badge tone="info">{t("simulated")}</Badge>}
              </div>
              <p className="mb-2 text-xs text-fg-muted">{t("arrayLine", { channel: arr.channel, n: arr.elements.length, aperture: formatNumber(Math.round(arr.aperture_m)) })}</p>
              <ArrayGeometry elements={geo} vent={arr.vent} label={t("geometryLabel", { array: arr.label })} />
              <dl className="mt-2 grid grid-cols-2 gap-x-[var(--d-gap)] gap-y-1 text-xs">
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
            </section>
            <section>
              <h2 className="text-sm font-semibold text-fg">{t("mapTitle")}</h2>
              <p className="mb-2 text-xs text-fg-muted">{t("mapHint")}</p>
              <ArrayMap data={{ volcanoes: vols.filter((v) => v.id === volcano), arrays: mine }} detections={dets} selected={arr.id} onSelect={(id) => set("array", id)} />
            </section>
          </div>
        ),
      }}
      bottom={{
        label: t("detectionsTitle"),
        storageKey: "infrasound.detections",
        children: detections.isError ? (
          <ErrorState error={detections.error} onRetry={() => detections.refetch()} />
        ) : dets.length === 0 ? (
          <p className="text-sm text-fg-muted">{t("noDetections")}</p>
        ) : (
          <>
            <p className="pb-1 text-xs text-fg-muted">{t("detectionsHint", { n: dets.length })}</p>
            <DetectionsTable rows={dets} arrays={names} />
          </>
        ),
      }}
    >
      {(arr.error || arr.missing.length > 0) && (
        <div className="shrink-0 lg:p-2">
          <Flashbar tone="warn" title={t("arrayProblem", { array: arr.label })}>
            {arr.error || t("missingElements", { list: arr.missing.join(", ") })}
          </Flashbar>
        </div>
      )}
      <dl className="flex shrink-0 flex-wrap items-baseline gap-x-[var(--d-gap-l)] gap-y-1 text-xs lg:border-b lg:border-line lg:bg-surface lg:px-[min(1rem,var(--d-pad))] lg:py-2">
        <Stat label={t("tileAlarm")} value={alarm ? t(`level_${alarm.level}`) : t("alarmNone")} hint={alarm ? alarm.detail : t("alarmNoneHint")} tone={alarm ? (alarm.level === "warning" ? "text-bad" : "text-warn") : "text-ok"} />
        <Stat label={t("tileExplosions")} value={formatNumber(counts.explosion)} hint={t("last24h")} />
        <Stat label={t("tileDegassing")} value={formatNumber(counts.degassing)} hint={t("last24h")} />
        <Stat
          label={t("tileLargest")}
          value={lastExp ? t("paAt1km", { pa: formatNumber(lastExp.reduced_pa, { maximumFractionDigits: 1 }) }) : "—"}
          hint={lastExp ? formatDateTime(lastExp.onset, { dateStyle: "short", timeStyle: "short" }) : t("noExplosion")}
        />
      </dl>
      <ChartStack charts={[pmcc]} enlarged={null} onEnlarge={() => undefined} />
    </Workspace>
  );
}

function Stat({ label, value, hint, tone = "text-fg" }: { label: string; value: string; hint: string; tone?: string }) {
  return (
    <div className="flex items-baseline gap-1.5">
      <dt className="text-fg-muted">{label}</dt>
      <dd className={`text-sm font-semibold tabular-nums ${tone}`}>{value}</dd>
      <dd className="text-fg-muted">{hint}</dd>
    </div>
  );
}

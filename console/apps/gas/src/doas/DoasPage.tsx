import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { formatDateTime, formatRelative, useNotify } from "@openkaldera/app-sdk";
import { Button, ChartStack, ConfirmDialog, EmptyState, ErrorState, Field, KeyValuePairs, Loading, SegmentedControl, Select, Textarea, useNow, type StackedChart } from "@openkaldera/ui";
import { useDailyFlux, useDeleteTraverse, useInstruments, useReviewScan, useScan, useScans, useThresholds, useTraverse, useTraverses } from "../api/client";
import { QUALITIES, type Quality, type Scan, type Traverse } from "../api/schemas";
import { FormDialog } from "../shared/FormDialog";
import { GasWorkspace, useGasPermissions, useGT, useVolcano } from "../shared/frame";
import { bearingText, num, QUALITY_COLOR, QualityBadge, SampleBadge, td, useWidth } from "../shared/ui";
import { ScanFan } from "../visual/ScanFan";
import { TimeStack } from "../visual/TimeStack";
import { TraversePath } from "../visual/TraversePath";

type Tab = "scans" | "traverses";

export function DoasPage() {
  const [params] = useSearchParams();
  return params.get("tab") === "traverses" ? <Traverses /> : <Scans />;
}

/** Scans or traverses, kept in the address. */
function SourceSwitch({ value }: { value: Tab }) {
  const t = useGT();
  const [params, setParams] = useSearchParams();
  const set = (v: Tab) => {
    const p = new URLSearchParams(params);
    p.set("tab", v);
    setParams(p, { replace: true });
  };
  return <SegmentedControl<Tab> label={t("doasTabs")} value={value} onChange={set} options={[{ value: "scans", label: t("tabScans") }, { value: "traverses", label: t("tabTraverses") }]} />;
}

function Scans() {
  const t = useGT();
  const { volcano } = useVolcano();
  const [params, setParams] = useSearchParams();
  const ins = useInstruments(volcano?.id ?? null);
  const scanners = (ins.data ?? []).filter((i) => i.kind === "scanning_doas");
  const instrument = scanners.find((i) => i.id === params.get("instrument")) ?? scanners[0] ?? null;
  const now = useNow(60_000);
  const from = useMemo(() => new Date(Math.floor(now / 600_000) * 600_000 - 24 * 3600_000).toISOString(), [now]);
  const scans = useScans(instrument?.id ?? null, from);
  const chosen = params.get("scan") ?? scans.data?.[0]?.id ?? null;
  const [enlarged, setEnlarged] = useState<string | null>(null);
  const [days, setDays] = useState(30);
  const set = (k: string, v: string) => {
    const p = new URLSearchParams(params);
    p.set(k, v);
    if (k === "instrument") p.delete("scan");
    setParams(p, { replace: true });
  };
  const strip = useScanStrip(scans.data ?? [], chosen, (id) => set("scan", id));
  const scan = useScanChart(chosen, now);
  const daily: StackedChart = {
    id: "daily",
    title: t("dailyTitle"),
    weight: 1.2,
    minHeight: 180,
    fallback: 300,
    actions: <Select aria-label={t("period")} width="auto" value={String(days)} onChange={(e) => setDays(Number(e.target.value))} options={[14, 30, 90].map((n) => ({ value: String(n), label: t("lastDays", { n }) }))} />,
    footer: t("monthKey"),
    render: (h) => volcano && <Daily volcano={volcano.id} days={days} height={h} />,
  };
  const charts = [...(scans.data?.length ? [strip, ...(scan ? [scan] : [])] : []), daily];
  return (
    <GasWorkspace
      title={t("doasTitle")}
      controls={
        <>
          <SourceSwitch value="scans" />
          {instrument && <Select aria-label={t("instrument")} width="auto" value={instrument.id} onChange={(e) => set("instrument", e.target.value)} options={scanners.map((s) => ({ value: s.id, label: s.display_name }))} />}
          {instrument?.origin === "sample" && <SampleBadge />}
          {instrument?.scan && <span className="text-xs text-fg-muted">{t("geometryLine", { bearing: bearingText(instrument.scan.plane_bearing_deg), from: num(instrument.scan.min_angle_deg), to: num(instrument.scan.max_angle_deg), step: num(instrument.scan.step_deg, 1) })}</span>}
        </>
      }
    >
      {ins.error ? <ErrorState error={ins.error} onRetry={() => void ins.refetch()} /> : !ins.data ? <Loading label={t("loading")} /> : !instrument ? (
        <EmptyState title={t("noScanners")} description={t("noScannersBody")} headingLevel={2} />
      ) : (
        <>
          {scans.error ? <ErrorState error={scans.error} onRetry={() => void scans.refetch()} /> : !scans.data ? <Loading label={t("loading")} /> : scans.data.length === 0 && <EmptyState title={t("noScans")} description={t("noScansBody")} headingLevel={2} />}
          <ChartStack charts={charts} enlarged={enlarged} onEnlarge={setEnlarged} />
        </>
      )}
    </GasWorkspace>
  );
}

/** The last day's scans as a row of bars, one per scan, its height the flux and its colour the quality. */
function useScanStrip(scans: Scan[], chosen: string | null, onChoose: (id: string) => void): StackedChart {
  const t = useGT();
  const list = [...scans].reverse();
  const max = Math.max(1, ...list.map((s) => s.flux_t_d + s.flux_err_t_d));
  const at = (s: Scan) => formatDateTime(s.started_at, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return {
    id: "strip",
    title: t("stripTitle", { n: scans.length }),
    weight: 0.6,
    minHeight: 76,
    fallback: 130,
    actions: (
      <div className="flex flex-wrap items-center gap-x-[var(--d-gap-s)] gap-y-1 text-xs text-fg-muted">
        <span>{t("stripKey")}</span>
        <ul className="flex items-center gap-[var(--d-gap-s)]" aria-label={t("stripQuality")}>
          {QUALITIES.map((q) => (
            <li key={q} className="inline-flex items-center gap-1.5">
              <span aria-hidden className="inline-block size-2.5 rounded-sm" style={{ background: QUALITY_COLOR[q], opacity: q === "poor" ? 0.55 : 0.9 }} />
              {t(`q_${q}`)}
            </li>
          ))}
        </ul>
      </div>
    ),
    render: (h) => (
      <>
      <div style={{ height: h - 20 }} className="flex items-end gap-px overflow-x-auto p-0.5" role="list" aria-label={t("stripTitle", { n: scans.length })}>
        {list.map((s) => (
          <div role="listitem" key={s.id} className="flex h-full min-w-2 flex-1 items-end">
            <button type="button" onClick={() => onChoose(s.id)} aria-pressed={chosen === s.id}
              aria-label={t("scanButton", { time: formatDateTime(s.started_at, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }), flux: num(s.flux_t_d), quality: t(`q_${s.quality}`) })}
              className={`w-full rounded-t-sm focus-visible:outline-2 focus-visible:outline-accent ${chosen === s.id ? "ring-2 ring-accent" : ""}`}
              style={{ height: `${Math.max(4, (s.flux_t_d / max) * 100)}%`, background: QUALITY_COLOR[s.quality], opacity: s.quality === "poor" ? 0.55 : 0.9 }} />
          </div>
        ))}
      </div>
      <div className="flex justify-between text-xs text-fg-subtle">
        <span>{at(list[0]!)}</span>
        <span>{at(list[list.length - 1]!)}</span>
      </div>
      </>
    ),
  };
}

/** The chosen scan as a chart: its fan and profile beside its numbers. */
function useScanChart(id: string | null, now: number): StackedChart | null {
  const t = useGT();
  const q = useScan(id);
  const perms = useGasPermissions();
  const [review, setReview] = useState(false);
  if (!id) return null;
  const base = { id: "scan", weight: 2, minHeight: 260, fallback: 452 };
  if (q.error) return { ...base, title: t("scan"), render: () => <ErrorState error={q.error} onRetry={() => void q.refetch()} /> };
  if (!q.data) return { ...base, title: t("scan"), render: () => <Loading label={t("loading")} /> };
  const { scan, profile, geometry } = q.data;
  return {
    ...base,
    title: t("scanTitle", { time: formatDateTime(scan.started_at, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) }),
    actions: (
        <div className="flex flex-wrap items-center gap-2">
          <QualityBadge q={scan.quality} />
          {perms.can("gas.data.review") && <Button size="sm" onClick={() => setReview(true)}>{t("reviewQuality")}</Button>}
        </div>
    ),
    render: (h) => (
      <div className="grid gap-[var(--d-gap-l)] lg:grid-cols-[minmax(0,1fr)_22rem]">
        {scan.has_profile ? <ScanFan height={h} scan={scan} profile={profile} geometry={geometry} /> : <p className="text-sm text-fg-muted">{t("noProfile")}</p>}
        <div style={{ maxHeight: h }} className="flex flex-col gap-[var(--d-gap-s)] overflow-y-auto">
          <KeyValuePairs columns={2} items={[
            { label: t("so2Flux"), value: `${num(scan.flux_t_d)} ± ${num(scan.flux_err_t_d)} t/d` },
            { label: t("fluxKgs"), value: `${num(scan.flux_kg_s, 2)} kg/s` },
            { label: t("plumeSpeed"), value: `${num(scan.plume_speed_ms, 1)} m/s · ${t(`ss_${scan.speed_source}` as "ss_wind_model")}` },
            { label: t("plumeDirection"), value: bearingText(scan.plume_direction_deg) },
            { label: t("plumeHeight"), value: `${num(scan.plume_height_m)} m` },
            { label: t("completeness"), value: `${num(scan.completeness * 100)} %` },
            { label: t("peakColumn"), value: scan.peak_column_ppmm === null ? "—" : `${num(scan.peak_column_ppmm)} ppm·m` },
            { label: t("autoQuality"), value: t(`q_${scan.auto_quality}`) },
          ]} />
          {scan.review && <p className="rounded-md bg-surface-2 px-[min(0.75rem,var(--d-pad))] py-2 text-sm text-fg">{t("reviewedBy", { by: scan.review.by, when: formatRelative(scan.review.at, now), note: scan.review.note || "—" })}</p>}
          <p className="text-xs text-fg-muted">{t("fluxMethod")}</p>
        </div>
        {review && <ReviewDialog open onClose={() => setReview(false)} id={scan.id} current={scan.quality} />}
      </div>
    ),
  };
}

function ReviewDialog({ open, onClose, id, current }: { open: boolean; onClose: () => void; id: string; current: Quality }) {
  const t = useGT();
  const notify = useNotify();
  const m = useReviewScan();
  const [q, setQ] = useState<Quality>(current);
  const [note, setNote] = useState("");
  return (
    <FormDialog open={open} title={t("reviewQuality")} description={t("reviewScanBody")} submitLabel={t("save")} pending={m.isPending} error={m.error}
      onClose={() => { m.reset(); onClose(); }}
      onSubmit={() => m.mutate({ id, quality: q, note }, { onSuccess: () => { notify({ type: "success", header: t("reviewSaved") }); onClose(); } })}>
      <Field label={t("quality")}><Select value={q} onChange={(e) => setQ(e.target.value as Quality)} options={QUALITIES.map((x) => ({ value: x, label: t(`q_${x}`) }))} /></Field>
      <Field label={t("note")} hint={t("reviewNoteHint")}><Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={500} /></Field>
    </FormDialog>
  );
}

function Daily({ volcano, days, height }: { volcano: string; days: number; height: number }) {
  const t = useGT();
  const d = useDailyFlux(volcano, days);
  const th = useThresholds(volcano);
  if (d.error) return <ErrorState error={d.error} onRetry={() => void d.refetch()} />;
  if (!d.data) return <Loading label={t("loading")} />;
  return (
    <TimeStack height={height} label={t("dailyTitle")} days={d.data.map((x) => x.day)} panels={[
          { id: "flux", kind: "bars", label: t("so2Flux"), unit: "t/d", color: "var(--gs-so2)", values: d.data.map((x) => x.mean_t_d), err: d.data.map((x) => x.err_t_d), dots: d.data.map((x) => x.traverse_t_d),
            thresholds: th.data ? [{ value: th.data.flux_watch_t_d, label: t("level_watch"), tone: "warn" }, { value: th.data.flux_warning_t_d, label: t("level_warning"), tone: "bad" }] : [] },
          { id: "n", kind: "bars", label: t("scansUsed"), unit: "", color: "var(--c-fg-subtle)", values: d.data.map((x) => x.used) },
        ]} />
  );
}

function Traverses() {
  const t = useGT();
  const { volcano } = useVolcano();
  const list = useTraverses(volcano?.id ?? null);
  const [params, setParams] = useSearchParams();
  const chosen = params.get("traverse") ?? list.data?.[0]?.id ?? null;
  const pick = (id: string) => {
    const p = new URLSearchParams(params);
    p.set("traverse", id);
    setParams(p, { replace: true });
  };
  return (
    <GasWorkspace
      title={t("doasTitle")}
      controls={<SourceSwitch value="traverses" />}
      side={list.data?.length ? {
        label: t("tabTraverses"),
        storageKey: "gas.doas.traverses",
        children: (
          <ul className="flex flex-col gap-2" aria-label={t("tabTraverses")}>
            {list.data.map((x) => (
              <li key={x.id}>
                <button type="button" aria-pressed={chosen === x.id} onClick={() => pick(x.id)}
                  className={`w-full rounded-lg border p-[min(0.75rem,var(--d-pad))] text-start ${chosen === x.id ? "border-accent bg-accent-soft" : "border-line bg-surface hover:bg-surface-2"}`}>
                  <span className="block text-sm font-semibold text-fg">{formatDateTime(x.started_at, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}</span>
                  <span className="block text-sm text-fg-muted">{`${td(x.flux_t_d)} · ${t("km", { v: num(x.length_km, 1) })}`}</span>
                </button>
              </li>
            ))}
          </ul>
        ),
      } : undefined}
    >
      {list.error ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : !list.data || !volcano ? <Loading label={t("loading")} /> : list.data.length === 0 ? (
        <EmptyState title={t("noTraverses")} description={t("noTraversesBody")} headingLevel={2} />
      ) : chosen && <TraverseDetail id={chosen} volcano={volcano} />}
    </GasWorkspace>
  );
}

function TraverseDetail({ id, volcano }: { id: string; volcano: { lon: number; lat: number; name: string } }) {
  const t = useGT();
  const q = useTraverse(id);
  const perms = useGasPermissions();
  const notify = useNotify();
  const del = useDeleteTraverse();
  const [confirm, setConfirm] = useState(false);
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Loading label={t("loading")} />;
  const x: Traverse = q.data;
  return (
    <>
      <ChartStack
        enlarged={null}
        onEnlarge={() => undefined}
        charts={[{
          id: "traverse",
          title: t("traverseTitle", { flux: num(x.flux_t_d), err: num(x.flux_err_t_d) }),
          minHeight: 320,
          fallback: 448,
          actions: (
            <>
              {x.origin === "sample" && <SampleBadge />}
              {perms.can("gas.data.import") && <Button size="sm" variant="danger" onClick={() => setConfirm(true)}>{t("delete")}</Button>}
            </>
          ),
          footer: (
            <>
              <KeyValuePairs columns={4} items={[
                { label: t("plumeSpeed"), value: `${num(x.plume_speed_ms, 1)} m/s` },
                { label: t("plumeDirection"), value: bearingText(x.plume_direction_deg) },
                { label: t("length"), value: `${num(x.length_km, 1)} km` },
                { label: t("points"), value: String(x.points?.length ?? 0) },
              ]} />
              {x.notes && <p className="mt-2">{x.notes}</p>}
            </>
          ),
          render: (h) => <TraverseChart traverse={x} summit={volcano} height={h} />,
        }]}
      />
      <ConfirmDialog open={confirm} title={t("deleteTraverse")} description={t("deleteTraverseBody")} confirmLabel={t("delete")} busy={del.isPending} error={del.error}
        onCancel={() => setConfirm(false)} onConfirm={() => del.mutate(x.id, { onSuccess: () => { notify({ type: "success", header: t("deleted") }); setConfirm(false); } })} />
    </>
  );
}

function TraverseChart({ traverse, summit, height }: { traverse: Traverse; summit: { lon: number; lat: number; name: string }; height: number }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  return <div ref={ref}><TraversePath traverse={traverse} summit={summit} width={Math.max(300, w || 600)} height={height} /></div>;
}

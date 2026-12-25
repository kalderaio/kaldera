import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { formatDateTime, formatRelative, useNotify } from "@kalderaio/app-sdk";
import { Button, ConfirmDialog, EmptyState, ErrorState, Field, KeyValuePairs, Loading, Select, Tabs, Textarea, useNow } from "@kalderaio/ui";
import { useDailyFlux, useDeleteTraverse, useInstruments, useReviewScan, useScan, useScans, useThresholds, useTraverse, useTraverses } from "../api/client";
import { QUALITIES, type Quality, type Scan, type Traverse } from "../api/schemas";
import { FormDialog } from "../shared/FormDialog";
import { GasPage, useGasPermissions, useGT, useVolcano } from "../shared/frame";
import { bearingText, num, Panel, QUALITY_COLOR, QualityBadge, SampleBadge, td, useWidth } from "../shared/ui";
import { ScanFan } from "../visual/ScanFan";
import { TimeStack } from "../visual/TimeStack";
import { TraversePath } from "../visual/TraversePath";

type Tab = "scans" | "traverses";

export function DoasPage() {
  const t = useGT();
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get("tab") === "traverses" ? "traverses" : "scans";
  const setTab = (v: Tab) => {
    const p = new URLSearchParams(params);
    p.set("tab", v);
    setParams(p, { replace: true });
  };
  return (
    <GasPage title={t("doasTitle")} description={t("doasDescription")}>
      <div className="flex flex-col gap-[var(--d-gap)]">
        <Tabs label={t("doasTabs")} panelId="gs-doas" value={tab} onChange={setTab} tabs={[{ id: "scans", label: t("tabScans") }, { id: "traverses", label: t("tabTraverses") }]} />
        <div role="tabpanel" id="gs-doas" aria-labelledby={`gs-doas-tab-${tab}`}>{tab === "scans" ? <Scans /> : <Traverses />}</div>
      </div>
    </GasPage>
  );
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
  const set = (k: string, v: string | null) => {
    const p = new URLSearchParams(params);
    if (v === null) p.delete(k);
    else p.set(k, v);
    if (k === "instrument") p.delete("scan");
    setParams(p, { replace: true });
  };
  if (ins.error) return <ErrorState error={ins.error} onRetry={() => void ins.refetch()} />;
  if (!ins.data) return <Loading label={t("loading")} />;
  if (!instrument) return <EmptyState title={t("noScanners")} description={t("noScannersBody")} headingLevel={2} />;
  return (
    <div className="flex flex-col gap-[var(--d-gap-l)]">
      <div className="flex flex-wrap items-center gap-[var(--d-gap-s)]">
        <Select aria-label={t("instrument")} width="auto" value={instrument.id} onChange={(e) => set("instrument", e.target.value)} options={scanners.map((s) => ({ value: s.id, label: s.display_name }))} />
        {instrument.origin === "sample" && <SampleBadge />}
        {instrument.scan && <span className="text-xs text-fg-muted">{t("geometryLine", { bearing: bearingText(instrument.scan.plane_bearing_deg), from: num(instrument.scan.min_angle_deg), to: num(instrument.scan.max_angle_deg), step: num(instrument.scan.step_deg, 1) })}</span>}
      </div>
      {scans.error ? <ErrorState error={scans.error} onRetry={() => void scans.refetch()} /> : !scans.data ? <Loading label={t("loading")} /> : scans.data.length === 0 ? (
        <EmptyState title={t("noScans")} description={t("noScansBody")} headingLevel={2} />
      ) : (
        <>
          <ScanStrip scans={scans.data} chosen={chosen} onChoose={(id) => set("scan", id)} />
          {chosen && <ScanDetail id={chosen} now={now} />}
        </>
      )}
      {volcano && <DailyPanel volcano={volcano.id} />}
    </div>
  );
}

/** The last day's scans as a row of bars, one per scan, its height the flux and its colour the quality. */
function ScanStrip({ scans, chosen, onChoose }: { scans: Scan[]; chosen: string | null; onChoose: (id: string) => void }) {
  const t = useGT();
  const list = [...scans].reverse();
  const max = Math.max(1, ...list.map((s) => s.flux_t_d + s.flux_err_t_d));
  return (
    <Panel id="gs-strip" title={t("stripTitle", { n: scans.length })} actions={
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
    }>
      <div className="flex h-28 items-end gap-px overflow-x-auto pb-1" role="list" aria-label={t("stripTitle", { n: scans.length })}>
        {list.map((s) => (
          <div role="listitem" key={s.id} className="flex h-full min-w-2 flex-1 items-end">
            <button type="button" onClick={() => onChoose(s.id)} aria-pressed={chosen === s.id}
              aria-label={t("scanButton", { time: formatDateTime(s.started_at, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }), flux: num(s.flux_t_d), quality: t(`q_${s.quality}`) })}
              className={`w-full rounded-t-sm focus-visible:outline-2 focus-visible:outline-accent ${chosen === s.id ? "ring-2 ring-accent" : ""}`}
              style={{ height: `${Math.max(4, (s.flux_t_d / max) * 100)}%`, background: QUALITY_COLOR[s.quality], opacity: s.quality === "poor" ? 0.55 : 0.9 }} />
          </div>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-xs text-fg-subtle">
        <span>{formatDateTime(list[0]!.started_at, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}</span>
        <span>{formatDateTime(list[list.length - 1]!.started_at, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}</span>
      </div>
    </Panel>
  );
}

function ScanDetail({ id, now }: { id: string; now: number }) {
  const t = useGT();
  const q = useScan(id);
  const perms = useGasPermissions();
  const [review, setReview] = useState(false);
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Loading label={t("loading")} />;
  const { scan, profile, geometry } = q.data;
  return (
    <Panel id="gs-scan" title={t("scanTitle", { time: formatDateTime(scan.started_at, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) })}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <QualityBadge q={scan.quality} />
          {perms.can("gas.data.review") && <Button size="sm" onClick={() => setReview(true)}>{t("reviewQuality")}</Button>}
        </div>
      }>
      <div className="grid gap-[var(--d-gap-l)] xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        {scan.has_profile ? <ScanFan scan={scan} profile={profile} geometry={geometry} /> : <p className="text-sm text-fg-muted">{t("noProfile")}</p>}
        <div className="flex flex-col gap-[var(--d-gap-s)]">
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
      </div>
      <ReviewDialog open={review} onClose={() => setReview(false)} id={scan.id} current={scan.quality} />
    </Panel>
  );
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

function DailyPanel({ volcano }: { volcano: string }) {
  const t = useGT();
  const [days, setDays] = useState(30);
  const d = useDailyFlux(volcano, days);
  const th = useThresholds(volcano);
  return (
    <Panel id="gs-daily" title={t("dailyTitle")} actions={
      <Select aria-label={t("period")} width="auto" value={String(days)} onChange={(e) => setDays(Number(e.target.value))} options={[14, 30, 90].map((n) => ({ value: String(n), label: t("lastDays", { n }) }))} />
    }>
      {!d.data ? <Loading label={t("loading")} /> : (
        <TimeStack label={t("dailyTitle")} days={d.data.map((x) => x.day)} panels={[
          { id: "flux", kind: "bars", label: t("so2Flux"), unit: "t/d", color: "var(--gs-so2)", values: d.data.map((x) => x.mean_t_d), err: d.data.map((x) => x.err_t_d), dots: d.data.map((x) => x.traverse_t_d),
            thresholds: th.data ? [{ value: th.data.flux_watch_t_d, label: t("level_watch"), tone: "warn" }, { value: th.data.flux_warning_t_d, label: t("level_warning"), tone: "bad" }] : [] },
          { id: "n", kind: "bars", label: t("scansUsed"), unit: "", color: "var(--c-fg-subtle)", values: d.data.map((x) => x.used) },
        ]} />
      )}
      <p className="mt-2 text-xs text-fg-muted">{t("monthKey")}</p>
    </Panel>
  );
}

function Traverses() {
  const t = useGT();
  const { volcano } = useVolcano();
  const list = useTraverses(volcano?.id ?? null);
  const [params, setParams] = useSearchParams();
  const chosen = params.get("traverse") ?? list.data?.[0]?.id ?? null;
  if (list.error) return <ErrorState error={list.error} onRetry={() => void list.refetch()} />;
  if (!list.data || !volcano) return <Loading label={t("loading")} />;
  if (list.data.length === 0) return <EmptyState title={t("noTraverses")} description={t("noTraversesBody")} headingLevel={2} />;
  return (
    <div className="grid gap-[var(--d-gap-l)] xl:grid-cols-[18rem_minmax(0,1fr)]">
      <ul className="flex flex-col gap-2" aria-label={t("tabTraverses")}>
        {list.data.map((x) => (
          <li key={x.id}>
            <button type="button" aria-pressed={chosen === x.id} onClick={() => { const p = new URLSearchParams(params); p.set("traverse", x.id); setParams(p, { replace: true }); }}
              className={`w-full rounded-lg border p-[min(0.75rem,var(--d-pad))] text-start ${chosen === x.id ? "border-accent bg-accent-soft" : "border-line bg-surface hover:bg-surface-2"}`}>
              <span className="block text-sm font-semibold text-fg">{formatDateTime(x.started_at, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}</span>
              <span className="block text-sm text-fg-muted">{`${td(x.flux_t_d)} · ${t("km", { v: num(x.length_km, 1) })}`}</span>
            </button>
          </li>
        ))}
      </ul>
      {chosen && <TraverseDetail id={chosen} volcano={volcano} />}
    </div>
  );
}

function TraverseDetail({ id, volcano }: { id: string; volcano: { lon: number; lat: number; name: string } }) {
  const t = useGT();
  const q = useTraverse(id);
  const perms = useGasPermissions();
  const notify = useNotify();
  const del = useDeleteTraverse();
  const [confirm, setConfirm] = useState(false);
  const [ref, w] = useWidth<HTMLDivElement>();
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Loading label={t("loading")} />;
  const x: Traverse = q.data;
  return (
    <Panel id="gs-trav" title={t("traverseTitle", { flux: num(x.flux_t_d), err: num(x.flux_err_t_d) })} actions={
      <div className="flex items-center gap-2">
        {x.origin === "sample" && <SampleBadge />}
        {perms.can("gas.data.import") && <Button size="sm" variant="danger" onClick={() => setConfirm(true)}>{t("delete")}</Button>}
      </div>
    }>
      <div ref={ref}><TraversePath traverse={x} summit={volcano} width={Math.max(300, w || 600)} /></div>
      <KeyValuePairs columns={4} items={[
        { label: t("plumeSpeed"), value: `${num(x.plume_speed_ms, 1)} m/s` },
        { label: t("plumeDirection"), value: bearingText(x.plume_direction_deg) },
        { label: t("length"), value: `${num(x.length_km, 1)} km` },
        { label: t("points"), value: String(x.points?.length ?? 0) },
      ]} />
      {x.notes && <p className="mt-2 text-sm text-fg-muted">{x.notes}</p>}
      <ConfirmDialog open={confirm} title={t("deleteTraverse")} description={t("deleteTraverseBody")} confirmLabel={t("delete")} busy={del.isPending} error={del.error}
        onCancel={() => setConfirm(false)} onConfirm={() => del.mutate(x.id, { onSuccess: () => { notify({ type: "success", header: t("deleted") }); setConfirm(false); } })} />
    </Panel>
  );
}

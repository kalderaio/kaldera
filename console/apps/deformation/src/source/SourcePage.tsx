/**
 * Where is the pressure source, how deep, and how fast is it growing? Model runs of the service (a Mogi point
 * source fitted to the velocities of a window): observed against modelled vectors on the map, the parameters with
 * their uncertainties, residuals per station. Analysts run models; a reviewer chooses the one the overview quotes.
 */
import { useState } from "react";
import { Pencil, Play, Star, Trash2 } from "lucide-react";
import { useNotify } from "@kalderaio/app-sdk";
import { Badge, Button, Card, CardHeader, Checkbox, ConfirmDialog, EmptyState, ErrorState, Field, Input, Loading, Select, Table, Td, Textarea, Th } from "@kalderaio/ui";
import { useDeleteModel, useModels, usePatchModel, usePreferModel, useRunModel } from "../api/client";
import { REFERENCE_GLOBAL, type ModelRun } from "../api/schemas";
import { day, dayTime, isoDay, plain, pm, signed, volume } from "../shared/format";
import { DfmWorkspace, ExportMenu, RangeControl, ReferenceControl, useDfmPermissions, useDT } from "../shared/frame";
import { FormDialog } from "../shared/FormDialog";
import { downloadCsv, downloadPng, downloadSvg, figure } from "../shared/exportFigure";
import { useDfmNetwork } from "../shared/useNetwork";
import { useWorkspace } from "../shared/useWorkspace";
import { VectorMap } from "../shared/VectorMap";

export function SourcePage() {
  const t = useDT();
  const ws = useWorkspace();
  const net = useDfmNetwork();
  const perms = useDfmPermissions();
  const models = useModels();
  const notify = useNotify();
  const prefer = usePreferModel();
  const del = useDeleteModel();
  const [running, setRunning] = useState(false);
  const [editing, setEditing] = useState<ModelRun | null>(null);
  const [deleting, setDeleting] = useState<ModelRun | null>(null);
  const list = models.data ?? [];
  const run = list.find((m) => m.id === ws.params.get("run")) ?? list.find((m) => m.preferred) ?? list[0] ?? null;

  const toolbar = (
    <>
      <RangeControl />
      {net.data && <ReferenceControl stations={net.data.stations} />}
    </>
  );
  const actions = (
    <>
      {perms.can("deformation.models.run") && (
        <Button size="sm" variant="primary" onClick={() => setRunning(true)}>
          <Play aria-hidden className="size-4" />
          {t("runModel")}
        </Button>
      )}
      <ExportMenu
        items={[
          { label: t("exportResidualsCsv"), disabled: !run, run: () => run && downloadCsv(`model-${run.id}.csv`, residualRows(run)) },
          { label: t("exportMapSvg"), run: () => { const f = figure("model-map"); if (f) downloadSvg(`model-${run?.id}.svg`, f); } },
          { label: t("exportMapPng"), run: () => { const f = figure("model-map"); if (f) downloadPng(`model-${run?.id}.png`, f); } },
        ]}
      />
    </>
  );

  return (
    <DfmWorkspace title={t("navModel")} about={{ question: t("modelQuestion"), body: t("modelDescription") }} actions={actions} toolbar={toolbar} busy={models.isFetching}>
      {models.isPending || net.isPending ? (
        <Loading label={t("loading")} />
      ) : models.isError ? (
        <ErrorState error={models.error} onRetry={() => models.refetch()} />
      ) : !run || !net.data ? (
        <EmptyState title={t("noModels")} description={t("noModelsHint")} action={perms.can("deformation.models.run") ? <Button variant="primary" onClick={() => setRunning(true)}>{t("runModel")}</Button> : undefined} />
      ) : (
        <div className="grid gap-[var(--d-gap)] lg:h-full lg:grid-cols-[minmax(0,1fr)_24rem] lg:gap-0">
          <div className="flex min-w-0 flex-col gap-[var(--d-gap)] lg:min-h-0 lg:overflow-y-auto lg:p-[min(0.75rem,var(--d-pad))]">
            <Card>
              <CardHeader title={t("modelMapTitle", { title: run.title })} description={t("modelMapHint", { from: day(run.from), to: day(run.to), reference: run.reference })} />
              <div className="p-[min(1rem,var(--d-pad))]">
                <VectorMap
                  label={t("modelMapTitle", { title: run.title })}
                  figureId="model-map"
                  volcano={net.data.volcano}
                  stations={net.data.stations.filter((s) => run.stations.includes(s.code) || s.code === run.reference)}
                  vectors={run.observed}
                  modelled={run.predicted.map((p) => ({ ...p, se: 0, sn: 0, su: 0 }))}
                  source={{ lon: run.source.lon, lat: run.source.lat, depth_km: run.source.depth_km, label: t("sourceLabel", { depth: plain(run.source.depth_km, 1) }) }}
                />
              </div>
            </Card>
            <ResidualsCard run={run} />
          </div>
            <div className="flex min-w-0 flex-col gap-[var(--d-gap)] lg:min-h-0 lg:overflow-y-auto lg:border-s lg:border-line lg:p-[min(0.75rem,var(--d-pad))]">
              <Card>
                <CardHeader
                  title={run.title}
                  description={t("runBy", { who: run.created_by, date: dayTime(run.created_at) })}
                  actions={run.preferred ? <Badge tone="ok"><Star aria-hidden className="size-3" />{t("preferred")}</Badge> : undefined}
                />
                <dl className="grid grid-cols-2 gap-x-[var(--d-gap)] gap-y-[var(--d-gap-s)] px-[min(1rem,var(--d-pad))] py-[min(0.75rem,var(--d-pad))] text-sm">
                  <Param label={t("depth")} value={t("kmValue", { value: pm(run.source.depth_km, run.source.sigma.depth_km, 2).replace("+", "") })} />
                  <Param label={t("volumeRate")} value={t("volumeValue", { value: `${volume(run.source.dv_m3_per_yr)} ± ${plain(run.source.sigma.dv_m3_per_yr / 1e6, 2)}` })} />
                  <Param label={t("eastOfSummit")} value={t("kmValue", { value: pm(run.source.east_km, run.source.sigma.east_km, 2) })} />
                  <Param label={t("northOfSummit")} value={t("kmValue", { value: pm(run.source.north_km, run.source.sigma.north_km, 2) })} />
                  <Param label={t("wrms")} value={t("mmYrValue", { value: plain(run.fit.wrms_mm_yr) })} />
                  <Param label={t("chi2")} value={plain(run.fit.chi2r, 2)} />
                </dl>
                <div className="border-t border-line px-[min(1rem,var(--d-pad))] py-[min(0.75rem,var(--d-pad))]">
                  <p aria-hidden className="mb-1 text-xs text-fg-muted">{t("varianceReduction", { value: Math.round(run.fit.variance_reduction * 100) })}</p>
                  <div role="img" aria-label={t("varianceReduction", { value: Math.round(run.fit.variance_reduction * 100) })} className="h-3 w-full overflow-hidden rounded-md bg-surface-2">
                    <div className={`h-full rounded-md ${run.fit.variance_reduction > 0.8 ? "bg-ok" : run.fit.variance_reduction > 0.5 ? "bg-warn" : "bg-bad"}`} style={{ width: `${Math.max(2, Math.round(Math.max(0, run.fit.variance_reduction) * 100))}%` }} />
                  </div>
                </div>
                <p className="border-t border-line px-[min(1rem,var(--d-pad))] py-2 text-xs text-fg-muted">{run.method}</p>
                {run.notes && <p className="border-t border-line px-[min(1rem,var(--d-pad))] py-2 text-sm text-fg">{run.notes}</p>}
                {(!run.preferred || perms.can("deformation.models.run")) && (
                <div className="flex flex-wrap gap-2 border-t border-line px-[min(1rem,var(--d-pad))] py-[min(0.75rem,var(--d-pad))]">
                  {!run.preferred && (
                    <Button size="sm" variant="secondary" disabled={!perms.can("deformation.models.prefer")} disabledReason={perms.reason("deformation.models.prefer")} loading={prefer.isPending} onClick={() => prefer.mutate(run.id, { onSuccess: () => notify({ type: "success", header: t("preferredSet", { title: run.title }) }) })}>
                      <Star aria-hidden className="size-4" />
                      {t("makePreferred")}
                    </Button>
                  )}
                  {perms.can("deformation.models.run") && (
                    <>
                      <Button size="sm" variant="ghost" onClick={() => setEditing(run)}>
                        <Pencil aria-hidden className="size-4" />
                        {t("edit")}
                      </Button>
                      <Button size="sm" variant="danger" disabled={run.preferred} disabledReason={run.preferred ? t("cannotDeletePreferred") : undefined} onClick={() => setDeleting(run)}>
                        <Trash2 aria-hidden className="size-4" />
                        {t("delete")}
                      </Button>
                    </>
                  )}
                </div>
                )}
              </Card>
              <Card>
                <CardHeader title={t("runsTitle", { count: list.length })} />
                <ul className="max-h-80 divide-y divide-line overflow-auto">
                  {list.map((m) => (
                    <li key={m.id}>
                      <button type="button" aria-pressed={m.id === run.id} onClick={() => ws.set({ run: m.id })} className={`flex w-full items-center gap-[var(--d-gap-s)] px-[min(1rem,var(--d-pad))] py-2.5 text-start text-sm focus-visible:outline-2 focus-visible:outline-accent ${m.id === run.id ? "bg-accent-soft" : "hover:bg-surface-2"}`}>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium text-fg">{m.title}</span>
                          <span className="block text-xs text-fg-muted">{t("runLine", { from: day(m.from), to: day(m.to), depth: plain(m.source.depth_km, 1), volume: volume(m.source.dv_m3_per_yr) })}</span>
                        </span>
                        {m.preferred && <Star aria-label={t("preferred")} className="size-4 shrink-0 text-ok" />}
                      </button>
                    </li>
                  ))}
                </ul>
              </Card>
            </div>
        </div>
      )}
      {running && net.data && (
        <RunDialog
          stations={net.data.monitoring.map((s) => s.code)}
          references={net.data.stations.map((s) => s.code)}
          defaults={{ from: ws.range.from, to: ws.range.to, reference: ws.reference }}
          onClose={() => setRunning(false)}
          onDone={(m) => ws.set({ run: m.id })}
        />
      )}
      {editing && <EditDialog run={editing} onClose={() => setEditing(null)} />}
      <ConfirmDialog
        open={!!deleting}
        title={t("deleteRunTitle")}
        description={deleting ? t("deleteRunBody", { title: deleting.title }) : undefined}
        confirmLabel={t("delete")}
        busy={del.isPending}
        error={del.error}
        onCancel={() => setDeleting(null)}
        onConfirm={() => deleting && del.mutate(deleting.id, { onSuccess: () => { notify({ type: "success", header: t("runDeleted", { title: deleting.title }) }); setDeleting(null); ws.set({ run: "" }); } })}
      />
    </DfmWorkspace>
  );
}

function ResidualsCard({ run }: { run: ModelRun }) {
  const t = useDT();
  return (
    <Card>
      <CardHeader title={t("residualsTitle")} description={t("residualsHint")} />
      <div className="overflow-x-auto">
        <Table label={t("residualsTitle")}>
          <thead>
            <tr>
              <Th>{t("colStation")}</Th>
              <Th>{t("colObserved")}</Th>
              <Th>{t("colModelled")}</Th>
              <Th>{t("colResidual")}</Th>
              <Th>{t("colMisfit")}</Th>
            </tr>
          </thead>
          <tbody>
            {run.observed.map((o) => {
              const p = run.predicted.find((x) => x.station === o.station);
              const r = run.residuals.find((x) => x.station === o.station);
              if (!p || !r) return null;
              return (
                <tr key={o.station}>
                  <Td><span className="font-medium">{o.station}</span></Td>
                  <Td><span className="tabular-nums">{t("enuValue", { e: signed(o.ve), n: signed(o.vn), u: signed(o.vu) })}</span></Td>
                  <Td><span className="tabular-nums">{t("enuValue", { e: signed(p.ve), n: signed(p.vn), u: signed(p.vu) })}</span></Td>
                  <Td><span className="tabular-nums">{t("enuValue", { e: signed(r.ve), n: signed(r.vn), u: signed(r.vu) })}</span></Td>
                  <Td>
                    <span className="inline-flex items-center gap-2 tabular-nums">
                      {plain(r.normalised, 2)}
                      {r.normalised > 2 && <Badge tone="warn">{t("poorFit")}</Badge>}
                    </span>
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      </div>
      <p className="border-t border-line px-[min(1rem,var(--d-pad))] py-2 text-xs text-fg-muted">{t("residualUnits")}</p>
    </Card>
  );
}

function Param({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-fg-muted">{label}</dt>
      <dd className="font-semibold tabular-nums text-fg">{value}</dd>
    </div>
  );
}

function residualRows(m: ModelRun): unknown[][] {
  return [
    ["model", "station", "obs_ve", "obs_vn", "obs_vu", "se", "sn", "su", "mod_ve", "mod_vn", "mod_vu", "res_ve", "res_vn", "res_vu", "normalised", "source_lon", "source_lat", "depth_km", "dv_m3_per_yr"],
    ...m.observed.map((o) => {
      const p = m.predicted.find((x) => x.station === o.station);
      const r = m.residuals.find((x) => x.station === o.station);
      return [m.id, o.station, o.ve, o.vn, o.vu, o.se, o.sn, o.su, p?.ve, p?.vn, p?.vu, r?.ve, r?.vn, r?.vu, r?.normalised, m.source.lon, m.source.lat, m.source.depth_km, m.source.dv_m3_per_yr];
    }),
  ];
}

function RunDialog({ stations, references, defaults, onClose, onDone }: { stations: string[]; references: string[]; defaults: { from: string; to: string; reference: string }; onClose: () => void; onDone: (m: ModelRun) => void }) {
  const t = useDT();
  const notify = useNotify();
  const runM = useRunModel();
  const [title, setTitle] = useState("");
  const [from, setFrom] = useState(isoDay(defaults.from));
  const [to, setTo] = useState(isoDay(Date.parse(defaults.to) - 1));
  const [reference, setReference] = useState(defaults.reference);
  const [chosen, setChosen] = useState<string[]>(stations.filter((s) => s !== defaults.reference));
  const [dmin, setDmin] = useState("0.5");
  const [dmax, setDmax] = useState("10");
  const [notes, setNotes] = useState("");
  const tooFew = chosen.filter((s) => s !== reference).length < 3;
  const submit = () => {
    if (tooFew) return;
    runM.mutate(
      { title: title.trim() || undefined, notes, from: `${from}T00:00:00Z`, to: new Date(Date.parse(`${to}T00:00:00Z`) + 86_400_000).toISOString(), reference, stations: chosen.filter((s) => s !== reference), depth_min_km: Number(dmin.replace(",", ".")), depth_max_km: Number(dmax.replace(",", ".")) },
      { onSuccess: (m) => { notify({ type: "success", header: t("runDone", { depth: plain(m.source.depth_km, 1), volume: volume(m.source.dv_m3_per_yr) }) }); onDone(m); onClose(); } },
    );
  };
  return (
    <FormDialog open title={t("runModel")} description={t("runHelp")} submitLabel={t("run")} pending={runM.isPending} error={runM.error ?? (tooFew ? t("errThree") : null)} onClose={onClose} onSubmit={submit}>
      <Field label={t("runTitle")} hint={t("runTitleHint")}>
        <Input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
      </Field>
      <div className="grid gap-[var(--d-gap)] sm:grid-cols-3">
        <Field label={t("rangeFrom")}>
          <Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label={t("rangeTo")}>
          <Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
        </Field>
        <Field label={t("reference")}>
          <Select value={reference} options={[...references.map((r) => ({ value: r, label: r })), { value: REFERENCE_GLOBAL, label: t("refGlobal") }]} onChange={(e) => setReference(e.target.value)} />
        </Field>
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-xs font-medium text-fg">{t("runStations")}</legend>
        <div className="flex flex-wrap gap-x-[var(--d-gap)] gap-y-2">
          {stations.map((s) => (
            <Checkbox key={s} checked={chosen.includes(s)} disabled={s === reference} onChange={(v) => setChosen((c) => (v ? [...c, s] : c.filter((x) => x !== s)))}>
              {s}
            </Checkbox>
          ))}
        </div>
      </fieldset>
      <div className="grid gap-[var(--d-gap)] sm:grid-cols-2">
        <Field label={t("depthMin")}>
          <Input inputMode="decimal" value={dmin} onChange={(e) => setDmin(e.target.value)} />
        </Field>
        <Field label={t("depthMax")}>
          <Input inputMode="decimal" value={dmax} onChange={(e) => setDmax(e.target.value)} />
        </Field>
      </div>
      <Field label={t("eventNotes")}>
        <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
    </FormDialog>
  );
}

function EditDialog({ run, onClose }: { run: ModelRun; onClose: () => void }) {
  const t = useDT();
  const notify = useNotify();
  const patch = usePatchModel();
  const [title, setTitle] = useState(run.title);
  const [notes, setNotes] = useState(run.notes);
  return (
    <FormDialog open title={t("editRun")} submitLabel={t("save")} pending={patch.isPending} error={patch.error} onClose={onClose} onSubmit={() => patch.mutate({ id: run.id, patch: { title, notes } }, { onSuccess: () => { notify({ type: "success", header: t("runSaved") }); onClose(); } })}>
      <Field label={t("runTitle")}>
        <Input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
      </Field>
      <Field label={t("eventNotes")}>
        <Textarea rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
    </FormDialog>
  );
}

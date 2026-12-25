import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { formatDateTime, useNotify, useShell } from "@openkaldera/app-sdk";
import { useRecordVolcano } from "@openkaldera/registry";
import { Button, ConfirmDialog, EmptyState, ErrorState, Field, Input, Loading, Select, Table, Td, Textarea, Th } from "@openkaldera/ui";
import { useCampaign, useCustody, useDeleteCampaign, useDeleteSample, useEnterResults, useFumaroles, useSaveSample } from "../api/client";
import { SAMPLE_METHODS, SPECIES, type Fumarole, type Sample } from "../api/schemas";
import { FormDialog } from "../shared/FormDialog";
import { GasPage, useGasPermissions, useGT, useVolcano } from "../shared/frame";
import { num, Panel, SampleBadge, SampleStateBadge } from "../shared/ui";
import { FumarolePlan } from "../visual/FumarolePlan";
import { CampaignDialog, STATE_COLOR } from "./CampaignsPage";

const SPECIES_COLOR: Record<string, string> = { CO2: "var(--gs-co2)", SO2: "var(--gs-so2)", H2S: "var(--gs-h2s)", HCl: "#c75b7a", HF: "#b0855a", N2: "var(--c-fg-subtle)", H2: "var(--c-teal)", CH4: "#6a9a3a" };

export function CampaignPage() {
  const t = useGT();
  const { id = "" } = useParams();
  const { volcano } = useVolcano();
  const q = useCampaign(id);
  useRecordVolcano(q.data?.campaign.volcano_id);
  const fum = useFumaroles(volcano?.id ?? null);
  const perms = useGasPermissions();
  const can = perms.can("gas.samples.update");
  const [params, setParams] = useSearchParams();
  const [dialog, setDialog] = useState<null | "edit" | "delete" | "sample">(null);
  const notify = useNotify();
  const shell = useShell();
  const del = useDeleteCampaign();
  const title = q.data?.campaign.title ?? t("campaign");
  const body = (() => {
    if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
    if (!q.data || !fum.data || !volcano) return <Loading label={t("loading")} />;
    const { campaign, samples } = q.data;
    const temps: Record<string, number | null> = {};
    for (const s of [...samples].reverse()) temps[s.fumarole_id] = s.temperature_c;
    const chosen = samples.find((s) => s.id === params.get("sample")) ?? samples.find((s) => s.results) ?? samples[0] ?? null;
    const choose = (sid: string) => { const p = new URLSearchParams(params); p.set("sample", sid); setParams(p, { replace: true }); };
    return (
      <div className="flex flex-col gap-[var(--d-gap-l)]">
        <div className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">
          {campaign.origin === "sample" && <SampleBadge />}
          <span>{t("campaignDates", { from: formatDateTime(campaign.started_on, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }), team: campaign.team.join(", ") || "—" })}</span>
        </div>
        <div className="grid gap-[var(--d-gap-l)] xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <Panel id="gs-plan" title={t("planTitle")}>
            <FumarolePlan fumaroles={fum.data} temps={temps} summit={volcano} selected={chosen?.fumarole_id} />
          </Panel>
          {chosen ? <SampleCard s={chosen} fumaroles={fum.data} can={can} /> : <EmptyState title={t("noSamples")} description={t("noSamplesBody")} headingLevel={2} />}
        </div>
        <Panel id="gs-samples" title={t("samplesTitle", { n: samples.length })} actions={can ? <Button size="sm" variant="primary" onClick={() => setDialog("sample")}>{t("addSample")}</Button> : undefined}>
          {samples.length === 0 ? <p className="text-sm text-fg-muted">{t("noSamplesBody")}</p> : (
            <div className="overflow-x-auto">
              <Table label={t("samplesTitle", { n: samples.length })}>
                <thead><tr><Th>{t("code")}</Th><Th>{t("fumarole")}</Th><Th align="right">{t("temperature")}</Th><Th>{t("status")}</Th><Th>{t("holder")}</Th><Th align="right">{t("r_co2_so2")}</Th></tr></thead>
                <tbody>
                  {samples.map((s) => (
                    <tr key={s.id} className={`border-t border-line ${chosen?.id === s.id ? "bg-accent-soft" : ""}`}>
                      <Td><button type="button" className="text-link hover:underline" aria-pressed={chosen?.id === s.id} onClick={() => choose(s.id)}>{s.code}</button></Td>
                      <Td>{fum.data!.find((f) => f.id === s.fumarole_id)?.display_name ?? s.fumarole_id}</Td>
                      <Td align="right">{s.temperature_c === null ? "—" : `${num(s.temperature_c)} °C`}</Td>
                      <Td><SampleStateBadge s={s.status} /></Td>
                      <Td>{s.holder}</Td>
                      <Td align="right">{s.ratios.co2_so2 === undefined ? "—" : num(s.ratios.co2_so2, 2)}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
          )}
        </Panel>
        {dialog === "sample" && <SampleDialog campaign={campaign.id} fumaroles={fum.data} onClose={() => setDialog(null)} />}
        {dialog === "edit" && <CampaignDialog volcano={volcano.id} current={campaign} onClose={() => setDialog(null)} />}
        <ConfirmDialog open={dialog === "delete"} title={t("deleteCampaign")} description={t("deleteCampaignBody")} confirmLabel={t("delete")} busy={del.isPending} error={del.error}
          onCancel={() => { del.reset(); setDialog(null); }} onConfirm={() => del.mutate(campaign.id, { onSuccess: () => { notify({ type: "success", header: t("deleted") }); shell.navigate("/gas/campaigns"); } })} />
      </div>
    );
  })();
  return (
    <GasPage title={title} description={t("campaignDescription")} actions={
      <div className="flex flex-wrap gap-2">
        <Link to="/gas/campaigns" className="text-sm text-link hover:underline">{t("allCampaigns")}</Link>
        {can && q.data && <Button size="sm" onClick={() => setDialog("edit")}>{t("edit")}</Button>}
        {can && q.data && <Button size="sm" variant="danger" onClick={() => setDialog("delete")}>{t("delete")}</Button>}
      </div>
    }>{body}</GasPage>
  );
}

function SampleCard({ s, fumaroles, can }: { s: Sample; fumaroles: Fumarole[]; can: boolean }) {
  const t = useGT();
  const [dialog, setDialog] = useState<null | "custody" | "results" | "edit" | "delete">(null);
  const notify = useNotify();
  const del = useDeleteSample();
  const f = fumaroles.find((x) => x.id === s.fumarole_id);
  const canResults = s.status === "at_lab" || s.status === "analysed";
  return (
    <Panel id="gs-sample" title={t("sampleTitle", { code: s.code, fumarole: f?.display_name ?? s.fumarole_id })} actions={<SampleStateBadge s={s.status} />}>
      <div className="flex flex-col gap-[var(--d-gap)]">
        <p className="text-sm text-fg-muted">
          {t("sampleLine", { when: formatDateTime(s.collected_at, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }), by: s.collected_by, method: t(`m_${s.method}`), temp: s.temperature_c === null ? "—" : num(s.temperature_c) })}
        </p>
        {s.results ? <Composition s={s} /> : <p className="rounded-md bg-surface-2 px-[min(0.75rem,var(--d-pad))] py-2 text-sm text-fg-muted">{t("awaitingResults")}</p>}
        <div>
          <h3 className="type-eyebrow mb-2">{t("custodyChain")}</h3>
          <ol className="relative flex flex-col gap-[var(--d-gap-s)] border-s-2 border-line ps-4">
            {s.custody.map((c, i) => (
              <li key={i} className="relative">
                <span aria-hidden className="absolute -start-[1.4rem] top-1 size-3 rounded-full border-2 border-surface" style={{ background: c.action === "discarded" ? STATE_COLOR.discarded : c.action === "analysed" ? STATE_COLOR.analysed : c.action === "received" ? STATE_COLOR.at_lab : c.action === "shipped" ? STATE_COLOR.in_transit : STATE_COLOR.collected }} />
                <p className="text-sm text-fg"><span className="font-semibold">{t(`ca_${c.action}` as "ca_note")}</span>{c.holder ? ` · ${c.holder}` : ""}</p>
                <p className="text-xs text-fg-muted">{formatDateTime(c.at, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })} · {c.by}{c.note ? ` · ${c.note}` : ""}</p>
              </li>
            ))}
          </ol>
        </div>
        {can && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => setDialog("custody")}>{t("recordCustody")}</Button>
            {canResults && <Button size="sm" variant="primary" onClick={() => setDialog("results")}>{s.results ? t("correctResults") : t("enterResults")}</Button>}
            <Button size="sm" variant="ghost" onClick={() => setDialog("edit")}>{t("edit")}</Button>
            {s.status !== "analysed" && <Button size="sm" variant="ghost" onClick={() => setDialog("delete")}>{t("delete")}</Button>}
          </div>
        )}
      </div>
      {dialog === "custody" && <CustodyDialog s={s} onClose={() => setDialog(null)} />}
      {dialog === "results" && <ResultsDialog s={s} onClose={() => setDialog(null)} />}
      {dialog === "edit" && <SampleDialog campaign={s.campaign_id} fumaroles={fumaroles} current={s} onClose={() => setDialog(null)} />}
      <ConfirmDialog open={dialog === "delete"} title={t("deleteSample")} description={t("deleteSampleBody", { code: s.code })} confirmLabel={t("delete")} busy={del.isPending} error={del.error}
        onCancel={() => { del.reset(); setDialog(null); }} onConfirm={() => del.mutate(s.id, { onSuccess: () => { notify({ type: "success", header: t("deleted") }); setDialog(null); } })} />
    </Panel>
  );
}

/** The dry gas as one bar (water apart, as it dominates), with the ratios geochemists compare. */
function Composition({ s }: { s: Sample }) {
  const t = useGT();
  const mol = s.results!.mol_pct;
  const dry = Object.entries(mol).filter(([k]) => k !== "H2O").sort((a, b) => b[1] - a[1]);
  const dryTotal = dry.reduce((a, [, v]) => a + v, 0);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="type-eyebrow">{t("composition")}</h3>
        <span className="text-xs text-fg-muted">{t("h2oShare", { v: num(mol.H2O ?? 0, 1), lab: s.results!.lab })}</span>
      </div>
      <div className="flex h-6 overflow-hidden rounded-md" role="img" aria-label={t("compositionLabel", { list: dry.map(([k, v]) => `${k} ${num(v, 2)}`).join(", ") })}>
        {dry.map(([k, v]) => <span key={k} title={t("molPctOf", { k, v: num(v, 2) })} style={{ width: `${(v / Math.max(dryTotal, 1e-9)) * 100}%`, background: SPECIES_COLOR[k] ?? "var(--c-fg-muted)" }} />)}
      </div>
      <ul className="flex flex-wrap gap-x-[var(--d-gap-s)] gap-y-1 text-xs text-fg-muted">
        {dry.map(([k, v]) => <li key={k} className="flex items-center gap-1"><span aria-hidden className="size-2.5 rounded-sm" style={{ background: SPECIES_COLOR[k] ?? "var(--c-fg-muted)" }} />{`${k} ${num(v, 3)}`}</li>)}
      </ul>
      <dl className="grid grid-cols-3 gap-2">
        {(["co2_so2", "h2s_so2", "co2_st"] as const).map((r) => (
          <div key={r} className="rounded-md bg-surface-2 p-2">
            <dt className="text-xs text-fg-muted">{t(`r_${r}`)}</dt>
            <dd className="type-figure text-lg text-fg">{s.ratios[r] === undefined ? "—" : num(s.ratios[r]!, 2)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function SampleDialog({ campaign, fumaroles, current, onClose }: { campaign: string; fumaroles: Fumarole[]; current?: Sample; onClose: () => void }) {
  const t = useGT();
  const notify = useNotify();
  const m = useSaveSample();
  const [fumarole, setFumarole] = useState(current?.fumarole_id ?? fumaroles[0]?.id ?? "");
  const [code, setCode] = useState(current?.code ?? "");
  const [at, setAt] = useState((current?.collected_at ?? new Date().toISOString()).slice(0, 16));
  const [by, setBy] = useState(current?.collected_by ?? "");
  const [temp, setTemp] = useState(current?.temperature_c?.toString() ?? "");
  const [method, setMethod] = useState<string>(current?.method ?? "giggenbach");
  const [notes, setNotes] = useState(current?.notes ?? "");
  const submit = () =>
    m.mutate({ id: current?.id, body: { ...(current ? {} : { campaign_id: campaign }), fumarole_id: fumarole, code, collected_at: new Date(`${at}:00Z`).toISOString(), collected_by: by, temperature_c: temp === "" ? null : Number(temp), method, notes } }, {
      onSuccess: () => { notify({ type: "success", header: t("saved") }); onClose(); },
    });
  return (
    <FormDialog open title={current ? t("editSample") : t("addSample")} submitLabel={t("save")} pending={m.isPending} error={m.error} onClose={onClose} onSubmit={submit}>
      <div className="grid gap-[var(--d-gap)] sm:grid-cols-2">
        <Field label={t("code")}><Input value={code} onChange={(e) => setCode(e.target.value)} maxLength={40} /></Field>
        <Field label={t("fumarole")}><Select value={fumarole} onChange={(e) => setFumarole(e.target.value)} options={fumaroles.map((f) => ({ value: f.id, label: `${f.display_name} · ${f.field}` }))} /></Field>
        <Field label={t("collectedAt")} hint={t("utc")}><Input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} /></Field>
        <Field label={t("collectedBy")}><Input value={by} onChange={(e) => setBy(e.target.value)} /></Field>
        <Field label={t("temperatureC")}><Input type="number" inputMode="decimal" value={temp} onChange={(e) => setTemp(e.target.value)} /></Field>
        <Field label={t("method")}><Select value={method} onChange={(e) => setMethod(e.target.value)} options={SAMPLE_METHODS.map((x) => ({ value: x, label: t(`m_${x}`) }))} /></Field>
      </div>
      <Field label={t("notes")}><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} /></Field>
    </FormDialog>
  );
}

const NEXT: Record<string, string[]> = { collected: ["shipped", "received", "discarded", "note"], in_transit: ["received", "discarded", "note"], at_lab: ["discarded", "note"], analysed: ["note"], discarded: ["note"] };

function CustodyDialog({ s, onClose }: { s: Sample; onClose: () => void }) {
  const t = useGT();
  const notify = useNotify();
  const m = useCustody();
  const actions = NEXT[s.status] ?? ["note"];
  const [action, setAction] = useState(actions[0]!);
  const [holder, setHolder] = useState("");
  const [note, setNote] = useState("");
  return (
    <FormDialog open title={t("recordCustody")} description={t("custodyDialogBody", { code: s.code, holder: s.holder })} submitLabel={t("save")} pending={m.isPending} error={m.error} onClose={onClose}
      onSubmit={() => m.mutate({ id: s.id, body: { action, holder: holder || undefined, note: note || undefined } }, { onSuccess: () => { notify({ type: "success", header: t("saved") }); onClose(); } })}>
      <Field label={t("action")}><Select value={action} onChange={(e) => setAction(e.target.value)} options={actions.map((a) => ({ value: a, label: t(`ca_${a}` as "ca_note") }))} /></Field>
      {(action === "shipped" || action === "received") && <Field label={t("holderNow")} hint={t("holderHint")}><Input value={holder} onChange={(e) => setHolder(e.target.value)} /></Field>}
      <Field label={t("note")} hint={action === "discarded" ? t("discardHint") : undefined}><Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={500} /></Field>
    </FormDialog>
  );
}

function ResultsDialog({ s, onClose }: { s: Sample; onClose: () => void }) {
  const t = useGT();
  const notify = useNotify();
  const m = useEnterResults();
  const [lab, setLab] = useState(s.results?.lab ?? s.holder);
  const [on, setOn] = useState(s.results?.analysed_on ?? new Date().toISOString().slice(0, 10));
  const [analyst, setAnalyst] = useState(s.results?.analyst ?? "");
  const [mol, setMol] = useState<Record<string, string>>(Object.fromEntries(SPECIES.map((k) => [k, s.results?.mol_pct[k]?.toString() ?? ""])));
  const [correction, setCorrection] = useState("");
  const total = Object.values(mol).reduce((a, v) => a + (Number(v) || 0), 0);
  const submit = () => {
    const mol_pct = Object.fromEntries(Object.entries(mol).filter(([, v]) => v !== "").map(([k, v]) => [k, Number(v)]));
    m.mutate({ id: s.id, body: { lab, analysed_on: on, analyst, mol_pct, ...(s.results ? { correction } : {}) } }, { onSuccess: () => { notify({ type: "success", header: t("saved") }); onClose(); } });
  };
  return (
    <FormDialog open title={s.results ? t("correctResults") : t("enterResults")} description={t("resultsBody", { code: s.code })} submitLabel={t("save")} pending={m.isPending} error={m.error} onClose={onClose} onSubmit={submit}>
      <div className="grid gap-[var(--d-gap)] sm:grid-cols-3">
        <Field label={t("lab")}><Input value={lab} onChange={(e) => setLab(e.target.value)} /></Field>
        <Field label={t("analysedOn")}><Input type="date" value={on} onChange={(e) => setOn(e.target.value)} /></Field>
        <Field label={t("analyst")}><Input value={analyst} onChange={(e) => setAnalyst(e.target.value)} /></Field>
      </div>
      <fieldset className="grid grid-cols-3 gap-[var(--d-gap-s)] sm:grid-cols-5">
        <legend className="mb-2 text-xs font-medium text-fg">{t("molPct")}</legend>
        {SPECIES.map((k) => (
          <Field key={k} label={k}><Input type="number" inputMode="decimal" step="any" min={0} max={100} value={mol[k]} onChange={(e) => setMol({ ...mol, [k]: e.target.value })} /></Field>
        ))}
      </fieldset>
      <p className={`text-sm ${total < 90 || total > 110 ? "text-bad" : "text-fg-muted"}`} aria-live="polite">{t("molTotal", { v: num(total, 2) })}</p>
      {s.results && <Field label={t("correction")} hint={t("correctionHint")}><Input value={correction} onChange={(e) => setCorrection(e.target.value)} /></Field>}
    </FormDialog>
  );
}

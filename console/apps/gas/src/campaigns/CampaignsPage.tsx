import { useState } from "react";
import { Link } from "react-router";
import { formatDateTime, useNotify, useShell } from "@openkaldera/app-sdk";
import { Button, EmptyState, ErrorState, Field, Input, Loading, Textarea } from "@openkaldera/ui";
import { useCampaigns, useSamples, useSaveCampaign } from "../api/client";
import { SAMPLE_STATES, type Campaign } from "../api/schemas";
import { FormDialog } from "../shared/FormDialog";
import { GasPage, useGasPermissions, useGT, useVolcano } from "../shared/frame";
import { num, Panel, SampleBadge } from "../shared/ui";

export const STATE_COLOR = { collected: "var(--c-fg-subtle)", in_transit: "var(--c-info)", at_lab: "var(--c-warn)", analysed: "var(--c-ok)", discarded: "var(--c-bad)" } as const;

export function CampaignsPage() {
  const t = useGT();
  const { volcano } = useVolcano();
  const perms = useGasPermissions();
  const list = useCampaigns(volcano?.id ?? null);
  const samples = useSamples(volcano?.id ?? null);
  const [open, setOpen] = useState(false);
  const body = (() => {
    if (list.error) return <ErrorState error={list.error} onRetry={() => void list.refetch()} />;
    if (!list.data || !samples.data) return <Loading label={t("loading")} />;
    const counts = SAMPLE_STATES.map((s) => ({ s, n: samples.data!.filter((x) => x.status === s).length }));
    return (
      <div className="flex flex-col gap-[var(--d-gap-l)]">
        <Panel id="gs-custody" title={t("custodyTitle")}>
          <ol className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {counts.map(({ s, n }, i) => (
              <li key={s} className="relative flex flex-col items-center gap-1 rounded-lg border border-line bg-surface-2 p-[min(0.75rem,var(--d-pad))] text-center">
                <span aria-hidden className="size-3 rounded-full" style={{ background: STATE_COLOR[s] }} />
                <span className="type-figure text-2xl text-fg">{n}</span>
                <span className="text-xs text-fg-muted">{t(`st_${s}`)}</span>
                {i < 3 && <span aria-hidden className="absolute -end-2 top-1/2 hidden -translate-y-1/2 text-fg-subtle sm:block">→</span>}
              </li>
            ))}
          </ol>
          <p className="mt-2 text-xs text-fg-muted">{t("custodyKey")}</p>
        </Panel>
        {list.data.length === 0 ? <EmptyState title={t("noCampaigns")} description={t("noCampaignsBody")} headingLevel={2} /> : (
          <ul className="grid gap-[var(--d-gap)] md:grid-cols-2">
            {list.data.map((c) => <CampaignCard key={c.id} c={c} />)}
          </ul>
        )}
      </div>
    );
  })();
  return (
    <GasPage title={t("campaignsTitle")} description={t("campaignsDescription")} actions={perms.can("gas.samples.update") ? <Button variant="primary" onClick={() => setOpen(true)}>{t("newCampaign")}</Button> : undefined}>
      {body}
      {open && volcano && <CampaignDialog volcano={volcano.id} onClose={() => setOpen(false)} />}
    </GasPage>
  );
}

function CampaignCard({ c }: { c: Campaign }) {
  const t = useGT();
  const s = c.stats;
  const parts = [
    { n: s.analysed, color: STATE_COLOR.analysed, label: t("st_analysed") },
    { n: s.pending, color: STATE_COLOR.at_lab, label: t("pending") },
    { n: s.samples - s.analysed - s.pending, color: STATE_COLOR.discarded, label: t("st_discarded") },
  ];
  return (
    <li className="flex flex-col gap-[var(--d-gap-s)] rounded-xl border border-line bg-surface p-[min(1rem,var(--d-pad))] shadow-card">
      <div className="flex flex-wrap items-center gap-2">
        <Link to={`/gas/campaigns/${c.id}`} className="type-subheading text-fg hover:underline">{c.title}</Link>
        {c.origin === "sample" && <SampleBadge />}
      </div>
      <p className="text-sm text-fg-muted">{t("campaignDates", { from: formatDateTime(c.started_on, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }), team: c.team.join(", ") || "—" })}</p>
      <div className="flex h-3 overflow-hidden rounded-full bg-surface-2" role="img" aria-label={t("campaignBar", { analysed: s.analysed, pending: s.pending, n: s.samples })}>
        {parts.filter((p) => p.n > 0).map((p) => <span key={p.label} style={{ width: `${(p.n / Math.max(1, s.samples)) * 100}%`, background: p.color }} />)}
      </div>
      <p className="text-xs text-fg-muted">
        {t("campaignStats", { n: s.samples, analysed: s.analysed, pending: s.pending })}
        {s.max_temperature_c !== null && ` · ${t("hottest", { c: num(s.max_temperature_c) })}`}
      </p>
    </li>
  );
}

export function CampaignDialog({ volcano, current, onClose }: { volcano: string; current?: Campaign; onClose: () => void }) {
  const t = useGT();
  const notify = useNotify();
  const shell = useShell();
  const m = useSaveCampaign();
  const [title, setTitle] = useState(current?.title ?? "");
  const [start, setStart] = useState(current?.started_on ?? new Date().toISOString().slice(0, 10));
  const [end, setEnd] = useState(current?.ended_on ?? "");
  const [team, setTeam] = useState(current?.team.join(", ") ?? "");
  const [notes, setNotes] = useState(current?.notes ?? "");
  const submit = () =>
    m.mutate({ id: current?.id, body: { volcano_id: volcano, title, started_on: start, ended_on: end || null, team: team.split(",").map((x) => x.trim()).filter(Boolean), notes } }, {
      onSuccess: (c) => { notify({ type: "success", header: t("saved") }); onClose(); if (!current) shell.navigate(`/gas/campaigns/${c.id}`); },
    });
  return (
    <FormDialog open title={current ? t("editCampaign") : t("newCampaign")} submitLabel={t("save")} pending={m.isPending} error={m.error} onClose={onClose} onSubmit={submit}>
      <Field label={t("title")}><Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} required /></Field>
      <div className="grid gap-[var(--d-gap)] sm:grid-cols-2">
        <Field label={t("startedOn")}><Input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
        <Field label={t("endedOn")}><Input type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
      </div>
      <Field label={t("team")} hint={t("teamHint")}><Input value={team} onChange={(e) => setTeam(e.target.value)} /></Field>
      <Field label={t("notes")}><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} /></Field>
    </FormDialog>
  );
}

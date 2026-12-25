import { useState } from "react";
import { useNotify } from "@openkaldera/app-sdk";
import { Checkbox, Field, Input, Select, Textarea } from "@openkaldera/ui";
import { useSaveLahar, type LaharInput } from "../api/client";
import { IMPACT_KINDS, IMPACT_SEVERITIES, type Lahar, type River } from "../api/schemas";
import { FormDialog } from "../shared/FormDialog";
import { useLT } from "../shared/frame";

/** A datetime-local value in the browser's zone, and back to RFC 3339. */
export const toLocal = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
export const fromLocal = (v: string) => (v ? new Date(v).toISOString() : null);
const num = (v: string) => (v.trim() === "" ? null : Number(v));

export type LaharDraft = Partial<Lahar> & { river_id: string };

export function LaharDialog({ open, onClose, rivers, initial }: { open: boolean; onClose: () => void; rivers: River[]; initial: LaharDraft | null }) {
  if (!open || !initial) return null;
  return <Body key={initial.id ?? initial.flow_event_id ?? "new"} onClose={onClose} rivers={rivers} initial={initial} />;
}

function Body({ onClose, rivers, initial }: { onClose: () => void; rivers: River[]; initial: LaharDraft }) {
  const t = useLT();
  const notify = useNotify();
  const save = useSaveLahar();
  const [f, setF] = useState({
    river_id: initial.river_id,
    started_at: toLocal(initial.started_at ?? null),
    ended_at: toLocal(initial.ended_at ?? null),
    event_mm: initial.rain?.event_mm?.toString() ?? "",
    peak_mm_h: initial.rain?.peak_mm_h?.toString() ?? "",
    antecedent_7d_mm: initial.rain?.antecedent_7d_mm?.toString() ?? "",
    furthest_km: initial.furthest_km?.toString() ?? "",
    volume_m3: initial.volume_m3?.toString() ?? "",
    severity: initial.impact?.severity ?? "none",
    kinds: initial.impact?.kinds ?? [],
    summary: initial.impact?.summary ?? "",
    notes: initial.notes ?? "",
  });
  const [tried, setTried] = useState(false);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF({ ...f, [k]: v });
  const startErr = tried && !f.started_at ? t("errStarted") : null;
  const submit = () => {
    setTried(true);
    if (!f.started_at) return;
    const body: LaharInput = {
      river_id: f.river_id,
      started_at: fromLocal(f.started_at)!,
      ended_at: fromLocal(f.ended_at),
      rain: { event_mm: num(f.event_mm), peak_mm_h: num(f.peak_mm_h), antecedent_7d_mm: num(f.antecedent_7d_mm) },
      furthest_km: num(f.furthest_km),
      volume_m3: num(f.volume_m3),
      impact: { severity: f.severity, kinds: f.kinds, summary: f.summary },
      notes: f.notes,
    };
    if (!initial.id) {
      body.flow_event_id = initial.flow_event_id ?? null;
      body.detected_at = initial.detected_at ?? null;
      body.warnings = initial.warnings ?? [];
    }
    save.mutate({ id: initial.id, body }, { onSuccess: () => { notify({ type: "success", header: initial.id ? t("laharSaved") : t("laharRecorded") }); onClose(); } });
  };
  return (
    <FormDialog open title={initial.id ? t("editLahar") : t("recordLahar")} description={initial.flow_event_id && !initial.id ? t("recordFromDetection") : undefined} submitLabel={t("save")} pending={save.isPending} error={save.error} onClose={onClose} onSubmit={submit}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t("river")}>
          <Select value={f.river_id} disabled={!!initial.flow_event_id} onChange={(e) => set("river_id", e.target.value)} options={rivers.map((r) => ({ value: r.id, label: r.display_name }))} />
        </Field>
        <Field label={t("severity")}>
          <Select value={f.severity} onChange={(e) => set("severity", e.target.value as typeof f.severity)} options={IMPACT_SEVERITIES.map((s) => ({ value: s, label: t(`severity_${s}`) }))} />
        </Field>
        <Field label={t("startedAt")} error={startErr}>
          <Input type="datetime-local" value={f.started_at} onChange={(e) => set("started_at", e.target.value)} />
        </Field>
        <Field label={t("endedAt")}>
          <Input type="datetime-local" value={f.ended_at} onChange={(e) => set("ended_at", e.target.value)} />
        </Field>
      </div>
      <fieldset>
        <legend className="mb-1.5 text-xs font-medium text-fg">{t("impactKinds")}</legend>
        <div className="grid grid-cols-2 gap-1 sm:grid-cols-3">
          {IMPACT_KINDS.map((k) => (
            <Checkbox key={k} checked={f.kinds.includes(k)} onChange={(on) => set("kinds", on ? [...f.kinds, k] : f.kinds.filter((x) => x !== k))}>
              {t(`impact_${k}`)}
            </Checkbox>
          ))}
        </div>
      </fieldset>
      <Field label={t("impactSummary")}>
        <Textarea rows={3} value={f.summary} onChange={(e) => set("summary", e.target.value)} maxLength={1000} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={t("stormMm")}><Input type="number" min={0} inputMode="decimal" value={f.event_mm} onChange={(e) => set("event_mm", e.target.value)} /></Field>
        <Field label={t("peakMmH")}><Input type="number" min={0} inputMode="decimal" value={f.peak_mm_h} onChange={(e) => set("peak_mm_h", e.target.value)} /></Field>
        <Field label={t("antecedentMm")}><Input type="number" min={0} inputMode="decimal" value={f.antecedent_7d_mm} onChange={(e) => set("antecedent_7d_mm", e.target.value)} /></Field>
        <Field label={t("furthestKm")}><Input type="number" min={0} inputMode="decimal" value={f.furthest_km} onChange={(e) => set("furthest_km", e.target.value)} /></Field>
        <Field label={t("volumeM3")}><Input type="number" min={0} inputMode="numeric" value={f.volume_m3} onChange={(e) => set("volume_m3", e.target.value)} /></Field>
      </div>
      <Field label={t("notes")}>
        <Textarea rows={2} value={f.notes} onChange={(e) => set("notes", e.target.value)} maxLength={2000} />
      </Field>
    </FormDialog>
  );
}

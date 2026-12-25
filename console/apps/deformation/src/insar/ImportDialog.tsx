import { useState } from "react";
import { useNotify } from "@openkaldera/app-sdk";
import { Button, Dialog, Field, Input, Select, Textarea } from "@openkaldera/ui";
import { INSAR_KINDS, INSAR_UNITS, useImportInsar, type ImportMeta } from "./api";
import { useIT } from "./messages";

/** A GeoTIFF or a ZIP of dated GeoTIFFs, with what the files cannot say: kind, unit and look geometry. */
export function ImportDialog({ volcano, onClose }: { volcano: string; onClose: (id?: string) => void }) {
  const t = useIT();
  const run = useImportInsar();
  const notify = useNotify();
  const [file, setFile] = useState<File | null>(null);
  const [m, setM] = useState<ImportMeta>({ volcano, title: "", kind: "displacement", unit: "mm", direction: "", heading_deg: "", incidence_deg: "", date: "", notes: "" });
  const set = (patch: Partial<ImportMeta>) => setM({ ...m, ...patch });
  const submit = () => {
    if (!file) return;
    run.mutate({ file, meta: m }, { onSuccess: (d) => { notify({ type: "success", header: t("imported", { n: d.epochs.length }) }); onClose(d.id); } });
  };
  return (
    <Dialog open title={t("importDataset")} onClose={() => onClose()} footer={
      <div className="flex justify-end gap-2">
        <Button onClick={() => onClose()}>{t("cancel")}</Button>
        <Button variant="primary" onClick={submit} disabled={!file} loading={run.isPending}>{t("importAction")}</Button>
      </div>
    }>
      <div className="flex flex-col gap-3">
        <Field label={t("fFile")} hint={t("fFileHint")}>
          <Input type="file" accept=".tif,.tiff,.zip,image/tiff,application/zip" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </Field>
        <Field label={t("fTitle")}><Input value={m.title} maxLength={120} onChange={(e) => set({ title: e.target.value })} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("fKind")}>
            <Select value={m.kind} onChange={(e) => set({ kind: e.target.value, unit: e.target.value === "interferogram" ? "rad" : e.target.value === "velocity" ? "mm/yr" : e.target.value === "coherence" ? "" : "mm" })}
              options={INSAR_KINDS.map((k) => ({ value: k, label: t(`kind_${k}`) }))} />
          </Field>
          <Field label={t("fUnit")}>
            <Select value={m.unit} onChange={(e) => set({ unit: e.target.value })} options={[...(m.kind === "coherence" ? [{ value: "", label: "—" }] : []), ...INSAR_UNITS.map((u) => ({ value: u, label: u }))]} />
          </Field>
          <Field label={t("fDirection")}>
            <Select value={m.direction} onChange={(e) => set({ direction: e.target.value })} options={(["", "ascending", "descending"] as const).map((v) => ({ value: v, label: t(`dir_${v}`) }))} />
          </Field>
          <Field label={t("fDate")} hint={t("fDateHint")}><Input type="date" value={m.date} onChange={(e) => set({ date: e.target.value })} /></Field>
          <Field label={t("fHeading")} hint={t("fHeadingHint")}><Input type="number" min={-360} max={360} step="any" value={m.heading_deg} onChange={(e) => set({ heading_deg: e.target.value })} /></Field>
          <Field label={t("fIncidence")}><Input type="number" min={0} max={90} step="any" value={m.incidence_deg} onChange={(e) => set({ incidence_deg: e.target.value })} /></Field>
        </div>
        <Field label={t("fNotes")}><Textarea value={m.notes} maxLength={1000} rows={2} onChange={(e) => set({ notes: e.target.value })} /></Field>
        {run.error && <p role="alert" className="rounded-md bg-bad-soft px-3 py-2 text-sm text-bad">{run.error.message}</p>}
      </div>
    </Dialog>
  );
}

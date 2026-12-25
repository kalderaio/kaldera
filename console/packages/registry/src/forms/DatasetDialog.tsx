import { useState, type FormEvent } from "react";
import { useT } from "@kalderaio/i18n";
import { registryMessages } from "../messages";
import { Field, inputClass } from "@kalderaio/ui";
import type { NetworkDocument } from "../schema";
import { createDataset, useRegistryWrite } from "../api";
import { FormDialog } from "./FormDialog";

export function DatasetDialog({
  open,
  onClose,
  doc,
  siteId,
}: {
  open: boolean;
  onClose: () => void;
  doc: NetworkDocument;
  siteId?: string;
}) {
  const t = useT(registryMessages);
  const [kind, setKind] = useState("edm");
  const [title, setTitle] = useState("");
  const [site, setSite] = useState(siteId ?? "");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [level, setLevel] = useState("raw");
  const [derived, setDerived] = useState<string[]>([]);
  const [processor, setProcessor] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const write = useRegistryWrite(() =>
    createDataset({
      kind,
      title,
      site_id: site || undefined,
      captured_from: new Date(from).toISOString(),
      captured_to: new Date(to).toISOString(),
      processing_level: level,
      derived_from: derived,
      processor: processor || undefined,
    }),
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    if (!title.trim()) return setLocalError(t("giveTheDatasetA"));
    if (!from || !to || new Date(to) <= new Date(from)) return setLocalError(t("theCaptureWindowMust"));
    if (level !== "raw" && derived.length === 0) return setLocalError(t("aProcessedOrDerived"));
    write.mutate(undefined, { onSuccess: onClose });
  };
  return (
    <FormDialog
      open={open}
      title={t("recordASurveyOr")}
      description={t("derivedProductsKeepA")}
      onClose={onClose}
      onSubmit={submit}
      pending={write.isPending}
      error={localError ? new Error(localError) : write.error ? write.error : null}
      submitLabel={t("recordDataset")}
    >
      <div className="grid gap-4 md:grid-cols-2">
        <Field label={t("kind")}>
          <select className={inputClass} value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="edm">{t("edmCampaign")}</option>
            <option value="radar">{t("radar")}</option>
            <option value="gbinsar">{t("gbinsar")}</option>
            <option value="seismic_derived">{t("seismicProduct")}</option>
            <option value="manual">{t("manualSurvey")}</option>
            <option value="other">{t("other")}</option>
          </select>
        </Field>
        <Field label={t("processingLevel")}>
          <select className={inputClass} value={level} onChange={(e) => setLevel(e.target.value)}>
            <option value="raw">{t("raw")}</option>
            <option value="processed">{t("processed")}</option>
            <option value="derived">{t("derived")}</option>
          </select>
        </Field>
        <div className="md:col-span-2">
          <Field label={t("title")}><input className={inputClass} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        </div>
        {!siteId && (
          <Field label={t("siteOptional")}>
            <select className={inputClass} value={site} onChange={(e) => setSite(e.target.value)}>
              <option value="">{t("noSite")}</option>
              {doc.sites.map((s) => <option key={s.id} value={s.id}>{s.code}</option>)}
            </select>
          </Field>
        )}
        <Field label={t("processor")} hint={t("softwareAndVersionFor")}>
          <input className={inputClass} value={processor} onChange={(e) => setProcessor(e.target.value)} />
        </Field>
        <Field label={t("capturedFromUtc")}><input type="datetime-local" className={inputClass} value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label={t("capturedToUtc")}><input type="datetime-local" className={inputClass} value={to} onChange={(e) => setTo(e.target.value)} /></Field>
      </div>
      {level !== "raw" && (
        <fieldset className="flex flex-col gap-2">
          <legend className="type-subheading mb-1">{t("derivedFrom")}</legend>
          {doc.datasets.length === 0 && <p className="type-caption">{t("noDatasetsYetRecord")}</p>}
          {doc.datasets.map((d) => (
            <label key={d.id} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4 accent-accent"
                checked={derived.includes(d.id)}
                onChange={(e) => setDerived(e.target.checked ? [...derived, d.id] : derived.filter((x) => x !== d.id))}
              />
              {d.title} <span className="type-caption">({d.kind})</span>
            </label>
          ))}
        </fieldset>
      )}
    </FormDialog>
  );
}

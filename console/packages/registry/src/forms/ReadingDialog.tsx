import { useState, type FormEvent } from "react";
import { useInputZone, useT } from "@openkaldera/i18n";
import { registryMessages } from "../messages";
import { Field, inputClass } from "@openkaldera/ui";
import type { NetworkDocument } from "../schema";
import { createManual, useRegistryWrite } from "../api";
import { FormDialog } from "./FormDialog";

export function ReadingDialog({ open, onClose, siteId, doc }: { open: boolean; onClose: () => void; siteId: string; doc?: NetworkDocument }) {
  const t = useT(registryMessages);
  const vantage = (doc?.sites ?? []).filter((s) => s.roles.includes("visual-observation") || s.roles.includes("staffed-post"));
  const [from, setFrom] = useState("");
  const [parameter, setParameter] = useState("");
  const [value, setValue] = useState("");
  const [unit, setUnit] = useState("");
  const [method, setMethod] = useState("");
  const [observer, setObserver] = useState("");
  const zone = useInputZone();
  const [when, setWhen] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const write = useRegistryWrite(() =>
    createManual({ site_id: siteId, ...(from ? { observed_from_site_id: from } : {}), parameter, value: Number(value), unit, method, observer, observed_at: zone.iso(when) }),
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    if (!parameter.trim() || !unit.trim()) return setLocalError(t("enterTheParameterAnd"));
    if (!Number.isFinite(Number(value)) || value === "") return setLocalError(t("enterANumberFor"));
    if (!(zone.read(when) <= Date.now() + 5 * 60_000)) return setLocalError(t("theObservationTimeMust"));
    write.mutate(undefined, { onSuccess: () => { setValue(""); onClose(); } });
  };
  return (
    <FormDialog
      open={open}
      title={t("recordAManualReading")}
      description={t("aValueReadBy")}
      onClose={onClose}
      onSubmit={submit}
      pending={write.isPending}
      error={localError ? new Error(localError) : write.error ? write.error : null}
      submitLabel={t("recordReading")}
    >
      <div className="grid gap-4 md:grid-cols-2">
        <Field label={t("parameter")}><input className={inputClass} value={parameter} onChange={(e) => setParameter(e.target.value)} placeholder={t("eGSo2Flux")} /></Field>
        <div className="grid grid-cols-[1fr_7rem] gap-3">
          <Field label={t("value")}><input className={inputClass} inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} /></Field>
          <Field label={t("unit")} hint={t("ucum")}><input className={inputClass} value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="t/d" /></Field>
        </div>
        <Field label={t("method")}><input className={inputClass} value={method} onChange={(e) => setMethod(e.target.value)} /></Field>
        <Field label={t("observer")}><input className={inputClass} value={observer} onChange={(e) => setObserver(e.target.value)} /></Field>
        <Field label={zone.label(t("observedAt"))}><input type="datetime-local" className={inputClass} value={when} onChange={(e) => setWhen(e.target.value)} /></Field>
        {vantage.length > 0 && (
          <Field label={t("observedFrom")} hint={t("thePostTheObserver")}>
            <select className={inputClass} value={from} onChange={(e) => setFrom(e.target.value)}>
              <option value="">{t("atTheSiteItself")}</option>
              {vantage.map((s) => <option key={s.id} value={s.id}>{s.display_name}</option>)}
            </select>
          </Field>
        )}
      </div>
    </FormDialog>
  );
}

/** The fields of an external catalogue's source and of matching tolerances, shared by creating, editing and importing. */
import { useT } from "@openkaldera/app-sdk";
import { Field, Input, Textarea } from "@openkaldera/ui";
import type { ExternalSource } from "../api";
import { pickerMessages } from "../messages";
import { TOLERANCE_MAX, type ToleranceForm } from "./matchData";

export function ToleranceFields({ value, onChange, disabled }: { value: ToleranceForm; onChange: (v: ToleranceForm) => void; disabled?: boolean }) {
  const t = useT(pickerMessages);
  const field = (k: keyof ToleranceForm, label: string, step: string) => (
    <Field label={label}>
      <Input type="number" inputMode="decimal" min={0} max={TOLERANCE_MAX[k]} step={step} required disabled={disabled} value={value[k]} onChange={(e) => onChange({ ...value, [k]: e.target.value })} />
    </Field>
  );
  return (
    <fieldset className="grid grid-cols-3 gap-2">
      <legend className="mb-1.5 text-xs font-medium text-fg">{t("extTolerances")}</legend>
      {field("time_s", t("extTolTime"), "0.5")}
      {field("distance_km", t("extTolDistance"), "1")}
      {field("magnitude", t("extTolMagnitude"), "0.1")}
    </fieldset>
  );
}

export function SourceFields({ value, onChange, disabled }: { value: ExternalSource; onChange: (v: ExternalSource) => void; disabled?: boolean }) {
  const t = useT(pickerMessages);
  return (
    <>
      <Field label={t("extAgency")} hint={t("extAgencyHint")}>
        <Input value={value.agency} required maxLength={64} disabled={disabled} onChange={(e) => onChange({ ...value, agency: e.target.value })} />
      </Field>
      <Field label={t("extFdsnws")} hint={t("extFdsnwsHint")} error={fdsnwsOk(value.fdsnws) ? null : t("extFdsnwsInvalid")}>
        <Input type="url" value={value.fdsnws} placeholder="https://" disabled={disabled} onChange={(e) => onChange({ ...value, fdsnws: e.target.value })} />
      </Field>
      <div className="sm:col-span-2">
        <Field label={t("extSourceDescription")}>
          <Textarea value={value.description} maxLength={1000} rows={2} disabled={disabled} onChange={(e) => onChange({ ...value, description: e.target.value })} />
        </Field>
      </div>
    </>
  );
}

/** A base URL the server accepts: empty, or http(s). */
export const fdsnwsOk = (s: string) => !s.trim() || /^https?:\/\/\S+$/i.test(s.trim());

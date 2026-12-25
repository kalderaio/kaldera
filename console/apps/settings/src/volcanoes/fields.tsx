import { useT } from "@openkaldera/app-sdk";
import { Field, Input, Toggle } from "@openkaldera/ui";
import type { Band, VolcanoDoc } from "../api/volcanoSettings";
import { settingsMessages } from "../messages";

export type Edit = { d: VolcanoDoc; set: (f: (d: VolcanoDoc) => VolcanoDoc) => void; disabled: boolean };

/** One channel code, or up to four in order of preference (HHZ,EHZ). */
export const CHANNELS_RE = /^[A-Z0-9]{3}(,[A-Z0-9]{3}){0,3}$/;

/** A number field that keeps an empty value as unset. */
export function Num({ label, value, onChange, disabled, step = "any", hint }: { label: string; value: number | undefined; onChange: (v: number | undefined) => void; disabled: boolean; step?: string; hint?: string }) {
  return (
    <Field label={label} hint={hint}>
      <Input type="number" inputMode="decimal" step={step} value={value ?? ""} disabled={disabled} onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))} />
    </Field>
  );
}

export function BandInput({ label, value, onChange, disabled }: { label: string; value: Band | undefined; onChange: (v: Band) => void; disabled: boolean }) {
  const t = useT(settingsMessages);
  const v = value ?? [0, 0];
  const bad = value && !(v[0] > 0 && v[1] > v[0]);
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1.5 text-xs font-medium text-fg">{label}</legend>
      <div className="flex items-center gap-1">
        <Input aria-label={`${label} ${t("from")}`} type="number" step="any" value={value ? v[0] : ""} invalid={!!bad} disabled={disabled} onChange={(e) => onChange([Number(e.target.value), v[1]])} />
        <span aria-hidden className="text-fg-muted">
          –
        </span>
        <Input aria-label={`${label} ${t("to")}`} type="number" step="any" value={value ? v[1] : ""} invalid={!!bad} disabled={disabled} onChange={(e) => onChange([v[0], Number(e.target.value)])} />
        <span className="text-xs text-fg-muted">Hz</span>
      </div>
    </fieldset>
  );
}

export function AppHead({ title, on, onChange, disabled, hint }: { title: string; on: boolean; onChange: (v: boolean) => void; disabled: boolean; hint: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Toggle checked={on} onChange={onChange} disabled={disabled}>
        <span className="font-medium">{title}</span>
      </Toggle>
      <span className="text-xs text-fg-muted">{hint}</span>
    </div>
  );
}

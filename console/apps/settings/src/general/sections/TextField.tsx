import { useT } from "@openkaldera/app-sdk";
import { Field, inputClass } from "@openkaldera/ui";
import { settingsMessages } from "../../messages";

/** A text setting with its limit shown as the user nears it. */
export function TextField({ label, hint, value, onChange, max, disabled, type = "text", placeholder }: { label: string; hint?: string; value: string; onChange: (v: string) => void; max: number; disabled?: boolean; type?: string; placeholder?: string }) {
  const t = useT(settingsMessages);
  const near = value.length > max * 0.8;
  return (
    <Field label={label} hint={near ? `${hint ? `${hint} ` : ""}${t("characters", { n: value.length, max })}` : hint}>
      <input className={inputClass} type={type} value={value} maxLength={max} disabled={disabled} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
}

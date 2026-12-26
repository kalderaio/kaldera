/** Puts a value's code into the text where the cursor was. */
import type { RefObject } from "react";
import { FormField, Select } from "@openkaldera/ui";
import { useOT } from "../text";

export function ValuePicker({ values, text, area, onChange }: { values: Record<string, string>; text: string; area: RefObject<HTMLTextAreaElement | null>; onChange: (text: string) => void }) {
  const t = useOT();
  const insert = (code: string) => {
    if (!code) return;
    const at = area.current?.selectionStart ?? text.length;
    const end = area.current?.selectionEnd ?? at;
    onChange(`${text.slice(0, at)}{${code}}${text.slice(end)}`);
    area.current?.focus();
  };
  return (
    <FormField label={t("insertValue")} description={t("insertValueHint")}>
      <Select
        value=""
        placeholder={t("chooseValue")}
        onChange={(e) => insert(e.target.value)}
        options={Object.keys(values).sort().map((k) => ({ value: k, label: `${k}: ${values[k]!.length > 60 ? `${values[k]!.slice(0, 57)}…` : values[k]}` }))}
      />
    </FormField>
  );
}

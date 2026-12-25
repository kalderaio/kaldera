import { X } from "lucide-react";
import { useId } from "react";
import { Select, type SelectOption } from "@openkaldera/ui";
import { usePT } from "./text";

/** Several values as removable chips, added from a select: works with a keyboard and a screen reader as is. */
export function ChipSelect({ label, options, value, onChange, addLabel, invalid }: { label: string; options: SelectOption[]; value: string[]; onChange: (v: string[]) => void; addLabel: string; invalid?: boolean }) {
  const t = usePT();
  const id = useId();
  const labelOf = (v: string) => options.find((o) => o.value === v)?.label ?? v;
  const rest = options.filter((o) => !value.includes(o.value));
  return (
    <div className="flex flex-col gap-1.5" role="group" aria-labelledby={id}>
      <span id={id} className="text-sm font-semibold text-fg">
        {label}
      </span>
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {value.map((v) => (
            <li key={v} className="inline-flex items-center gap-1 rounded-md bg-surface-2 py-0.5 pe-0.5 ps-2 text-sm text-fg">
              {labelOf(v)}
              <button type="button" onClick={() => onChange(value.filter((x) => x !== v))} className="rounded p-0.5 text-fg-muted hover:bg-line hover:text-fg" aria-label={t("removeItem", { item: labelOf(v) })}>
                <X aria-hidden className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <Select
        aria-label={addLabel}
        invalid={invalid}
        value=""
        placeholder={addLabel}
        disabled={rest.length === 0}
        options={rest}
        onChange={(e) => e.target.value && onChange([...value, e.target.value])}
      />
    </div>
  );
}

/** Large tap targets for a phone: one choice of several (radio chips) or any of several (check chips), native inputs underneath. */
import { useId, type ReactNode } from "react";
import { clsx } from "clsx";

const chip = "flex min-h-11 cursor-pointer select-none items-center justify-center gap-1.5 rounded-lg border px-3 text-sm font-medium transition-colors peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent";
const off = "border-line bg-surface text-fg hover:bg-surface-2";
const on = "border-accent bg-accent-soft text-fg";

export function RadioChips<T extends string>({ legend, value, options, onChange, columns, hint }: { legend: string; value: T; options: { value: T; label: ReactNode }[]; onChange: (v: T) => void; columns?: number; hint?: string }) {
  const name = useId();
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-semibold text-fg">{legend}</legend>
      {hint && <p className="-mt-1 mb-1.5 text-xs text-fg-muted">{hint}</p>}
      <div className={clsx("grid gap-2", !columns && "grid-cols-[repeat(2,minmax(0,1fr))] sm:grid-cols-4")} style={columns ? { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` } : undefined}>
        {options.map((o) => (
          <label key={o.value} className="relative">
            <input type="radio" name={name} value={o.value} checked={value === o.value} onChange={() => onChange(o.value)} className="peer sr-only" />
            <span className={clsx(chip, value === o.value ? on : off)}>{o.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function CheckChips<T extends string>({ legend, values, options, onChange }: { legend: string; values: T[]; options: { value: T; label: ReactNode }[]; onChange: (v: T[]) => void }) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-semibold text-fg">{legend}</legend>
      <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-2 sm:grid-cols-4">
        {options.map((o) => {
          const checked = values.includes(o.value);
          return (
            <label key={o.value} className="relative">
              <input type="checkbox" checked={checked} onChange={() => onChange(checked ? values.filter((v) => v !== o.value) : [...values, o.value])} className="peer sr-only" />
              <span className={clsx(chip, checked ? on : off)}>{o.label}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

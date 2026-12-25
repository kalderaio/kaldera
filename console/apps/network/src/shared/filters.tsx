import { useSearchParams } from "react-router";
import { Select } from "@openkaldera/ui";

/** Filters kept in the URL, so a filtered list can be shared and old addresses can land on one (?kind=post). */
export function useUrlFilters<K extends string>(keys: readonly K[]): [Record<K, string>, (k: K, v: string) => void] {
  const [params, setParams] = useSearchParams();
  const values = Object.fromEntries(keys.map((k) => [k, params.get(k) ?? ""])) as Record<K, string>;
  const set = (k: K, v: string) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (v) next.set(k, v);
        else next.delete(k);
        return next;
      },
      { replace: true },
    );
  return [values, set];
}

/** A compact labelled select for a list's filter bar. */
export function FilterSelect({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[] }) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="text-fg-muted">{label}</span>
      <Select width="auto" value={value} onChange={(e) => onChange(e.target.value)} options={options} className="max-w-[14rem]" />
    </label>
  );
}

/** "Show retired" switch for a filter bar. */
export function RetiredToggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-center gap-2 text-sm text-fg-muted">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="size-4 accent-accent" />
      {label}
    </label>
  );
}

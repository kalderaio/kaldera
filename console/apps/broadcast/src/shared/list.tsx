import type { ReactNode } from "react";
import { clsx } from "clsx";
import { Search } from "lucide-react";
import { inputClass } from "@openkaldera/ui";
import { fmt, useBT } from "../text";

export const HEAD = "whitespace-nowrap border-b border-line px-4 py-2 text-start text-xs font-semibold text-fg-muted";
export const CELL = "border-b border-line px-4 py-2 text-start align-middle font-normal";

/** Every list of the app: the filters, the table and the pager in one panel. */
export function ListPanel({ label, stages, filters, children }: { label: string; stages?: ReactNode; filters: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={label} className="min-w-0 rounded-xl border border-line bg-surface shadow-card">
      {stages}
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">{filters}</div>
      {children}
    </section>
  );
}

export function SearchBox({ label, placeholder, value, onChange }: { label: string; placeholder?: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className="relative min-w-48 flex-1 md:max-w-md">
      <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" />
      <input type="search" aria-label={label} placeholder={placeholder ?? label} value={value} onChange={(e) => onChange(e.target.value)} className={clsx(inputClass, "ps-9")} />
    </div>
  );
}

export function ShownCount({ shown, total }: { shown: number; total: number }) {
  const t = useBT();
  return (
    <span aria-live="polite" className="text-sm tabular-nums text-fg-muted">
      {t("pageOf", { shown, total })}
    </span>
  );
}

/** Filter by stage, with how many are in each: one row above the list. */
export function StageFilter({ label, all, value, stages, onChange }: { label: string; all: number; value: string; stages: { key: string; label: string; count: number; tone?: "warn" | "bad" }[]; onChange: (key: string) => void }) {
  const t = useBT();
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1 border-b border-line px-3 py-2">
      {[{ key: "", label: t("stageAll"), count: all, tone: undefined }, ...stages].map((s) => {
        const on = value === s.key;
        return (
          <button
            key={s.key}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(on ? "" : s.key)}
            className={clsx("inline-flex min-h-8 items-center gap-2 rounded-lg px-3 text-sm max-lg:min-h-11", on ? "bg-accent-soft font-semibold text-accent" : "text-fg hover:bg-surface-2")}
          >
            {s.label}
            <span className={clsx("tabular-nums", s.tone && s.count > 0 ? `font-semibold ${s.tone === "bad" ? "text-bad" : "text-warn"}` : on ? "" : "text-fg-muted")}>{fmt.num(s.count)}</span>
          </button>
        );
      })}
    </div>
  );
}

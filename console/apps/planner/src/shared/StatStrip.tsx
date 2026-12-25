import { clsx } from "clsx";
import type { ReactNode } from "react";
import { Link } from "react-router";

export type Stat = {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: "ok" | "warn" | "bad" | "info" | "neutral";
  /** Makes the figure a link to what it counts. */
  to?: string;
  /** Makes the figure a filter of the page. */
  onToggle?: () => void;
  on?: boolean;
};

const TONE = { ok: "text-ok", warn: "text-warn", bad: "text-bad", info: "text-info", neutral: "text-fg" };

/** A page's key figures in one row, in the height of a table header instead of a row of cards. */
export function StatStrip({ label, stats }: { label: string; stats: Stat[] }) {
  return (
    <ul aria-label={label} className="grid shrink-0 grid-cols-3 overflow-hidden rounded-xl border border-line bg-surface shadow-card lg:auto-cols-fr lg:grid-flow-col lg:grid-cols-none">
      {stats.map((s) => {
        const body = (
          <>
            <span className="block text-xs font-medium text-fg-muted">{s.label}</span>
            <span className="mt-0.5 flex min-w-0 flex-wrap items-baseline gap-x-2">
              <span className={clsx("text-lg font-semibold leading-6 tabular-nums", TONE[s.tone ?? "neutral"])}>{s.value}</span>
              {s.hint && <span className="min-w-0 truncate text-xs text-fg-muted">{s.hint}</span>}
            </span>
          </>
        );
        const box = "block h-full w-full px-3.5 py-2 text-start";
        const live = "transition-colors hover:bg-surface-2 focus-visible:-outline-offset-2";
        return (
          <li key={s.label} className="-mb-px -me-px min-w-0 border-b border-e border-line">
            {s.to ? (
              <Link data-compact to={s.to} className={clsx(box, live)}>{body}</Link>
            ) : s.onToggle ? (
              <button type="button" aria-pressed={!!s.on} onClick={s.onToggle} className={clsx(box, live, s.on && "bg-accent-soft shadow-[inset_0_-2px_0_var(--c-accent)]")}>{body}</button>
            ) : (
              <div className={box}>{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

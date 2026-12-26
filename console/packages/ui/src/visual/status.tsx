import type { ReactNode } from "react";
import { CheckCircle2, Clock3, HelpCircle, OctagonX } from "lucide-react";
import { clsx } from "clsx";
import { freshnessLabel, type Freshness } from "../freshness";

/** Text colour per state (tokens pass AA in both themes). */
export const FRESHNESS_TEXT: Record<Freshness, string> = { ok: "text-ok", late: "text-warn", stopped: "text-bad", unknown: "text-fg-muted" };
/** CSS colour per state, for SVG strokes and fills. */
export const FRESHNESS_COLOR: Record<Freshness, string> = {
  ok: "var(--c-ok)",
  late: "var(--c-warn)",
  stopped: "var(--c-bad)",
  unknown: "var(--c-fg-subtle, var(--c-fg-muted))",
};

const ICON = { ok: CheckCircle2, late: Clock3, stopped: OctagonX, unknown: HelpCircle } as const;

/**
 * The status mark for small spaces (matrix cells, legends): a different shape per state, so colour is never the
 * only signal.
 */
export function StatusGlyph({ status, size = 12, className }: { status: Freshness; size?: number; className?: string }) {
  const c = FRESHNESS_COLOR[status];
  const s = size;
  return (
    <svg aria-hidden width={s} height={s} viewBox="0 0 12 12" className={clsx("shrink-0", className)}>
      {status === "ok" && <rect x="1" y="1" width="10" height="10" rx="2" fill={c} />}
      {status === "late" && (
        <>
          <rect x="1.5" y="1.5" width="9" height="9" rx="2" fill="none" stroke={c} strokeWidth="1.5" />
          <path d="M1.5 10.5 L10.5 1.5 L10.5 6 L6 10.5 Z" fill={c} />
        </>
      )}
      {status === "stopped" && <path d="M2 2 L10 10 M10 2 L2 10" stroke={c} strokeWidth="2.5" strokeLinecap="round" />}
      {status === "unknown" && <rect x="1.5" y="1.5" width="9" height="9" rx="2" fill="none" stroke={c} strokeWidth="1.2" strokeDasharray="2 1.5" />}
    </svg>
  );
}

/** Colour + icon + text, one encoding everywhere. Healthy is quiet; only stopped is loud. */
export function StatusBadge({ status, children, className }: { status: Freshness; children?: ReactNode; className?: string }) {
  const Icon = ICON[status];
  return (
    <span
      className={clsx(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-0.5 text-xs font-medium",
        status === "stopped" ? "bg-bad-soft text-bad" : status === "late" ? "bg-warn-soft text-warn" : FRESHNESS_TEXT[status],
        className,
      )}
    >
      <Icon aria-hidden className="size-3.5" />
      {children ?? freshnessLabel(status)}
    </span>
  );
}

/**
 * The one-line answer at the top of an operational page: "are we blind anywhere?". A polite live region, so a
 * change of verdict is announced.
 */
export function Verdict({ status, children, detail, actions }: { status: Freshness; children: ReactNode; detail?: ReactNode; actions?: ReactNode }) {
  const Icon = ICON[status];
  return (
    <div
      role="status"
      aria-live="polite"
      className={clsx(
        "mb-6 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border px-4 py-3 [.flex>&]:mb-0 [.grid>&]:mb-0",
        status === "stopped" ? "border-bad/40 bg-bad-soft" : status === "late" ? "border-warn/40 bg-warn-soft" : "border-line bg-surface",
      )}
    >
      <Icon aria-hidden className={clsx("size-6 shrink-0", FRESHNESS_TEXT[status])} />
      <div className="min-w-0 grow basis-48">
        <p className="text-base font-semibold text-fg">{children}</p>
        {detail && <p className="text-sm text-fg-muted">{detail}</p>}
      </div>
      {actions}
    </div>
  );
}

/** A legend that names each state with its shape, so the meaning never depends on colour. */
export function StatusLegend({ items, label }: { items: { status: Freshness; text: string }[]; label: string }) {
  return (
    <ul aria-label={label} className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-fg-muted">
      {items.map((i) => (
        <li key={i.status + i.text} className="inline-flex items-center gap-1.5">
          <StatusGlyph status={i.status} />
          {i.text}
        </li>
      ))}
    </ul>
  );
}

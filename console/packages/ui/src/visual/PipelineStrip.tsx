import { ChevronRight } from "lucide-react";
import { clsx } from "clsx";
import { freshnessLabel, type Freshness } from "../freshness";
import { FRESHNESS_TEXT, StatusGlyph } from "./status";

export type PipelineStage = { id: string; label: string; sublabel?: string; status: Freshness; href?: string; onActivate?: () => void };

const BORDER: Record<Freshness, string> = { ok: "border-line", late: "border-warn", stopped: "border-bad bg-bad-soft", unknown: "border-dashed border-line" };

/**
 * A row of stages on the data path (the six platform layers), as HTML: text wraps at any width, each stage is
 * a link in reading order, and its state is in its name. Use Pipeline for diagrams that branch.
 */
export function PipelineStrip({ label, stages }: { label: string; stages: PipelineStage[] }) {
  return (
    <ol aria-label={label} className="flex flex-wrap items-stretch gap-y-2">
      {stages.map((s, i) => {
        const body = (
          <>
            <StatusGlyph status={s.status} className="mt-0.5" />
            <span className="min-w-0">
              <span className="block text-sm font-semibold leading-tight text-fg">{s.label}</span>
              {s.sublabel && <span className={clsx("block text-xs", s.status === "ok" ? "text-fg-muted" : FRESHNESS_TEXT[s.status])}>{s.sublabel}</span>}
            </span>
          </>
        );
        const cls = clsx("flex h-full min-w-[8.5rem] items-start gap-2 rounded-lg border-2 px-3 py-2", BORDER[s.status]);
        return (
          <li key={s.id} className="flex flex-1 items-center">
            {s.href || s.onActivate ? (
              <a
                href={s.href ?? "#"}
                aria-label={`${s.label}${s.sublabel ? `, ${s.sublabel}` : ""}: ${freshnessLabel(s.status)}`}
                onClick={(e) => {
                  if (s.onActivate) {
                    e.preventDefault();
                    s.onActivate();
                  }
                }}
                className={clsx(cls, "flex-1 hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent")}
              >
                {body}
              </a>
            ) : (
              <span className={clsx(cls, "flex-1")} aria-label={`${s.label}: ${freshnessLabel(s.status)}`} role="img">
                {body}
              </span>
            )}
            {i < stages.length - 1 && <ChevronRight aria-hidden className={clsx("mx-1 size-4 shrink-0", s.status === "ok" ? "text-fg-subtle" : FRESHNESS_TEXT[s.status])} />}
          </li>
        );
      })}
    </ol>
  );
}

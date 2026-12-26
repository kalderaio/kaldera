import { Link } from "react-router";
import { clsx } from "clsx";
import { BellRing, Repeat } from "lucide-react";
import { formatRelative } from "@openkaldera/app-sdk";
import type { Alarm } from "../api/schemas";
import { useAT } from "./frame";
import { DrillBadge, fmtDuration, Person, SEV, SeverityBadge, sourceLabel, StateBadge, subjectText, usePeople } from "./ui";

/** One alarm as a row on the board: priority stripe, what and where, who has it, and the next escalation. */
export function AlarmCard({ alarm: a, now }: { alarm: Alarm; now: number }) {
  const t = useAT();
  const name = usePeople();
  const next = a.ladder.find((r) => r.state === "next");
  const open = a.state === "raised" || a.state === "acknowledged";
  return (
    <li className="relative flex min-w-0 overflow-hidden rounded-lg border border-line bg-surface shadow-card">
      <span aria-hidden className="w-1.5 shrink-0" style={{ background: SEV[a.severity].stroke, opacity: open ? 1 : 0.35 }} />
      <div className="flex min-w-0 flex-1 flex-col gap-2 p-[min(0.75rem,var(--d-pad))] sm:flex-row sm:items-center sm:gap-[var(--d-gap)]">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            {a.drill && <DrillBadge />}
            <SeverityBadge severity={a.severity} />
            <StateBadge alarm={a} />
            {a.flaps > 0 && (
              <span className="inline-flex items-center gap-1 text-xs text-fg-muted">
                <Repeat aria-hidden className="size-3.5" />
                {t("flapsShort", { n: a.flaps })}
              </span>
            )}
          </div>
          <Link to={`/alarms/a/${encodeURIComponent(a.id)}`} className="min-w-0 break-words text-sm font-semibold text-fg after:absolute after:inset-0 hover:underline">
            {a.title}
          </Link>
          <p className="text-xs text-fg-muted">
            {sourceLabel(t, a.source)} · {subjectText(t, a.subject)} · {t("raisedAgo", { when: formatRelative(a.raised_at, now) })}
            {a.count > 1 && ` · ${t("seenTimes", { n: a.count })}`}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-[var(--d-gap-s)] sm:justify-end">
          {a.assignee ? <Person email={a.assignee} name={name(a.assignee)} size="sm" /> : <span className="text-xs text-fg-muted">{a.team_id ? t("noOneOnDuty") : t("unrouted")}</span>}
          {open && a.state === "raised" && next?.due_at && !a.shelved && (
            <span className={clsx("inline-flex items-center gap-1 rounded-md bg-surface-2 px-1.5 py-0.5 text-xs tabular-nums", Date.parse(next.due_at) - now < 60_000 ? "text-bad" : "text-fg-muted")}>
              <BellRing aria-hidden className="size-3.5" />
              {t("escalatesIn", { time: fmtDuration(t, Date.parse(next.due_at) - now) })}
            </span>
          )}
        </div>
      </div>
    </li>
  );
}

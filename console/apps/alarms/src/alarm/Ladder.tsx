import { clsx } from "clsx";
import { formatDateTime } from "@openkaldera/app-sdk";
import type { Alarm, Rung } from "../api/schemas";
import { useAT, type AT } from "../shared/frame";
import { fmtDuration, hhmm, Person, targetLabel, usePeople } from "../shared/ui";

const STEP_KEY: Record<string, Parameters<AT>[0]> = { sending: "stepSending", sent: "stepSent", failed: "stepFailed", no_one: "stepNoOne", no_contact: "stepNoContact" };

/**
 * The escalation ladder as rungs from the first page to the duty head: who each rung reaches, when, and for the next
 * rung a ring that empties until it fires. Acknowledging stops the ladder; the rungs not reached are greyed.
 */
export function Ladder({ alarm: a, now }: { alarm: Alarm; now: number }) {
  const t = useAT();
  const name = usePeople();
  if (!a.notify || a.ladder.length === 0) {
    return (
      <section aria-labelledby="al-ladder" className="rounded-xl border border-line bg-surface p-4 shadow-card">
        <h2 id="al-ladder" className="type-heading text-fg">{t("ladderTitle")}</h2>
        <p className="mt-1 text-sm text-fg-muted">{a.team_id ? t("ladderNoNotify") : t("ladderUnrouted")}</p>
      </section>
    );
  }
  const from = Date.parse(a.escalate_from);
  const status = a.state !== "raised" ? t("ladderStopped") : a.shelved ? t("ladderShelved") : t("ladderRunning");
  return (
    <section aria-labelledby="al-ladder" className="rounded-xl border border-line bg-surface p-4 shadow-card">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="al-ladder" className="type-heading text-fg">{t("ladderTitle")}</h2>
        <span className="text-xs text-fg-muted">{status}</span>
      </div>
      <ol className="flex flex-col gap-0 md:flex-row md:items-start">
        {a.ladder.map((r, i) => (
          <li key={r.level} className="flex min-w-0 flex-1 gap-3 md:flex-col md:items-center md:text-center">
            <div className="flex flex-col items-center md:w-full md:flex-row">
              <span aria-hidden className={clsx("hidden h-0.5 flex-1 md:block", i === 0 ? "invisible" : r.state === "reached" ? "bg-accent" : "bg-line")} />
              <RungMark rung={r} from={from} now={now} />
              <span aria-hidden className={clsx("w-0.5 flex-1 md:h-0.5 md:w-auto", i === a.ladder.length - 1 ? "invisible" : a.ladder[i + 1]!.state === "reached" ? "bg-accent" : "bg-line", "min-h-6 md:min-h-0")} />
            </div>
            <div className="flex min-w-0 flex-col gap-1 pb-4 md:items-center md:px-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-fg-muted">{t("rungLevel", { n: r.level + 1 })} · {targetLabel(t, r.target)}</span>
              {r.email ? <Person email={r.email} name={name(r.email)} size="sm" /> : <span className="text-sm text-bad">{t("noOneOnDuty")}</span>}
              <span className="text-xs text-fg-muted">{r.after_minutes === 0 ? t("rungAtOnce") : t("rungAfter", { time: fmtDuration(t, r.after_minutes * 60_000) })}</span>
              <RungState rung={r} now={now} />
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

function RungMark({ rung: r, from, now }: { rung: Rung; from: number; now: number }) {
  const R = 18;
  const C = 2 * Math.PI * R;
  const due = r.due_at ? Date.parse(r.due_at) : from;
  const left = r.state === "next" && due > from ? Math.max(0, Math.min(1, (due - now) / (due - from))) : 0;
  const tone = r.state === "reached" ? (r.step?.status === "sent" ? "var(--c-accent)" : "var(--c-bad)") : r.state === "next" ? "var(--c-warn)" : "var(--c-line)";
  return (
    <svg aria-hidden viewBox="0 0 44 44" className="size-11 shrink-0">
      <circle cx="22" cy="22" r={R} fill={r.state === "reached" ? tone : "var(--c-surface)"} stroke={r.state === "next" ? "var(--c-line)" : tone} strokeWidth="3" />
      {r.state === "next" && <circle cx="22" cy="22" r={R} fill="none" stroke={tone} strokeWidth="3" strokeDasharray={`${C * left} ${C}`} transform="rotate(-90 22 22)" strokeLinecap="round" />}
      <text x="22" y="22" dy="0.35em" textAnchor="middle" fontSize="14" fontWeight="700" fill={r.state === "reached" ? "var(--c-surface)" : r.state === "stopped" ? "var(--c-fg-subtle)" : "var(--c-fg)"}>{r.level + 1}</text>
    </svg>
  );
}

function RungState({ rung: r, now }: { rung: Rung; now: number }) {
  const t = useAT();
  if (r.state === "reached" && r.step) {
    const ok = r.step.status === "sent" || r.step.status === "sending";
    return (
      <span className={clsx("text-xs", ok ? "text-ok" : "text-bad")}>
        {t(STEP_KEY[r.step.status] ?? "stepSent")} · {formatDateTime(r.step.at, hhmm)}
      </span>
    );
  }
  if (r.state === "next" && r.due_at) {
    const ms = Date.parse(r.due_at) - now;
    return <span className="text-sm font-semibold tabular-nums text-warn" role="timer">{ms > 0 ? t("rungIn", { time: fmtDuration(t, ms) }) : t("rungDue")}</span>;
  }
  if (r.state === "stopped") return <span className="text-xs text-fg-subtle">{t("rungNotNeeded")}</span>;
  return <span className="text-xs text-fg-muted">{r.due_at ? t("rungAt", { time: formatDateTime(r.due_at, hhmm) }) : t("rungWaiting")}</span>;
}

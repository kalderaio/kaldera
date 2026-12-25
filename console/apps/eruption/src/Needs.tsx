import type { ReactNode } from "react";
import { Link } from "react-router";
import { formatSeconds } from "@openkaldera/app-sdk";
import { Button, buttonClass, FieldError } from "@openkaldera/ui";
import { useAcknowledge } from "./api";
import type { Need } from "./model";
import type { Rights } from "./Situation";
import { useET, volcanoLink, type Clock } from "./shared";

export function Needs({ items, moreAlarms, missing, volcano, rights, now, clock }: { items: Need[]; moreAlarms: number; missing: string; volcano: string; rights: Rights; now: number; clock: Clock }) {
  const t = useET();
  const ack = useAcknowledge(volcano);
  const link = `${buttonClass("secondary")} shrink-0 max-sm:h-11`;
  const row = (n: Need): { why: string; what: string; bad: boolean; action: ReactNode } => {
    if (n.kind === "alarm") {
      const a = n.alarm;
      return {
        why: t("notAcknowledged", { time: formatSeconds(Math.max(60, Math.floor((now - Date.parse(a.raised_at)) / 60_000) * 60)) }),
        what: a.title,
        bad: a.severity === "critical" || a.severity === "high",
        action: rights.acknowledge ? (
          <Button className="shrink-0 max-sm:h-11" aria-label={t("acknowledgeOf", { title: a.title })} loading={ack.isPending && ack.variables === a.id} onClick={() => ack.mutate(a.id)}>{t("acknowledge")}</Button>
        ) : null,
      };
    }
    if (n.kind === "notice")
      return {
        why: n.why === "none" || !n.at ? t("noticeNone") : t(n.why === "overdue" ? "noticeOverdue" : "noticeDue", { time: clock(n.at) }),
        what: t("nextNotice"),
        bad: n.why === "overdue",
        action: rights.notice ? <Link className={link} to={n.open ? `/aviation/notices/${encodeURIComponent(n.open)}` : volcanoLink("/aviation/compose", volcano)}>{t(n.open ? "finishNotice" : "prepareNotice")}</Link> : null,
      };
    return { why: t("levelNotReviewed"), what: t("reviewLevelTitle"), bad: false, action: rights.level ? <Link className={link} to={volcanoLink("/assessment/new", volcano)}>{t("reviewLevel")}</Link> : null };
  };
  const total = items.length + moreAlarms;
  return (
    <section aria-labelledby="needs-now">
      <h2 id="needs-now" className="type-subheading text-fg">
        {t("needsNow")} {total > 0 && <span className="font-normal tabular-nums text-fg-muted">{total}</span>}
      </h2>
      {missing && <p className="mt-1 text-sm text-warn">{t("needsUnknown", { parts: missing })}</p>}
      {total === 0 && !missing && <p className="mt-1 text-sm text-fg-muted">{t("needsNothing")}</p>}
      {items.length > 0 && (
        <ul className="mt-2 grid gap-2 md:grid-cols-2 lg:grid-cols-3">
          {items.map((n) => {
            const r = row(n);
            return (
              <li key={n.id} className="flex items-center justify-between gap-3 rounded-xl border border-line bg-surface px-3 py-2">
                <span className="min-w-0">
                  <span className={`block text-xs font-semibold ${r.bad ? "text-bad" : "text-warn"}`}>{r.why}</span>
                  <span className="block break-words text-sm font-medium text-fg">{r.what}</span>
                </span>
                {r.action}
              </li>
            );
          })}
        </ul>
      )}
      {moreAlarms > 0 && (
        <p className="mt-2 text-sm text-fg-muted">
          {t("moreAlarms", { count: moreAlarms })}. <Link to="/alarms" className="text-link hover:underline">{t("openAlarms")}</Link>
        </p>
      )}
      {ack.error && <FieldError id="ack-error">{ack.error.message}</FieldError>}
    </section>
  );
}

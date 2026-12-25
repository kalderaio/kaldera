import { History as HistoryIcon } from "lucide-react";
import { Container, EmptyState } from "@openkaldera/ui";
import type { Plan } from "../api/schemas";
import { Avatar } from "../shared/bits";
import { fmt, usePT } from "../shared/text";
import { usePeople } from "../shared/usePlanner";
import { PlanStatusBadge } from "./status";

/** The approval trail: who moved the plan, when, from what to what, and why. */
export function History({ plan }: { plan: Plan }) {
  const t = usePT();
  const people = usePeople();
  if (plan.reviews.length === 0) return <EmptyState icon={HistoryIcon} title={t("noHistoryTitle")} description={t("noHistoryBody")} />;
  return (
    <Container title={t("approvalTrail")}>
      <ol className="relative flex flex-col gap-5 border-s border-line ps-5">
        {[...plan.reviews].reverse().map((r) => (
          <li key={r.id} className="relative">
            <span className="absolute -start-[2.05rem] top-0">
              <Avatar email={r.by} size="sm" />
            </span>
            <p className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-medium text-fg">{t("reviewLine", { who: people.nameOf(r.by), action: t(`planActionPast_${r.action as "submit"}`) })}</span>
              {(r.to as Plan["status"]) && <PlanStatusBadge status={r.to as Plan["status"]} />}
              <time dateTime={r.at} className="text-xs text-fg-muted">{fmt.dateTime(r.at)}</time>
            </p>
            {r.comment && <blockquote className="mt-1.5 rounded-lg bg-surface-2 px-3 py-2 text-sm text-fg">{r.comment}</blockquote>}
          </li>
        ))}
      </ol>
    </Container>
  );
}

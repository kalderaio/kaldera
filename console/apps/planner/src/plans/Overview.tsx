import { Link } from "react-router";
import { Container } from "@openkaldera/ui";
import type { Plan } from "../api/schemas";
import { Avatar } from "../shared/bits";
import { fmt, usePT } from "../shared/text";
import { usePeople, useStations } from "../shared/usePlanner";

export function Overview({ plan }: { plan: Plan }) {
  const t = usePT();
  const people = usePeople();
  const stations = useStations();
  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col gap-3">
        <Container title={t("objectives")}>
          {plan.objectives ? <p className="whitespace-pre-wrap text-sm text-fg">{plan.objectives}</p> : <p className="text-sm text-fg-subtle">{t("noObjectives")}</p>}
        </Container>
        <Container title={t("logistics")}>
          {plan.logistics ? <p className="whitespace-pre-wrap text-sm text-fg">{plan.logistics}</p> : <p className="text-sm text-fg-subtle">{t("noLogistics")}</p>}
        </Container>
      </div>
      <div className="flex min-w-0 flex-col gap-3">
        <Container title={t("team")} description={t("teamCount", { count: plan.team.length })} flush>
          <ul className="divide-y divide-line">
            {plan.team.map((m) => (
              <li key={m.email} className="flex items-center gap-3 px-4 py-1.5">
                <Avatar email={m.email} size="sm" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-fg">{people.nameOf(m.email)}</span>
                  <span className="text-xs text-fg-muted">{people.byEmail.get(m.email)?.team}</span>
                </span>
                <span className="text-xs font-medium text-fg-muted">{t(`role_${m.role}`)}</span>
              </li>
            ))}
          </ul>
        </Container>
        <Container title={t("targetStations")}>
          {plan.stations.length ? (
            <ul className="flex flex-wrap gap-2">
              {plan.stations.map((s) => (
                <li key={s}>
                  <Link to={`/stations/${encodeURIComponent(s)}`} className="inline-flex rounded-md bg-surface-2 px-2 py-1 text-sm text-fg hover:bg-accent-soft">
                    {stations.label(s)}
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-fg-subtle">{t("noStations")}</p>
          )}
        </Container>
        <Container title={t("schedule")}>
          <dl className="grid grid-cols-[8rem_minmax(0,1fr)] gap-y-2 text-sm">
            <dt className="text-fg-muted">{t("planned")}</dt>
            <dd className="text-fg">{t("dateRange", { from: fmt.dayYear(plan.start), to: fmt.dayYear(plan.end) })}</dd>
            <dt className="text-fg-muted">{t("baseline")}</dt>
            <dd className="text-fg">{plan.baseline_start && plan.baseline_end ? t("dateRange", { from: fmt.dayYear(plan.baseline_start), to: fmt.dayYear(plan.baseline_end) }) : t("noBaseline")}</dd>
            <dt className="text-fg-muted">{t("created")}</dt>
            <dd className="text-fg-muted">{t("createdBy", { who: people.nameOf(plan.created_by), when: fmt.ago(plan.created_at) })}</dd>
          </dl>
        </Container>
      </div>
    </div>
  );
}

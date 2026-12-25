/** A volcano's alert level now, how long it has been in force, the report that decided it, and its last year. */
import { Link } from "react-router";
import { useLocale, useT } from "@openkaldera/app-sdk";
import { Card, CardHeader, ErrorState, Loading } from "@openkaldera/ui";
import { useLevels } from "../api/assessments";
import type { Volcano } from "../api/schemas";
import { LevelBadge } from "../levels/LevelBadge";
import { LevelTimeline } from "../levels/LevelTimeline";
import { assessmentMessages } from "../messages";
import { formatDate } from "../shared/format";
import { useAppPath } from "../shared/context";
import { zonedDate } from "../shared/period";

export function VolcanoLevelCard({ volcano }: { volcano: Volcano }) {
  const t = useT(assessmentMessages);
  const locale = useLocale();
  const path = useAppPath();
  const q = useLevels(volcano.id);
  const cur = q.data?.current ?? null;
  const days = cur ? Math.max(0, Math.floor((Date.now() - Date.parse(cur.since)) / 86_400_000)) : 0;
  return (
    <Card>
      <CardHeader title={t("levelCardTitle", { volcano: volcano.display_name })} description={t("levelCardDescription")} />
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : q.isPending ? (
        <Loading />
      ) : (
        <div className="flex flex-col gap-5 p-4">
          <div className="flex flex-wrap items-center gap-5">
            <LevelBadge level={cur?.level ?? null} size="lg" />
            <div className="text-sm">
              {cur ? (
                <>
                  <p className="text-fg">{t("levelSince", { date: formatDate(zonedDate(Date.parse(cur.since), volcano.timezone), locale), days })}</p>
                  <p className="mt-1 text-fg-muted">
                    {t("levelDecidedBy", { by: cur.by || "–" })}
                    {cur.assessment_id && (
                      <>
                        {" · "}
                        <Link to={path(`reports/${cur.assessment_id}`)} className="font-medium text-link hover:underline">{t("levelReportLink")}</Link>
                      </>
                    )}
                  </p>
                </>
              ) : (
                <p className="max-w-sm text-fg-muted">{t("levelNoneBody")}</p>
              )}
            </div>
          </div>
          <LevelTimeline history={q.data?.history ?? []} tz={volcano.timezone} />
        </div>
      )}
    </Card>
  );
}

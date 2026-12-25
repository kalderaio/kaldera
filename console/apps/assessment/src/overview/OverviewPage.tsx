/** Assessment overview. */
import { Link } from "react-router";
import { Plus } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { VolcanoMissing } from "@openkaldera/registry";
import { buttonClass, Card, CardHeader, EmptyState, ErrorState, Loading, PageHeader } from "@openkaldera/ui";
import { useAssessments } from "../api/assessments";
import { useAssessmentStream } from "../api/stream";
import { assessmentMessages } from "../messages";
import { useAppPath, useRights, useVolcano } from "../shared/context";
import { MiniList } from "../shared/MiniList";
import { TodayCard } from "./TodayCard";
import { VolcanoLevelCard } from "./VolcanoLevelCard";

export function OverviewPage() {
  const t = useT(assessmentMessages);
  const { query, volcano, missing } = useVolcano();
  const rights = useRights();
  const path = useAppPath();
  useAssessmentStream(volcano?.id ?? null);
  const queue = useAssessments(volcano ? { volcano: volcano.id, status: "in_review", limit: 5, offset: 0 } : null);
  const latest = useAssessments(volcano ? { volcano: volcano.id, status: "published", limit: 5, offset: 0 } : null);

  if (query.isPending) return <Loading />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  if (missing) return <VolcanoMissing volcano={missing} app={t("appName")} headingLevel={1} />;
  if (!volcano) return <EmptyState headingLevel={1} title={t("noVolcano")} description={t("noVolcanoBody")} />;

  return (
    <>
      <PageHeader
        title={t("overviewTitle")}
        description={t("overviewDescription", { volcano: volcano.display_name })}
        actions={
          rights.write && (
            <Link to={path("new")} className={buttonClass("primary")}>
              <Plus aria-hidden className="size-4" />
              {t("newReport")}
            </Link>
          )
        }
      />
      <div className="mb-4">
        <VolcanoLevelCard volcano={volcano} />
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <TodayCard volcano={volcano} />
        <Card>
          <CardHeader title={t("queueTitle", { count: queue.data?.total ?? 0 })} description={t("queueDescription")} />
          {queue.isError ? <ErrorState error={queue.error} /> : queue.isPending ? <Loading /> : <MiniList items={queue.data.assessments} empty={t("queueEmpty")} />}
        </Card>
        <Card>
          <CardHeader title={t("latestTitle")} actions={<Link to={path("reports")} className="text-sm font-medium text-link hover:underline">{t("allReports")}</Link>} />
          {latest.isError ? <ErrorState error={latest.error} /> : latest.isPending ? <Loading /> : <MiniList items={latest.data.assessments} empty={t("latestEmpty")} />}
        </Card>
      </div>
    </>
  );
}

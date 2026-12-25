/** The daily report due now (today, or yesterday's until 08:00 local): start it, continue it, or see its review. */
import { useState } from "react";
import { useNavigate } from "react-router";
import { CalendarCheck2, FilePen, FileSearch, FileCheck2 } from "lucide-react";
import { useLocale, useT } from "@openkaldera/app-sdk";
import { Button, Card, CardHeader, ErrorState, Loading } from "@openkaldera/ui";
import { AlreadyExists, createAssessment, useAssessments } from "../api/assessments";
import type { Volcano } from "../api/schemas";
import { assessmentMessages } from "../messages";
import { useAppPath, useRights } from "../shared/context";
import { formatDate } from "../shared/format";
import { defaultPeriod, zonedMidnight } from "../shared/period";
import { StatusPill } from "../shared/pills";

export function TodayCard({ volcano }: { volcano: Volcano }) {
  const t = useT(assessmentMessages);
  const locale = useLocale();
  const navigate = useNavigate();
  const rights = useRights();
  const path = useAppPath();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const { from } = defaultPeriod("daily", volcano.timezone);
  const start = zonedMidnight(from, volcano.timezone);
  const q = useAssessments({ volcano: volcano.id, kind: "daily", start, end: start + 1, limit: 10, offset: 0 });
  const current = q.data?.assessments.find((a) => a.status !== "withdrawn") ?? null;

  const begin = async () => {
    setBusy(true);
    setError(null);
    try {
      const a = await createAssessment({ volcano: volcano.id, kind: "daily", period_start: from });
      navigate(path(`reports/${a.id}`));
    } catch (e) {
      if (e instanceof AlreadyExists) navigate(path(`reports/${e.existingId}`));
      else setError(e);
    } finally {
      setBusy(false);
    }
  };

  const Icon = !current ? CalendarCheck2 : current.status === "draft" ? FilePen : current.status === "in_review" ? FileSearch : FileCheck2;
  return (
    <Card>
      <CardHeader title={t("todayTitle")} description={formatDate(from, locale, { weekday: "long", day: "numeric", month: "long", year: "numeric" })} />
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : q.isPending ? (
        <Loading />
      ) : (
        <div className="flex items-start gap-4 p-4">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
            <Icon aria-hidden className="size-6" />
          </span>
          <div className="min-w-0 flex-1">
            {current ? (
              <>
                <div className="flex items-center gap-2">
                  <StatusPill status={current.status} />
                  <span className="text-xs text-fg-muted">{t("byAuthor", { author: current.author || "–" })}</span>
                </div>
                <p className="mt-1.5 text-sm text-fg-muted">{t(current.status === "draft" ? "todayDraftBody" : current.status === "in_review" ? "todayReviewBody" : "todayPublishedBody")}</p>
                <div className="mt-3">
                  <Button size="sm" onClick={() => navigate(path(`reports/${current.id}`))}>
                    {t(current.status === "draft" ? "todayContinue" : "todayOpen")}
                  </Button>
                </div>
              </>
            ) : (
              <>
                <p className="text-sm text-fg-muted">{t("todayNoneBody")}</p>
                {rights.write ? (
                  <div className="mt-3">
                    <Button size="sm" disabled={busy} onClick={() => void begin()}>{t("todayStart")}</Button>
                  </div>
                ) : (
                  <p className="mt-2 text-xs text-fg-muted">{t("needWrite")}</p>
                )}
                {error ? <div className="mt-3"><ErrorState error={error} /></div> : null}
              </>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}

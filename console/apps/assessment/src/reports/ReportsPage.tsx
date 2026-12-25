/** Every report, newest period first. A whole row opens the report; the period stays a link for the keyboard and new tabs. */
import { Link, useNavigate, useSearchParams } from "react-router";
import { Plus } from "lucide-react";
import { useLocale, useT } from "@openkaldera/app-sdk";
import { VolcanoMissing } from "@openkaldera/registry";
import { buttonClass, Card, EmptyState, ErrorState, fieldClass, Loading, PageHeader, Pagination, Select, Table, Td, Th } from "@openkaldera/ui";
import { usePlatformPermissions } from "@openkaldera/sdk";
import { useAssessments } from "../api/assessments";
import { KINDS, STATUSES, type Kind, type Status } from "../api/schemas";
import { useAssessmentStream } from "../api/stream";
import { LevelBadge } from "../levels/LevelBadge";
import { assessmentMessages } from "../messages";
import { useAppPath, useRights, useVolcano } from "../shared/context";
import { periodText } from "../shared/format";
import { addDays, zonedMidnight } from "../shared/period";
import { KIND_KEY, KindLabel, STATUS_KEY, StatusPill } from "../shared/pills";

const SIZE = 25;

export function ReportsPage() {
  const t = useT(assessmentMessages);
  const locale = useLocale();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { query, volcano, missing, tz } = useVolcano();
  const rights = useRights();
  const path = useAppPath();
  const canPeriodic = usePlatformPermissions(["obslog.reports.read"]).can("obslog.reports.read");
  useAssessmentStream(volcano?.id ?? null);
  const kind = (params.get("kind") ?? "") as Kind | "";
  const status = (params.get("status") ?? "") as Status | "";
  const from = params.get("from") ?? "";
  const to = params.get("to") ?? "";
  const page = Math.max(1, Number(params.get("page")) || 1);
  const start = from ? zonedMidnight(from, tz) : undefined;
  const end = to ? zonedMidnight(addDays(to, 1), tz) : undefined;
  const list = useAssessments(volcano ? { volcano: volcano.id, kind, status, start: Number.isFinite(start) ? start : undefined, end: Number.isFinite(end) ? end : undefined, limit: SIZE, offset: (page - 1) * SIZE } : null);

  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    if (k !== "page") next.delete("page");
    setParams(next, { replace: true });
  };

  if (query.isPending) return <Loading />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  if (missing) return <VolcanoMissing volcano={missing} app={t("appName")} headingLevel={1} />;
  if (!volcano) return <EmptyState headingLevel={1} title={t("noVolcano")} description={t("noVolcanoBody")} />;

  const total = list.data?.total ?? 0;
  return (
    <>
      <PageHeader
        title={t("reportsTitle")}
        description={t("reportsDescription", { volcano: volcano.display_name })}
        actions={
          <>
            {canPeriodic && (
              <Link to={`/obslog/reports?volcano=${encodeURIComponent(volcano.id)}`} className={buttonClass("secondary")}>
                {t("periodicReports")}
              </Link>
            )}
            {rights.write && (
              <Link to={path("new")} className={buttonClass("primary")}>
                <Plus aria-hidden className="size-4" />
                {t("newReport")}
              </Link>
            )}
          </>
        }
      />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="text-sm">
          <span className="type-eyebrow mb-1 block">{t("filterKind")}</span>
          <Select width="auto" value={kind} onChange={(e) => set("kind", e.target.value)} options={[{ value: "", label: t("anyKind") }, ...KINDS.map((k) => ({ value: k, label: t(KIND_KEY[k]) }))]} />
        </label>
        <label className="text-sm">
          <span className="type-eyebrow mb-1 block">{t("filterStatus")}</span>
          <Select width="auto" value={status} onChange={(e) => set("status", e.target.value)} options={[{ value: "", label: t("anyStatus") }, ...STATUSES.map((s) => ({ value: s, label: t(STATUS_KEY[s]) }))]} />
        </label>
        <label className="text-sm">
          <span className="type-eyebrow mb-1 block">{t("filterFrom")}</span>
          <input type="date" className={fieldClass} value={from} onChange={(e) => set("from", e.target.value)} />
        </label>
        <label className="text-sm">
          <span className="type-eyebrow mb-1 block">{t("filterTo")}</span>
          <input type="date" className={fieldClass} value={to} min={from || undefined} onChange={(e) => set("to", e.target.value)} />
        </label>
      </div>
      <Card>
        {list.isError ? (
          <ErrorState error={list.error} onRetry={() => list.refetch()} />
        ) : list.isPending ? (
          <Loading />
        ) : total === 0 ? (
          <EmptyState title={t("reportsEmpty")} description={t("reportsEmptyBody")} />
        ) : (
          <>
            <div className="overflow-x-auto">
              <Table label={t("reportsTable")}>
                <thead>
                  <tr>
                    <Th>{t("colPeriod")}</Th>
                    <Th>{t("colKind")}</Th>
                    <Th>{t("colStatus")}</Th>
                    <Th>{t("colLevel")}</Th>
                    <Th>{t("colAuthor")}</Th>
                    <Th>{t("colReviewer")}</Th>
                  </tr>
                </thead>
                <tbody>
                  {list.data.assessments.map((a) => (
                    <tr
                      key={a.id}
                      className="cursor-pointer hover:bg-surface-2"
                      onClick={(e) => {
                        if ((e.target as HTMLElement).closest("a") || window.getSelection()?.toString()) return;
                        navigate(path(`reports/${a.id}`));
                      }}
                    >
                      <Td><Link to={path(`reports/${a.id}`)} className="font-medium text-link hover:underline">{periodText(a, locale)}</Link></Td>
                      <Td><KindLabel kind={a.kind} /></Td>
                      <Td><StatusPill status={a.status} /></Td>
                      <Td>{a.level ? <LevelBadge level={a.level} size="sm" /> : <span className="text-xs text-fg-muted">{t("levelKept")}</span>}</Td>
                      <Td><span className="text-xs text-fg-muted">{a.author || "–"}</span></Td>
                      <Td><span className="text-xs text-fg-muted">{a.reviewer || "–"}</span></Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
            <div className="flex items-center justify-between gap-3 border-t border-line px-4 py-2 text-sm">
              <span className="tabular-nums text-fg-muted">{t("showing", { from: (page - 1) * SIZE + 1, to: Math.min(total, page * SIZE), total })}</span>
              <Pagination page={page} pageCount={Math.max(1, Math.ceil(total / SIZE))} onChange={(p) => set("page", p > 1 ? String(p) : "")} />
            </div>
          </>
        )}
      </Card>
    </>
  );
}

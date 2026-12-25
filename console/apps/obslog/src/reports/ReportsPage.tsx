/**
 * Periodic reports: the last weeks of daily reports as a row of days coloured by where each stands, then every report
 * with its kind, period, version and status, and starting a new one.
 */
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { Plus } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { VolcanoMissing } from "@openkaldera/registry";
import { z } from "zod";
import { zonedDate, zonedMidnight } from "@openkaldera/app-assessment/period";
import { apiFetch, ApiError, AssistantDraftNotice, useAssistantDraft, withAssistantDraft } from "@openkaldera/sdk";
import { Badge, Button, Card, Dialog, EmptyState, ErrorState, FormField, Input, Loading, PageHeader, Pager, Select, useNow } from "@openkaldera/ui";
import { qs, useCreateReport, useReports } from "../api/hooks";
import { BASE, REPORT_KINDS, REPORT_STATUSES, reportSchema, type Report, type ReportKind } from "../api/schemas";
import { op } from "../shared/paths";
import { usePerms } from "../shared/perms";
import { useVolcano } from "../shared/volcano";
import { fmt, useOT, type OT } from "../text";
import { startFromDraft, type ReportStart } from "./assistantDraft";

const DAY = 86_400_000;
const COVER_DAYS = 28;
const PAGE = 25;

export const statusTone = (r: Pick<Report, "status">) => (r.status === "signed" ? "ok" : r.status === "submitted" ? "info" : "neutral");

export function periodText(t: OT, r: Pick<Report, "kind" | "period_start" | "period_end" | "timezone">) {
  const end = Date.parse(r.period_end) - 1;
  if (r.kind === "six_hourly") return t("periodSix", { date: fmt.date(r.period_start, r.timezone), from: fmt.time(r.period_start, r.timezone), to: fmt.time(r.period_end, r.timezone) });
  if (r.kind === "daily") return fmt.date(r.period_start, r.timezone);
  return t("periodRange", { from: fmt.date(r.period_start, r.timezone), to: fmt.date(end, r.timezone) });
}

export function ReportsPage() {
  const t = useOT();
  const perms = usePerms();
  const now = useNow(60_000);
  const [params, setParams] = useSearchParams();
  const { query, volcano, missing, tz } = useVolcano();
  const kind = params.get("kind") ?? "";
  const status = params.get("status") ?? "";
  const [page, setPage] = useState(0);
  const [creating, setCreating] = useState(false);
  const assistant = useAssistantDraft("obslog_report");
  const opened = useRef(false);
  const canWrite = perms.can("obslog.reports.write");
  // An assistant draft chooses the volcano and opens the new-report form preselected; creating it stays the person's click.
  useEffect(() => {
    const d = assistant.draft;
    if (!d || opened.current || !query.data || !canWrite) return;
    const want = query.data.find((v) => v.id === d.fields.volcano)?.id;
    if (want && volcano?.id !== want) {
      const next = new URLSearchParams(params);
      next.set("volcano", want);
      setParams(next, { replace: true });
      return;
    }
    opened.current = true;
    setCreating(true);
  }, [assistant.draft, query.data, volcano?.id, canWrite]); // eslint-disable-line react-hooks/exhaustive-deps
  const reports = useReports({ volcano: volcano?.id, kind: kind || undefined, status: status || undefined, limit: PAGE, offset: page * PAGE });
  const dailies = useReports({ volcano: volcano?.id, kind: "daily", limit: 100 });
  const setFilter = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
    setPage(0);
  };

  if (query.isPending) return <Loading label={t("loading")} />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  if (missing) return <VolcanoMissing volcano={missing} app={t("appName")} headingLevel={1} />;
  if (!volcano) return <EmptyState headingLevel={1} title={t("noVolcano")} description={t("noVolcanoBody")} />;

  return (
    <>
      <PageHeader
        title={t("reportsTitle")}
        description={t("reportsDescription", { volcano: volcano.display_name })}
        actions={
          <>
            {perms.can("obslog.reports.write") && (
              <Button variant="primary" onClick={() => setCreating(true)}>
                <Plus aria-hidden className="size-4" />
                {t("newReport")}
              </Button>
            )}
          </>
        }
      />
      {assistant.id && (
        <div className="mb-4">
          <AssistantDraftNotice state={assistant} />
        </div>
      )}
      <Card className="mb-4 p-4">
        <h2 className="mb-1 text-sm font-semibold text-fg">{t("coverageTitle", { days: COVER_DAYS })}</h2>
        <p className="mb-3 text-xs text-fg-muted">{t("coverageHint")}</p>
        {dailies.isError ? <ErrorState error={dailies.error} onRetry={() => dailies.refetch()} /> : <Coverage reports={dailies.data?.reports ?? []} now={now} tz={tz} />}
      </Card>
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <FormField label={t("fKindFilter")}>
          <Select width="auto" value={kind} onChange={(e) => setFilter("kind", e.target.value)} options={[{ value: "", label: t("allKinds") }, ...REPORT_KINDS.map((k) => ({ value: k, label: t(`rkind_${k}`) }))]} />
        </FormField>
        <FormField label={t("fStatusFilter")}>
          <Select width="auto" value={status} onChange={(e) => setFilter("status", e.target.value)} options={[{ value: "", label: t("allStatuses") }, ...REPORT_STATUSES.map((k) => ({ value: k, label: t(`rstatus_${k}`) }))]} />
        </FormField>
      </div>
      <Card>
        {reports.isError ? (
          <ErrorState error={reports.error} onRetry={() => reports.refetch()} />
        ) : reports.isPending ? (
          <Loading label={t("loading")} />
        ) : reports.data.reports.length === 0 ? (
          <EmptyState title={t("noReports")} description={perms.can("obslog.reports.write") ? t("noReportsWriter") : t("noReportsBody")} />
        ) : (
          <>
            <ul className="divide-y divide-line">
              {reports.data.reports.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
                  <Badge>{t(`rkind_${r.kind}`)}</Badge>
                  <Link to={op(`reports/${encodeURIComponent(r.id)}`)} className="min-w-0 font-semibold text-link hover:underline">
                    {periodText(t, r)}
                  </Link>
                  {r.version > 1 && <Badge tone="warn">{t("versionN", { n: r.version })}</Badge>}
                  {r.corrected_by && <Badge tone="warn">{t("superseded")}</Badge>}
                  <span className="text-xs text-fg-muted">{r.created_by}</span>
                  <span className="ms-auto flex items-center gap-2">
                    {r.publication && <Badge tone={r.publication.status === "sent" ? "ok" : r.publication.status === "failed" ? "bad" : "warn"}>{t(`pub_${r.publication.status}`)}</Badge>}
                    <Badge tone={statusTone(r)}>{t(`rstatus_${r.status}`)}</Badge>
                  </span>
                </li>
              ))}
            </ul>
            {reports.data.total > PAGE && <Pager page={page + 1} pageSize={PAGE} total={reports.data.total} noun={t("reportsNoun")} onPage={(p) => setPage(p - 1)} />}
          </>
        )}
      </Card>
      {creating && (
        <NewReportDialog
          volcano={volcano.id}
          tz={tz}
          start={assistant.draft ? startFromDraft(assistant.draft.fields, tz) : {}}
          carry={assistant.draft ? assistant.id : null}
          onClose={() => setCreating(false)}
        />
      )}
    </>
  );
}

function Coverage({ reports, now, tz }: { reports: Report[]; now: number; tz: string }) {
  const t = useOT();
  const days = Array.from({ length: COVER_DAYS }, (_, i) => zonedDate(now - (COVER_DAYS - 1 - i) * DAY, tz));
  const byDay = new Map<string, Report>();
  for (const r of [...reports].sort((a, b) => a.version - b.version)) byDay.set(zonedDate(Date.parse(r.period_start), tz), r);
  const fill = (r: Report | undefined) => (!r ? "transparent" : r.status === "signed" ? "var(--c-ok)" : r.status === "submitted" ? "var(--c-info)" : "var(--c-fg-subtle)");
  return (
    <div>
      <ol className="grid gap-1" style={{ gridTemplateColumns: `repeat(${COVER_DAYS}, minmax(0, 1fr))` }}>
        {days.map((d) => {
          const r = byDay.get(d);
          const label = t("coverageDay", { date: fmt.date(zonedMidnight(d, tz), tz), status: r ? t(`rstatus_${r.status}`) : t("noReport") });
          const cell = <span className="block h-8 rounded-sm border border-line" style={{ background: fill(r) }} />;
          return (
            <li key={d}>
              {r ? (
                <Link to={op(`reports/${encodeURIComponent(r.id)}`)} aria-label={label} title={label} className="block rounded-sm focus-visible:outline-2 focus-visible:outline-accent">
                  {cell}
                </Link>
              ) : (
                <span role="img" aria-label={label} title={label}>
                  {cell}
                </span>
              )}
            </li>
          );
        })}
      </ol>
      <div className="mt-1 flex justify-between text-xs text-fg-muted">
        <span>{fmt.date(zonedMidnight(days[0]!, tz), tz)}</span>
        <span>{t("today")}</span>
      </div>
      <p className="mt-2 flex flex-wrap gap-3 text-xs text-fg-muted">
        {(["signed", "submitted", "draft"] as const).map((s) => (
          <span key={s} className="inline-flex items-center gap-1">
            <span aria-hidden className="inline-block size-3 rounded-sm border border-line" style={{ background: fill({ status: s } as Report) }} />
            {t(`rstatus_${s}`)}
          </span>
        ))}
        <span className="inline-flex items-center gap-1">
          <span aria-hidden className="inline-block size-3 rounded-sm border border-line" />
          {t("noReport")}
        </span>
      </p>
    </div>
  );
}

function NewReportDialog({ volcano, tz, start, carry, onClose }: { volcano: string; tz: string; start: ReportStart; carry: string | null; onClose: () => void }) {
  const t = useOT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const create = useCreateReport();
  const now = Date.now();
  const [kind, setKind] = useState<ReportKind>(start.kind ?? "daily");
  const [date, setDate] = useState(start.date ?? zonedDate(now, tz));
  const [slot, setSlot] = useState(start.slot ?? Math.min(3, Math.floor(Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: tz }).format(now)) / 6)));
  const [existing, setExisting] = useState<string | null>(null);

  const findExisting = async () => {
    const at = zonedMidnight(date, tz) + (kind === "six_hourly" ? slot * 6 * 3_600_000 : 0);
    const list = await qc.fetchQuery({
      queryKey: ["obslog", "reports", "lookup", volcano, kind],
      queryFn: () => apiFetch(`${BASE}/reports${qs({ volcano, kind, limit: 200 })}`, z.object({ reports: z.array(reportSchema) })),
    });
    return list.reports.find((r) => !r.corrects && Date.parse(r.period_start) <= at && at < Date.parse(r.period_end))?.id ?? null;
  };

  const submit = () =>
    create.mutate(
      { volcano, kind, period_start: date, ...(kind === "six_hourly" ? { slot } : {}) },
      {
        onSuccess: (r) => navigate(withAssistantDraft(op(`reports/${encodeURIComponent(r.id)}`), carry)),
        onError: async (e) => {
          if (e instanceof ApiError && e.status === 409) setExisting(await findExisting().catch(() => null));
        },
      },
    );

  return (
    <Dialog
      open
      title={t("newReportTitle")}
      description={t("newReportBody")}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button variant="primary" loading={create.isPending} onClick={submit} disabled={!date}>
            {t("draftReport")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <FormField label={t("fReportKind")}>
          <Select value={kind} onChange={(e) => (setKind(e.target.value as ReportKind), setExisting(null))} options={REPORT_KINDS.map((k) => ({ value: k, label: t(`rkind_${k}`) }))} />
        </FormField>
        <FormField label={t(kind === "monthly" ? "fMonthOf" : kind === "weekly" ? "fWeekFrom" : "fDate")} description={t("dateZone", { tz })}>
          <Input type="date" value={date} max={zonedDate(now, tz)} onChange={(e) => (setDate(e.target.value), setExisting(null))} />
        </FormField>
        {kind === "six_hourly" && (
          <FormField label={t("fSlot")}>
            <Select value={String(slot)} onChange={(e) => (setSlot(Number(e.target.value)), setExisting(null))} options={[0, 1, 2, 3].map((s) => ({ value: String(s), label: `${String(s * 6).padStart(2, "0")}:00–${String(s * 6 + 6).padStart(2, "0")}:00` }))} />
          </FormField>
        )}
        <p className="text-xs text-fg-muted">{t("draftHint")}</p>
        {create.isError &&
          (existing ? (
            <p className="text-sm text-fg">
              {t("reportExists")}{" "}
              <Link to={withAssistantDraft(op(`reports/${encodeURIComponent(existing)}`), carry)} className="font-medium text-link hover:underline">
                {t("openExisting")}
              </Link>
            </p>
          ) : (
            <ErrorState error={create.error} />
          ))}
      </div>
    </Dialog>
  );
}

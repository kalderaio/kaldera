import { useState } from "react";
import { useT } from "@kalderaio/app-sdk";
import { useAuditPage } from "@kalderaio/sdk";
import { Container, EmptyState, ErrorState, inputClass, Loading, PageHeader, Pager } from "@kalderaio/ui";
import { accessMessages } from "./messages";
import { AuditTable } from "./AuditTable";
import { Requires } from "./shared";

const WHEN = [
  { key: "when1h", hours: 1 },
  { key: "when24h", hours: 24 },
  { key: "when7d", hours: 168 },
  { key: "whenAll", hours: null },
] as const;

export function AuditLogPage() {
  const t = useT(accessMessages);
  return (
    <>
      <PageHeader title={t("auditLog")} description={t("auditDescription")} />
      <Requires permission="iam.audit.read">
        <AuditLog />
      </Requires>
    </>
  );
}

/** The start of a "within the last N hours" window, rounded to the minute so the query stays the same between renders. */
function sinceHours(hours: number | null): string | undefined {
  if (hours === null) return undefined;
  return new Date(Math.floor(Date.now() / 60_000) * 60_000 - hours * 3_600_000).toISOString();
}

/** The audit log a page at a time; filters are applied by IAM, so every page and the total match them. */
function AuditLog() {
  const t = useT(accessMessages);
  const [actor, setActor] = useState("");
  const [action, setAction] = useState("");
  const [when, setWhen] = useState<number | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const audit = useAuditPage({ limit: pageSize, offset: (page - 1) * pageSize, actor, action, since: sinceHours(when) });
  const filter = (set: () => void) => {
    set();
    setPage(1);
  };
  if (audit.isPending) return <Loading label={t("loadingAuditLog")} />;
  if (audit.isError) return <ErrorState error={audit.error} onRetry={() => audit.refetch()} />;
  const { events, total, actors, actions } = audit.data;
  return (
    <Container flush>
      <div className="flex flex-wrap items-end gap-4 border-b border-line p-4">
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="font-medium text-fg">{t("filterActor")}</span>
          <select className={inputClass} value={actor} onChange={(e) => filter(() => setActor(e.target.value))}>
            <option value="">{t("anyActor")}</option>
            {actors.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="font-medium text-fg">{t("filterAction")}</span>
          <select className={inputClass} value={action} onChange={(e) => filter(() => setAction(e.target.value))}>
            <option value="">{t("anyAction")}</option>
            {actions.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="font-medium text-fg">{t("filterWhen")}</span>
          <select className={inputClass} value={when === null ? "" : String(when)} onChange={(e) => filter(() => setWhen(e.target.value === "" ? null : Number(e.target.value)))}>
            {WHEN.map((w) => (
              <option key={w.key} value={w.hours === null ? "" : String(w.hours)}>
                {t(w.key)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {total === 0 ? (
        <EmptyState headingLevel={2} title={t("noEventsMatch")} description={t("noEventsMatchBody")} />
      ) : (
        <>
          <AuditTable events={events} />
          <Pager page={page} pageSize={pageSize} total={total} noun={t("eventsNoun")} onPage={setPage} onPageSize={(n) => filter(() => setPageSize(n))} />
        </>
      )}
    </Container>
  );
}

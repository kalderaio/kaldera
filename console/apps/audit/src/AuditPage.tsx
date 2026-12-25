import { useEffect, useMemo, useState } from "react";
import { useT } from "@openkaldera/app-sdk";
import { auditMessages } from "./messages";
import { ShieldCheck, ShieldAlert } from "lucide-react";
import { useAuditPage, useDebounced, usePlatformPermissions } from "@openkaldera/sdk";
import { Badge, BarList, Container, DailyBars, dailyCounts, EmptyState, ErrorState, FilterBar, Loading, PageHeader, Pager, Status, Table, Tabs, tabId, tally, Td, Th, When } from "@openkaldera/ui";
import { useNetwork } from "@openkaldera/registry";
import { siteLabel, useChangesPage, verifyChain } from "@openkaldera/registry";
import { useQuery } from "@tanstack/react-query";

type Tab = "changes" | "access";

export function AuditPage() {
  const t = useT(auditMessages);
  const perms = usePlatformPermissions(["registry.changes.verify", "iam.audit.read"]);
  const [tab, setTab] = useState<Tab>("changes");
  const canReadAccess = perms.can("iam.audit.read");
  return (
    <>
      <PageHeader
        title={t("audit")}
        description={t("whoChangedWhatAnd")}
      />
      <Tabs
        label={t("auditSections")}
        value={tab}
        onChange={setTab}
        panelId="audit-panel"
        tabs={[
          { id: "changes", label: t("changeLog") },
          ...(canReadAccess ? [{ id: "access" as const, label: t("signInsAndAdministration") }] : []),
        ]}
      />
      <div className="mt-[var(--d-gap-l)]" role="tabpanel" id="audit-panel" aria-labelledby={tabId("audit-panel", tab)}>
        {tab === "access" && canReadAccess ? <AccessLog /> : <ChangeLog canVerify={perms.can("registry.changes.verify")} />}
      </div>
    </>
  );
}

function ChangeLog({ canVerify }: { canVerify: boolean }) {
  const t = useT(auditMessages);
  const net = useNetwork();
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const q = useDebounced(query.trim(), 300);
  const changes = useChangesPage({ limit: pageSize, offset: (page - 1) * pageSize, q });
  // The activity summary covers the last two weeks, whatever page is shown (at most 500 entries).
  const recent = useChangesPage({ limit: 500, offset: 0, since: windowStart() });
  useEffect(() => setPage(1), [q, pageSize]);
  const verify = useQuery({ queryKey: ["changes", "verify"], queryFn: verifyChain, enabled: canVerify, staleTime: 30_000 });
  const label = useMemo(() => {
    const names = new Map<string, string>();
    if (net.data) {
      for (const s of net.data.sites) names.set(s.id, siteLabel(s));
      for (const u of net.data.units) names.set(u.id, u.display_name);
      for (const a of net.data.assets) names.set(a.id, a.asset_tag);
    }
    return (id: string) => names.get(id) ?? id;
  }, [net.data]);

  if (changes.isPending) return <Loading label={t("loadingChangeLog")} />;
  if (changes.isError) return <ErrorState error={changes.error} onRetry={() => changes.refetch()} />;
  const rows = changes.data.events;
  const recentEvents = recent.data?.events ?? [];

  return (
    <>
    <Activity
      title={t("changeActivity")}
      times={recentEvents.map((e) => e.at)}
      lists={[
        { label: t("byKind"), items: tally(recentEvents, (e) => e.kind) },
        { label: t("byPerson"), items: tally(recentEvents, (e) => e.actor) },
      ]}
    />
    <Container
      title={t("changeLog")}
      description={t("everyCreateUpdateTransition")}
      actions={
        canVerify ? (
          verify.isPending ? <Badge>{t("checkingIntegrity")}</Badge> : verify.data?.intact ? (
            <Status tone="ok"><ShieldCheck aria-hidden className="size-4" />{t("chainIntact")}</Status>
          ) : (
            <Status tone="bad"><ShieldAlert aria-hidden className="size-4" />{t("chainBrokenAtEntry", { index: verify.data?.first_broken_index ?? "?" })}</Status>
          )
        ) : undefined
      }
      flush
    >
      <FilterBar label={t("searchTheChangeLog")} value={query} onChange={setQuery} placeholder={t("searchBySummaryPerson")} count={changes.data.total} />
      {rows.length === 0 ? (
        <EmptyState title={t("noChangesMatch")} description={t("changesAppearHereAs")} />
      ) : (
        <>
          <Table label={t("changeLog")}>
            <thead>
              <tr>
                <Th>{t("when")}</Th>
                <Th>{t("who")}</Th>
                <Th>{t("object")}</Th>
                <Th>{t("change")}</Th>
                <Th>{t("entry")}</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e.id} className="hover:bg-surface-2/60">
                  <Td><When at={e.at} /></Td>
                  <Td>{e.actor}</Td>
                  <Td><span className="type-caption me-1 uppercase">{e.object_type}</span>{label(e.object_id)}</Td>
                  <Td>
                    <Badge tone={e.kind === "maintenance" ? "warn" : "neutral"}>{e.kind}</Badge>
                    <span className="ms-2">{e.summary}</span>
                  </Td>
                  <Td mono className="text-fg-muted">{e.hash.slice(0, 10)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
          <Pager page={page} pageSize={pageSize} total={changes.data.total} noun={t("entries")} onPage={setPage} onPageSize={setPageSize} />
        </>
      )}
    </Container>
    </>
  );
}

const WINDOW_DAYS = 14;

/** The start of the activity window, rounded to the hour so the query stays the same between renders. */
const windowStart = () => new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000 - WINDOW_DAYS * 86_400_000).toISOString();

/** Activity over the last two weeks, with what kinds and who: a summary above each log. */
function Activity({ title, times, lists }: { title: string; times: string[]; lists: { label: string; items: { key: string; count: number }[] }[] }) {
  const t = useT(auditMessages);
  const days = dailyCounts(times, WINDOW_DAYS, Date.now());
  return (
    <div className="mb-[var(--d-gap-l)] grid gap-[var(--d-gap-l)] lg:grid-cols-[3fr_2fr]">
      <Container title={title} description={t("activityHint", { days: WINDOW_DAYS })}>
        <DailyBars label={title} days={days} />
      </Container>
      <Container title={t("whatAndWho")}>
        {times.length === 0 ? (
          <p className="text-sm text-fg-muted">{t("activityNone")}</p>
        ) : (
          <div className="grid gap-[var(--d-gap)] sm:grid-cols-2 lg:grid-cols-1">
            {lists.map((l) => (
              <section key={l.label} aria-label={l.label}>
                <h3 className="mb-2 text-xs font-semibold text-fg-muted">{l.label}</h3>
                <BarList label={l.label} items={l.items.map((x) => ({ ...x, label: x.key }))} max={5} />
              </section>
            ))}
          </div>
        )}
      </Container>
    </div>
  );
}

function AccessLog() {
  const t = useT(auditMessages);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const audit = useAuditPage({ limit: pageSize, offset: (page - 1) * pageSize });
  const recent = useAuditPage({ limit: 500, offset: 0, since: windowStart() });
  if (audit.isPending) return <Loading label={t("loadingSignInsAnd")} />;
  if (audit.isError) return <ErrorState error={audit.error} onRetry={() => audit.refetch()} />;
  if (audit.data.total === 0) return <EmptyState title={t("noAdministrativeActionsYet")} description={t("userAndTokenChanges")} />;
  const recentEvents = recent.data?.events ?? [];
  return (
    <>
    <Activity
      title={t("accessActivity")}
      times={recentEvents.map((e) => e.at)}
      lists={[
        { label: t("byAction"), items: tally(recentEvents, (e) => e.action) },
        { label: t("byPerson"), items: tally(recentEvents, (e) => e.actor) },
      ]}
    />
    <Container title={t("administration")} description={t("userRoleAndToken")} flush>
      <Table label={t("administrationAudit")}>
        <thead>
          <tr>
            <Th>{t("when")}</Th>
            <Th>{t("actor")}</Th>
            <Th>{t("action")}</Th>
            <Th>{t("target")}</Th>
            <Th>{t("detail")}</Th>
          </tr>
        </thead>
        <tbody>
          {audit.data.events.map((e, i) => (
            <tr key={`${e.at}-${i}`}>
              <Td><When at={e.at} /></Td>
              <Td>
                {e.actor}
                {e.via && <span className="type-caption block">{t("viaService", { service: e.via })}</span>}
              </Td>
              <Td><Badge tone={e.action.startsWith("token") ? "warn" : "info"}>{e.action}</Badge></Td>
              <Td mono>{e.target}</Td>
              <Td mono className="text-fg-muted">{e.detail || "—"}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
      <Pager page={page} pageSize={pageSize} total={audit.data.total} noun={t("entries")} onPage={setPage} onPageSize={(n) => { setPageSize(n); setPage(1); }} />
    </Container>
    </>
  );
}

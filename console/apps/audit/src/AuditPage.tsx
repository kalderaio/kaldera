import { useEffect, useMemo, useState } from "react";
import { formatRelative, useT } from "@openkaldera/app-sdk";
import { auditMessages } from "./messages";
import { ShieldCheck, ShieldAlert } from "lucide-react";
import { AuditAction, auditActionOptions, auditName, useAuditIntegrity, useAuditPage, useCheckAudit, useDebounced, usePlatformPermissions, type AuditIntegrity } from "@openkaldera/sdk";
import { Alert, Badge, BarList, Button, Container, DailyBars, dailyCounts, EmptyState, ErrorState, FilterBar, formatDateTime, FormField, Loading, PageHeader, Pager, Select, Status, Table, Tabs, tabId, tally, Td, Th, When } from "@openkaldera/ui";
import { useNetwork } from "@openkaldera/registry";
import { siteLabel, useChangesPage, verifyChain } from "@openkaldera/registry";
import { useQuery } from "@tanstack/react-query";

type Tab = "activity" | "changes";

export function AuditPage() {
  const t = useT(auditMessages);
  const perms = usePlatformPermissions(["registry.changes.verify", "iam.audit.read", "iam.audit.verify"]);
  const [chosen, setTab] = useState<Tab | null>(null);
  const canReadAll = perms.can("iam.audit.read");
  const tab = canReadAll ? (chosen ?? "activity") : "changes";
  if (perms.pending) return <Loading label={t("loadingActivity")} />;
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
          ...(canReadAll ? [{ id: "activity" as const, label: t("allActivity") }] : []),
          { id: "changes", label: t("changeLog") },
        ]}
      />
      <div className="mt-[var(--d-gap-l)]" role="tabpanel" id="audit-panel" aria-labelledby={tabId("audit-panel", tab)}>
        {tab === "activity" ? <ActivityLog canVerify={perms.can("iam.audit.verify")} /> : <ChangeLog canVerify={perms.can("registry.changes.verify")} />}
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
function Activity({ title, times, lists, capped = false }: { title: string; times: string[]; capped?: boolean; lists: { label: string; items: { key: string; count: number }[] }[] }) {
  const t = useT(auditMessages);
  const days = dailyCounts(times, WINDOW_DAYS, Date.now());
  return (
    <div className="mb-[var(--d-gap-l)] grid gap-[var(--d-gap-l)] lg:grid-cols-[3fr_2fr]">
      <Container title={title} description={t(capped ? "activityCapped" : "activityHint", { days: WINDOW_DAYS })}>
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

const PROBLEM = { changed: "problemChanged", removed: "problemRemoved", added: "problemAdded", end: "problemEnd" } as const;

function Integrity({ check }: { check: AuditIntegrity | undefined }) {
  const t = useT(auditMessages);
  const again = useCheckAudit();
  if (!check) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {check.status === "pending" && <Badge>{t("checkingIntegrity")}</Badge>}
      {check.status === "intact" && (
        <Status tone="ok">
          <ShieldCheck aria-hidden className="size-4" />
          {t("logIntact")}
          {check.checked_at && <span className="font-normal text-fg-muted">· {formatRelative(check.checked_at)}</span>}
        </Status>
      )}
      {check.status === "broken" && (
        <Status tone="bad">
          <ShieldAlert aria-hidden className="size-4" />
          {t("logChanged")}
        </Status>
      )}
      <Button size="sm" loading={again.isPending} onClick={() => again.mutate()}>{t("checkNow")}</Button>
      {again.isError && <span role="alert" className="text-xs font-medium text-bad">{t("checkFailed")}</span>}
    </div>
  );
}

function IntegrityProblems({ check }: { check: AuditIntegrity }) {
  const t = useT(auditMessages);
  return (
    <div className="mb-[var(--d-gap-l)]">
      <Alert type="error" header={t("logChangedTitle", { count: check.found })}>
        <p>{t("logChangedBody")}</p>
        <ul className="mt-2 list-disc ps-5 text-fg">
          {check.problems.map((p, i) => (
            <li key={i}>
              {p.kind in PROBLEM ? t(PROBLEM[p.kind as keyof typeof PROBLEM], { seq: p.seq ?? 0 }) : p.kind}
              {p.at && <span className="text-fg-muted"> · {formatDateTime(p.at)}</span>}
            </li>
          ))}
        </ul>
        {check.found > check.problems.length && <p className="mt-1">{t("andMore", { count: check.found - check.problems.length })}</p>}
      </Alert>
    </div>
  );
}

function ActivityLog({ canVerify }: { canVerify: boolean }) {
  const t = useT(auditMessages);
  const integrity = useAuditIntegrity(canVerify);
  const [service, setService] = useState("");
  const [actor, setActor] = useState("");
  const [action, setAction] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const audit = useAuditPage({ limit: pageSize, offset: (page - 1) * pageSize, service, actor, action });
  const recent = useAuditPage({ limit: 500, offset: 0, service, actor, action, since: windowStart() });
  const name = (s: string) => (`svc_${s}` in auditMessages.en ? t(`svc_${s}` as "svc_iam") : s);
  const filter = (set: () => void) => {
    set();
    setPage(1);
  };
  if (audit.isPending) return <Loading label={t("loadingActivity")} />;
  if (audit.isError) return <ErrorState error={audit.error} onRetry={() => audit.refetch()} />;
  const { events, total, services, actors, actions } = audit.data;
  const recentEvents = recent.data?.events ?? [];
  const options = (any: string, values: string[], label = (v: string) => v) => [{ value: "", label: any }, ...values.map((v) => ({ value: v, label: label(v) }))];
  return (
    <>
      {integrity.data?.status === "broken" && <IntegrityProblems check={integrity.data} />}
      <Activity
        title={t("changeActivity")}
        capped={(recent.data?.total ?? 0) > recentEvents.length}
        times={recentEvents.map((e) => e.at)}
        lists={[
          service ? { label: t("byAction"), items: tally(recentEvents, (e) => e.action) } : { label: t("byService"), items: tally(recentEvents, (e) => name(e.service)) },
          { label: t("byPerson"), items: tally(recentEvents, (e) => auditName(e.actor)) },
        ]}
      />
      <Container title={t("allActivityTitle")} description={t("allActivityHint")} actions={<Integrity check={integrity.data} />} flush>
        <div className="flex flex-wrap items-end gap-[var(--d-gap)] border-b border-line px-[var(--d-pad)] py-[min(0.75rem,var(--d-pad))]">
          <FormField label={t("service")}>
            <Select value={service} onChange={(e) => filter(() => { setService(e.target.value); setActor(""); setAction(""); })} options={options(t("anyService"), services, name)} />
          </FormField>
          <FormField label={t("who")}>
            <Select value={actor} onChange={(e) => filter(() => setActor(e.target.value))} options={options(t("anyActor"), actors, auditName)} />
          </FormField>
          <FormField label={t("action")}>
            <Select value={action} onChange={(e) => filter(() => setAction(e.target.value))} options={auditActionOptions(actions, t("anyAction"))} />
          </FormField>
        </div>
        {total === 0 ? (
          <EmptyState title={t("noActivityMatch")} description={t("activityAppears")} />
        ) : (
          <>
            <Table label={t("allActivityTitle")}>
              <thead>
                <tr>
                  <Th>{t("when")}</Th>
                  <Th>{t("who")}</Th>
                  <Th>{t("service")}</Th>
                  <Th>{t("action")}</Th>
                  <Th>{t("target")}</Th>
                  <Th>{t("detail")}</Th>
                </tr>
              </thead>
              <tbody>
                {events.map((e, i) => (
                  <tr key={`${e.at}-${i}`}>
                    <Td><When at={e.at} /></Td>
                    <Td>
                      <span title={e.actor}>{auditName(e.actor)}</span>
                      {e.via && <span className="type-caption block">{t("viaService", { service: auditName(e.via) })}</span>}
                    </Td>
                    <Td>{name(e.service)}</Td>
                    <Td><AuditAction action={e.action} /></Td>
                    <Td mono><span title={e.target}>{auditName(e.target)}</span></Td>
                    <Td mono className="text-fg-muted">{e.detail || "—"}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <Pager page={page} pageSize={pageSize} total={total} noun={t("entries")} onPage={setPage} onPageSize={(n) => filter(() => setPageSize(n))} />
          </>
        )}
      </Container>
    </>
  );
}

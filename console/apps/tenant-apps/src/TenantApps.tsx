import { AppWindow, ArrowRight, RefreshCw } from "lucide-react";
import { useRich, useT } from "@openkaldera/app-sdk";
import { tenantAppsMessages } from "./messages";
import { specText } from "./ports";
import { useCatalog } from "@openkaldera/sdk";
import { Badge, Button, Card, EmptyState, ErrorState, Loading, PageHeader } from "@openkaldera/ui";
import type { TenantApp } from "@openkaldera/sdk";

export function Apps() {
  const t = useT(tenantAppsMessages);
  const rich = useRich(tenantAppsMessages);
  const catalog = useCatalog();
  return (
    <>
      <PageHeader
        title={t("apps")}
        description={t("tenantAndResearchApps")}
        actions={
          <Button onClick={() => catalog.refetch()} disabled={catalog.isFetching}>
            <RefreshCw aria-hidden className={`size-4 ${catalog.isFetching ? "animate-spin" : ""}`} />
            {t("refresh")}
          </Button>
        }
      />

      {catalog.isPending && <Loading label={t("loadingApps")} />}
      {catalog.isError && <ErrorState error={catalog.error} onRetry={() => catalog.refetch()} />}
      {catalog.data && catalog.data.length === 0 && (
        <EmptyState
          title={t("noAppsRegistered")}
          description={t("addAFolderWith")}
        />
      )}

      {catalog.data && catalog.data.length > 0 && (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {catalog.data.map((app) => (
            <AppCard key={app.name} app={app} />
          ))}
        </div>
      )}

      <Card className="mt-8 border-dashed p-5">
        <div className="flex items-start gap-4">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-surface-2 text-fg-muted">
            <AppWindow aria-hidden className="size-4" />
          </span>
          <div className="text-sm">
            <h2 className="font-semibold text-fg">{t("buildAnAppOn")}</h2>
            <p className="mt-1 text-fg-muted">
              {rich("buildHowTo", { code: (c) => <code className="font-mono text-xs">{c}</code> })}
            </p>
          </div>
        </div>
      </Card>
    </>
  );
}

function AppCard({ app }: { app: TenantApp }) {
  const t = useT(tenantAppsMessages);
  return (
    <Card className="flex flex-col p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold text-fg">{app.name}</h2>
          <p className="mt-0.5 text-xs text-fg-muted">{app.owner ? t("owner", { owner: app.owner }) : t("unassigned")}</p>
        </div>
        <div className="flex shrink-0 gap-1.5">
          {app.language && <Badge tone="neutral">{app.language}</Badge>}
          <Badge tone="info">{app.layer || t("tenantApp")}</Badge>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-[1fr_auto_1fr] items-center gap-2" aria-label={t("dataFlow", { name: app.name })} role="group">
        <PortList title={t("inputs")} ports={app.inputs} />
        <ArrowRight aria-hidden className="size-4 text-fg-subtle" />
        <PortList title={t("outputs")} ports={app.outputs} />
      </div>

      <dl className="mt-4 flex flex-col gap-3 text-sm">
        {app.freshness && (
          <div className="flex items-center gap-2">
            <dt className="text-xs font-medium uppercase tracking-wide text-fg-muted">{t("freshness")}</dt>
            <dd className="text-xs text-fg">{t("freshWithin", { freshness: app.freshness })}</dd>
          </div>
        )}
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-fg-muted">{t("permissions", { count: app.permissions.length })}</dt>
          <dd className="mt-1 flex flex-wrap gap-1.5">
            {app.permissions.length === 0 ? (
              <span className="text-fg-subtle">{t("nothing")}</span>
            ) : (
              app.permissions.map((p) => <Chip key={p} value={p} />)
            )}
          </dd>
        </div>
      </dl>

      <div className="mt-auto truncate pt-4 font-mono text-xs text-fg-subtle" title={app.source}>
        {app.source}
      </div>
    </Card>
  );
}

function PortList({ title, ports }: { title: string; ports: TenantApp["inputs"] }) {
  const t = useT(tenantAppsMessages);
  const kinds = Object.entries(ports);
  return (
    <div className="min-w-0 rounded-md border border-line bg-surface-2 p-2">
      <h3 className="text-xs font-medium uppercase tracking-wide text-fg-muted">{title}</h3>
      {kinds.length === 0 ? (
        <p className="mt-1 text-xs text-fg-subtle">{t("nothing")}</p>
      ) : (
        <ul className="mt-1 flex flex-col gap-1">
          {kinds.map(([kind, specs]) => (
            <li key={kind} className="min-w-0 text-xs">
              <span className="font-medium text-fg">{kind}</span>
              {specs.map((spec, i) => {
                const text = specText(spec);
                return text ? (
                  <span key={i} className="block truncate font-mono text-fg-muted" title={text}>
                    {text}
                  </span>
                ) : null;
              })}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Chip({ value }: { value: string }) {
  return <span className="rounded border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-xs text-fg">{value}</span>;
}

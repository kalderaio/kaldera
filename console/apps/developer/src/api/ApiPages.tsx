import { useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { clsx } from "clsx";
import { AlertTriangle, Boxes, ChevronDown, FileCode2, KeyRound, Route, Search, Waypoints } from "lucide-react";
import { formatNumber, useT } from "@openkaldera/app-sdk";
import { Badge, Card, EmptyState, FilterBar, PageHeader, StatTile, inputClass } from "@openkaldera/ui";
import { useBase, type Developer } from "../content/useContent";
import { Markdown } from "../markdown/Markdown";
import { parseMarkdown, summarise } from "../markdown/parse";
import { messages } from "../messages";
import { search } from "../search/search";
import { BackLink, Fact, METHOD_FILL, MethodBadge, NotFound, WithContent } from "../shared/parts";
import { METHODS, shortTitle, type Service } from "./openapi";
import { OperationRow } from "./Operation";

function MethodMix({ s }: { s: Service }) {
  const t = useT(messages);
  const counts = METHODS.map((m) => ({ m: m.toUpperCase(), n: s.operations.filter((o) => o.method === m).length })).filter((x) => x.n);
  const total = s.operations.length || 1;
  const label = t("methodMix", { parts: counts.map((c) => `${c.m} ${c.n}`).join(", ") });
  return (
    <div>
      <div role="img" aria-label={label} className="flex h-2 gap-px overflow-hidden rounded-full bg-surface-2">
        {counts.map((c) => (
          <span key={c.m} className={METHOD_FILL[c.m]} style={{ width: `${(100 * c.n) / total}%` }} />
        ))}
      </div>
      <div aria-hidden className="mt-1.5 flex flex-wrap gap-x-3 font-mono text-xs text-fg-subtle">
        {counts.map((c) => (
          <span key={c.m} className="inline-flex items-center gap-1">
            <span className={clsx("inline-block size-2 rounded-full", METHOD_FILL[c.m])} />
            {c.m} {c.n}
          </span>
        ))}
      </div>
    </div>
  );
}

function ServiceCard({ s }: { s: Service }) {
  const t = useT(messages);
  const { summary } = summarise(s.description);
  return (
    <Link to={s.id} className="group flex min-w-0 flex-col gap-3 rounded-xl border border-line bg-surface p-5 shadow-card transition-colors hover:border-accent/60">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="type-subheading text-fg group-hover:text-accent">{shortTitle(s.title, false)}</h2>
          <code className="font-mono text-xs text-fg-subtle">{s.api.base ?? (s.api.routes.length ? t("severalServices") : t("notInConsole"))}</code>
        </div>
        {s.version && <Badge>{`v${s.version}`}</Badge>}
      </div>
      {s.error ? (
        <p className="flex items-start gap-2 text-sm text-bad">
          <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
          {t("specFailed")}
        </p>
      ) : (
        <p className="line-clamp-3 flex-1 text-sm text-fg-muted">{summary}</p>
      )}
      <div className="flex items-center justify-between gap-3 text-xs text-fg-muted">
        <span className="tabular-nums">{t("endpointCount", { count: s.operations.length })}</span>
      </div>
      {s.operations.length > 0 && <MethodMix s={s} />}
    </Link>
  );
}

function EndpointResults({ dev, q }: { dev: Developer; q: string }) {
  const t = useT(messages);
  const base = useBase();
  const hits = search(dev.index.filter((e) => e.kind === "endpoint"), q, 80);
  if (!hits.length) return <EmptyState title={t("noEndpoints")} description={t("noEndpointsBody", { query: q })} icon={Search} />;
  return (
    <ul className="divide-y divide-line">
      {hits.map((h) => (
        <li key={h.to}>
          <Link to={`${base}/${h.to}`} className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-0.5 px-5 py-2.5 hover:bg-surface-2 md:grid-cols-[auto_minmax(0,22rem)_minmax(0,1fr)_10rem]">
            <MethodBadge method={h.method ?? ""} />
            <code translate="no" className="min-w-0 break-all font-mono text-[0.8125rem] text-fg">{h.title}</code>
            <span className="col-span-2 min-w-0 truncate text-sm text-fg-muted md:col-span-1">{h.summary}</span>
            <span className="hidden truncate text-end text-xs text-fg-subtle md:block">{h.context}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function ApiPage() {
  const t = useT(messages);
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  return (
    <WithContent>
      {(dev) => {
        const ops = dev.services.flatMap((s) => s.operations);
        const reads = ops.filter((o) => o.method === "get").length;
        const guarded = ops.filter((o) => o.permission).length;
        return (
          <>
            <PageHeader title={t("apiTitle")} description={t("apiDescription")} />
            <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
              <StatTile label={t("statServices")} value={formatNumber(dev.services.length)} icon={Boxes} />
              <StatTile label={t("statEndpoints")} value={formatNumber(ops.length)} icon={Route} />
              <StatTile label={t("statReads")} value={formatNumber(reads)} hint={t("statReadsHint")} icon={Waypoints} />
              <StatTile label={t("statGuarded")} value={formatNumber(guarded)} hint={t("statGuardedHint")} icon={KeyRound} />
            </div>
            <Card className="mb-6">
              <FilterBar
                value={q}
                onChange={(v) => setParams((p) => (v ? (p.set("q", v), p) : (p.delete("q"), p)), { replace: true })}
                placeholder={t("endpointSearch")}
                label={t("endpointSearch")}
                count={q ? search(dev.index.filter((e) => e.kind === "endpoint"), q, 80).length : ops.length}
              />
              {q.trim() && <EndpointResults dev={dev} q={q} />}
            </Card>
            {!q.trim() && (
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                {dev.services.map((s) => (
                  <ServiceCard key={s.id} s={s} />
                ))}
              </div>
            )}
          </>
        );
      }}
    </WithContent>
  );
}

export function ServicePage() {
  const t = useT(messages);
  const base = useBase();
  const { service = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const op = params.get("op");
  const [open, setOpen] = useState<Set<string>>(() => new Set(op ? [op] : []));
  const [filter, setFilter] = useState("");
  useEffect(() => {
    if (!op) return;
    setOpen((s) => (s.has(op) ? s : new Set([...s, op])));
    const id = setTimeout(() => document.getElementById(`sec-${op}`)?.scrollIntoView?.({ block: "start" }), 50);
    return () => clearTimeout(id);
  }, [op]);
  const toggle = (key: string) => {
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });
    if (!open.has(key))
      setParams(
        (p) => {
          p.set("op", key);
          return p;
        },
        { replace: true },
      );
  };
  return (
    <WithContent>
      {(dev) => {
        const s = dev.services.find((x) => x.id === service);
        if (!s) return <NotFound what={service} back={`${base}/api`} backLabel={t("apiTitle")} />;
        const f = filter.trim().toLowerCase();
        const groups = s.groups
          .map((g) => ({ ...g, operations: g.operations.filter((o) => !f || `${o.method} ${o.path} ${o.summary} ${o.operationId ?? ""} ${o.permission ?? ""}`.toLowerCase().includes(f)) }))
          .filter((g) => g.operations.length);
        const blocks = parseMarkdown(s.description);
        const { summary } = summarise(blocks);
        return (
          <>
            <BackLink to={`${base}/api`} label={t("apiTitle")} />
            <PageHeader title={shortTitle(s.title, false)} description={summary} />
            <Card className="-mt-2 mb-6 p-4">
              <div className="flex flex-wrap gap-x-8 gap-y-3">
                {s.version && <Fact label={t("factVersion")}>{s.version}</Fact>}
                <Fact label={t("factEndpoints")}>{formatNumber(s.operations.length)}</Fact>
                <Fact label={t("factBase")}>
                  {s.api.base || s.api.routes.length ? (
                    <span className="flex flex-wrap gap-1.5">
                      {[...(s.api.base ? [s.api.base] : []), ...new Set(s.api.routes.map((r) => r.base))].map((b) => (
                        <code key={b} className="rounded bg-surface-2 px-1.5 font-mono text-xs">{b}</code>
                      ))}
                    </span>
                  ) : (
                    <span className="text-fg-muted">{t("notInConsole")}</span>
                  )}
                </Fact>
                <Fact label={t("factSpec")}>
                  <span className="inline-flex items-center gap-1.5 font-mono text-xs">
                    <FileCode2 aria-hidden className="size-3.5 text-fg-subtle" />
                    {s.id}
                  </span>
                </Fact>
              </div>
              {blocks.length > 1 && (
                <details className="group mt-4 border-t border-line pt-3">
                  <summary className="inline-flex cursor-pointer items-center gap-1.5 text-sm font-medium text-fg">
                    {t("aboutApi")}
                    <ChevronDown aria-hidden className="size-4 text-fg-subtle transition-transform group-open:rotate-180" />
                  </summary>
                  <div className="mt-3 max-w-[46rem]">
                    <Markdown blocks={blocks.slice(1)} base={base} top={3} />
                  </div>
                </details>
              )}
            </Card>
            {s.error && (
              <div role="alert" className="mb-6 flex items-start gap-2 rounded-lg border border-bad/40 bg-bad-soft p-4 text-sm text-bad">
                <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
                {t("specFailedDetail", { error: s.error })}
              </div>
            )}
            <div className="grid gap-6 xl:grid-cols-[13rem_minmax(0,1fr)]">
              <nav aria-label={t("endpointGroups")} className="hidden xl:block">
                <div className="sticky top-4 space-y-0.5">
                  <h2 className="type-eyebrow mb-2">{t("endpointGroups")}</h2>
                  {groups.map((g) => (
                    <a key={g.name} href={`#grp-${g.name}`} className="flex items-center justify-between rounded-md px-2 py-1 text-sm text-fg-muted hover:bg-surface-2 hover:text-fg">
                      <span className="truncate font-mono text-[0.8125rem]">{g.name}</span>
                      <span className="text-xs tabular-nums text-fg-subtle">{g.operations.length}</span>
                    </a>
                  ))}
                </div>
              </nav>
              <div className="min-w-0 space-y-5">
                <div className="relative max-w-md">
                  <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" />
                  <input type="search" aria-label={t("filterEndpoints")} placeholder={t("filterEndpoints")} value={filter} onChange={(e) => setFilter(e.target.value)} className={clsx(inputClass, "ps-9")} />
                </div>
                {groups.length === 0 && <EmptyState title={t("noEndpoints")} description={t("noEndpointsBody", { query: filter })} icon={Search} />}
                {groups.map((g) => (
                  <Card key={g.name} className="overflow-hidden">
                    <h2 id={`grp-${g.name}`} className="flex scroll-mt-24 items-center justify-between gap-3 border-b border-line px-5 py-3">
                      <span className="type-heading font-mono text-fg">{g.name}</span>
                      <span className="text-xs font-normal text-fg-muted">{t("endpointCount", { count: g.operations.length })}</span>
                    </h2>
                    <ul className="divide-y divide-line">
                      {g.operations.map((o) => (
                        <OperationRow key={o.key} service={s} op={o} open={open.has(o.key)} onToggle={() => toggle(o.key)} />
                      ))}
                    </ul>
                  </Card>
                ))}
              </div>
            </div>
          </>
        );
      }}
    </WithContent>
  );
}

import { Link, useSearchParams } from "react-router";
import { clsx } from "clsx";
import { AppWindow, ArrowRight, BookOpen, FileText, Hash, KeyRound, Rocket, Route, Search, ShieldCheck, type LucideIcon } from "lucide-react";
import { formatNumber, useT } from "@openkaldera/app-sdk";
import { BarList, Card, EmptyState, PageHeader, inputClass } from "@openkaldera/ui";
import { resolveHref } from "../content/links";
import { useBase, type Developer } from "../content/useContent";
import { shortTitle } from "../api/openapi";
import { messages, type MessageKey } from "../messages";
import { search, type Entry, type HitKind } from "../search/search";
import { MethodBadge, WithContent } from "../shared/parts";

const KIND_ICON: Record<HitKind, LucideIcon> = { guide: BookOpen, section: Hash, endpoint: Route, permission: KeyRound };

function Results({ hits }: { hits: Entry[] }) {
  const t = useT(messages);
  const base = useBase();
  const kinds = (["guide", "section", "endpoint", "permission"] as const).filter((k) => hits.some((h) => h.kind === k));
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {kinds.map((k) => {
        const Icon = KIND_ICON[k];
        const list = hits.filter((h) => h.kind === k).slice(0, 8);
        return (
          <Card key={k} className="overflow-hidden">
            <h2 className="flex items-center gap-2 border-b border-line px-4 py-2.5 text-sm font-semibold text-fg">
              <Icon aria-hidden className="size-4 text-fg-subtle" />
              {t(`kind_${k}` as MessageKey)}
              <span className="font-normal text-fg-muted">{formatNumber(hits.filter((h) => h.kind === k).length)}</span>
            </h2>
            <ul className="divide-y divide-line">
              {list.map((h) => (
                <li key={h.to}>
                  <Link to={`${base}/${h.to}`} className="flex min-w-0 items-center gap-3 px-4 py-2 hover:bg-surface-2">
                    {h.method && <MethodBadge method={h.method} />}
                    <span className="min-w-0 flex-1">
                      <span className={clsx("block truncate text-sm text-fg", (k === "endpoint" || k === "permission") && "font-mono text-[0.8125rem]")}>{h.title}</span>
                      {(h.summary || h.context) && <span className="block truncate text-xs text-fg-muted">{[h.summary, h.context].filter(Boolean).join(" · ")}</span>}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        );
      })}
    </div>
  );
}

function QuickLink({ to, icon: Icon, title, body }: { to: string; icon: LucideIcon; title: string; body: string }) {
  return (
    <Link to={to} className="group flex min-w-0 gap-4 rounded-xl border border-line bg-surface p-5 shadow-card transition-colors hover:border-accent/60">
      <span aria-hidden className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
        <Icon className="size-5" />
      </span>
      <span className="min-w-0">
        <span className="flex items-center gap-1.5 font-semibold text-fg group-hover:text-accent">
          {title}
          <ArrowRight aria-hidden className="size-4 opacity-0 transition-opacity group-hover:opacity-100" />
        </span>
        <span className="mt-1 block text-sm text-fg-muted">{body}</span>
      </span>
    </Link>
  );
}

function Overview({ dev }: { dev: Developer }) {
  const t = useT(messages);
  const base = useBase();
  const ops = dev.services.flatMap((s) => s.operations);
  const href = (k: string, fallback: string) => {
    const l = dev.links[k];
    const r = l ? resolveHref(l, base) : null;
    return r?.kind === "route" ? r.to : `${base}/${fallback}`;
  };
  return (
    <>
      <div className="mb-8 grid gap-4 md:grid-cols-2 2xl:grid-cols-4">
        <QuickLink to={href("start", "guides")} icon={Rocket} title={t("quickStart")} body={t("quickStartBody")} />
        <QuickLink to={href("app", "guides")} icon={AppWindow} title={t("quickApp")} body={t("quickAppBody")} />
        <QuickLink to={`${base}/api`} icon={Route} title={t("quickApi")} body={t("quickApiBody", { services: dev.services.length, endpoints: ops.length })} />
        <QuickLink to={`${base}/authorization`} icon={ShieldCheck} title={t("quickAuthz")} body={t("quickAuthzBody", { count: dev.permissions.length })} />
      </div>
      <h2 className="type-heading mb-3 text-fg">{t("whatsHere")}</h2>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="p-5 lg:col-span-2">
          <div className="mb-3 flex items-baseline justify-between gap-2">
            <Link to={`${base}/guides`} className="inline-flex items-center gap-2 font-semibold text-fg hover:text-accent">
              <BookOpen aria-hidden className="size-4 text-fg-subtle" />
              {t("navGuides")}
            </Link>
            <span className="type-figure text-2xl text-fg">{formatNumber(dev.guides.length)}</span>
          </div>
          <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2 xl:grid-cols-3">
            {dev.sections.map((s) => (
              <div key={s.id} className="min-w-0">
                <h3 className="type-eyebrow mb-1.5">
                  <Link to={`${base}/guides#${s.id}`} className="hover:text-accent">
                    {s.title}
                  </Link>
                </h3>
                <ul className="space-y-1">
                  {s.guides.map((g) => (
                    <li key={g.id}>
                      <Link to={`${base}/guides/${g.id}`} className="flex items-center gap-2 text-sm text-fg-muted hover:text-accent">
                        <FileText aria-hidden className="size-3.5 shrink-0 text-fg-subtle" />
                        <span lang={g.lang} className="truncate">{g.title}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </Card>
        <Card className="p-5">
          <div className="mb-3 flex items-baseline justify-between gap-2">
            <Link to={`${base}/api`} className="inline-flex items-center gap-2 font-semibold text-fg hover:text-accent">
              <Route aria-hidden className="size-4 text-fg-subtle" />
              {t("navApi")}
            </Link>
            <span className="type-figure text-2xl text-fg">{formatNumber(ops.length)}</span>
          </div>
          <BarList
            label={t("endpointsPerService")}
            max={10}
            items={[...dev.services].sort((a, b) => b.operations.length - a.operations.length).map((s) => ({ key: s.id, label: shortTitle(s.title), count: s.operations.length }))}
          />
          <Link to={`${base}/sdks`} className="mt-5 inline-flex items-center gap-1.5 text-sm font-medium text-link hover:underline">
            {t("seeSdks", { count: dev.sdks.length })}
            <ArrowRight aria-hidden className="size-4" />
          </Link>
        </Card>
      </div>
    </>
  );
}

export function HomePage() {
  const t = useT(messages);
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  return (
    <WithContent>
      {(dev) => {
        const hits = search(dev.index, q, 120);
        return (
          <>
            <PageHeader title={t("homeTitle")} description={t("homeDescription")} />
            <div role="search" className="relative mb-8 max-w-3xl">
              <Search aria-hidden className="pointer-events-none absolute start-4 top-1/2 size-5 -translate-y-1/2 text-fg-subtle" />
              <input
                type="search"
                aria-label={t("searchAll")}
                placeholder={t("searchAllPlaceholder")}
                value={q}
                onChange={(e) => setParams((p) => (e.target.value ? p.set("q", e.target.value) : p.delete("q"), p), { replace: true })}
                className={clsx(inputClass, "h-12 ps-12 text-base")}
              />
              <span aria-live="polite" className="sr-only">
                {q ? t("resultCount", { count: hits.length }) : ""}
              </span>
            </div>
            {q.trim() ? hits.length ? <Results hits={hits} /> : <EmptyState title={t("noResults")} description={t("noResultsBody", { query: q })} icon={Search} /> : <Overview dev={dev} />}
          </>
        );
      }}
    </WithContent>
  );
}

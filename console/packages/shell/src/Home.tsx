import { Suspense, useEffect, useRef, useState } from "react";
import { AppWindow } from "lucide-react";
import { Link } from "react-router";
import { useT } from "@openkaldera/i18n";
import { ColumnLayout, Container, Header, Spinner } from "@openkaldera/ui";
import { shellMessages } from "./messages";
import { AppBoundary } from "./AppBoundary";
import { useGrantedRegistry } from "./NoAccess";
import { useFavorites, useRecents } from "./preferences";
import type { AppSummary } from "@openkaldera/app-sdk";
import type { AppRegistry } from "./registry";
import { layoutSections, type Group } from "./serviceColumns";

/**
 * Console home: the panels apps contribute first (homeWidget: the situation strip), then recently
 * visited and favourite services and every service by layer. Each panel runs inside its own error boundary.
 */
export function Home({ registry: all }: { registry: AppRegistry }) {
  const t = useT(shellMessages);
  const registry = useGrantedRegistry(all);
  const [favorites] = useFavorites();
  const recents = useRecents(null);
  const byId = new Map(registry.summaries().map((a) => [a.id, a]));
  const widgets = registry.apps.filter((a) => a.kind === "builtin" && a.def.homeWidget);

  return (
    <>
      <Header variant="h1" description={t("homeDescription")}>
        {t("consoleHome")}
      </Header>
      {widgets.map((a) => {
        if (a.kind !== "builtin" || !a.def.homeWidget) return null;
        const Widget = a.def.homeWidget;
        return (
          <div key={a.summary.id} className="mb-6">
            <AppBoundary appName={a.summary.name}>
              <Suspense fallback={<Spinner label={t("loadingApp", { app: a.summary.name })} />}>
                <Widget />
              </Suspense>
            </AppBoundary>
          </div>
        );
      })}
      <ColumnLayout columns={2}>
        <Container title={t("recentlyVisited")}>
          <LinkList ids={recents} byId={byId} empty={t("recentsEmpty")} />
        </Container>
        <Container title={t("favourites")}>
          <LinkList ids={favorites} byId={byId} empty={t("homeFavouritesEmpty")} />
        </Container>
      </ColumnLayout>

      <div className="mt-6">
        <Container title={t("allServices")} description={t("allServicesDescription")}>
          <ServiceColumns groups={registry.byCategory().map((g) => ({ key: g.category, label: g.label, items: g.apps }))} />
        </Container>
      </div>

    </>
  );
}

function columnsFor(width: number) {
  return width >= 1024 ? 4 : width >= 560 ? 2 : 1;
}

function ServiceColumns({ groups }: { groups: Group<AppSummary>[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(1);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setColumns(columnsFor(w));
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const sections = layoutSections(groups, columns);
  return (
    <div ref={ref} className="grid gap-x-6 gap-y-6" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
      {sections.map((s) => {
        const headingId = `home-layer-${s.key}`;
        return (
          <section key={s.key} aria-labelledby={headingId} className="min-w-0 border-t border-line pt-3" style={{ gridColumn: `span ${s.span} / span ${s.span}` }}>
            <h2 id={headingId} className="type-subheading mb-2 text-fg">
              {s.label}
            </h2>
            <ul
              className="grid gap-x-6 gap-y-2"
              style={{ gridTemplateColumns: `repeat(${s.span}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${s.rows}, auto)`, gridAutoFlow: "column" }}
            >
              {s.items.map((a) => (
                <AppItem key={a.id} app={a} />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function LinkList({ ids, byId, empty }: { ids: string[]; byId: Map<string, AppSummary>; empty: string }) {
  const items = ids.map((id) => byId.get(id)).filter((a): a is AppSummary => !!a);
  if (items.length === 0) return <p className="text-sm text-fg-muted">{empty}</p>;
  return (
    <ul className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
      {items.map((a) => (
        <AppItem key={a.id} app={a} />
      ))}
    </ul>
  );
}

function AppItem({ app }: { app: AppSummary }) {
  const Icon = app.icon ?? AppWindow;
  return (
    <li className="flex min-w-0 gap-2">
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-muted" />
      <div className="min-w-0">
        <Link to={app.basePath} className="text-sm font-medium text-link hover:underline">
          {app.name}
        </Link>
        <p className="line-clamp-2 text-xs text-fg-muted">{app.description}</p>
      </div>
    </li>
  );
}

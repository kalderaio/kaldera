import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { clsx } from "clsx";
import { AppWindow, Clock, Search, Star } from "lucide-react";
import { Link } from "react-router";
import { APP_CATEGORIES, categoryLabel, type AppCategory, type AppSummary } from "@openkaldera/app-sdk";
import { useT } from "@openkaldera/i18n";
import { shellMessages } from "./messages";
import { searchApps } from "./search";

type Section = "recent" | "favorites" | AppCategory;

/**
 * The Services menu: every app grouped by layer, with search, favourites and recently visited apps.
 *
 * Keyboard (WAI-ARIA): the search field takes focus on open. The sections are a vertical tab list with roving
 * focus (Up/Down, Home/End); the result list is its tab panel. Escape closes the menu and the shell returns
 * focus to the Services button. The result count is announced politely as the query changes.
 */
export function ServicesMenu({
  open,
  onClose,
  apps,
  favorites,
  onToggleFavorite,
  recents,
}: {
  open: boolean;
  onClose: () => void;
  apps: AppSummary[];
  favorites: string[];
  onToggleFavorite: (id: string) => void;
  recents: string[];
}) {
  const t = useT(shellMessages);
  const [query, setQuery] = useState("");
  const [section, setSection] = useState<Section>("recent");
  const input = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const tabs = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    requestAnimationFrame(() => input.current?.focus());
    const onKey = (e: globalThis.KeyboardEvent) => e.key === "Escape" && onClose();
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (panel.current && !panel.current.contains(target) && !target.closest("[aria-controls='services-menu']")) onClose();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [open, onClose]);

  const byId = useMemo(() => new Map(apps.map((a) => [a.id, a])), [apps]);
  const results = useMemo(() => searchApps(apps, query), [apps, query]);
  if (!open) return null;

  const categories = APP_CATEGORIES.filter((c) => apps.some((a) => a.category === c.id));
  const sections: { id: Section; label: string; icon?: ReactNode; layer?: number | null }[] = [
    { id: "recent", label: t("recentlyVisited"), icon: <Clock aria-hidden className="size-4" /> },
    { id: "favorites", label: t("favourites"), icon: <Star aria-hidden className="size-4" /> },
    ...categories.map((c) => ({ id: c.id as Section, label: categoryLabel(c.id), layer: c.layer })),
  ];
  const searching = query.trim() !== "";
  const listed: AppSummary[] = searching
    ? results
    : section === "recent"
      ? recents.map((id) => byId.get(id)).filter((a): a is AppSummary => !!a)
      : section === "favorites"
        ? favorites.map((id) => byId.get(id)).filter((a): a is AppSummary => !!a)
        : apps.filter((a) => a.category === section).sort((a, b) => a.name.localeCompare(b.name));
  const heading = searching ? t("resultsFor", { query: query.trim() }) : sections.find((s) => s.id === section)?.label ?? "";
  const empty = searching ? t("noMatches") : section === "favorites" ? t("favouritesEmpty") : section === "recent" ? t("recentsEmpty") : t("noServices");

  const onTabKey = (e: KeyboardEvent) => {
    const ids = sections.map((s) => s.id);
    const i = ids.indexOf(section);
    const go = (n: number) => {
      e.preventDefault();
      const next = ids[(n + ids.length) % ids.length]!;
      setSection(next);
      setQuery("");
      requestAnimationFrame(() => tabs.current?.querySelector<HTMLElement>(`[data-section="${next}"]`)?.focus());
    };
    if (e.key === "ArrowDown") go(i + 1);
    else if (e.key === "ArrowUp") go(i - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(ids.length - 1);
  };

  return (
    <div
      id="services-menu"
      ref={panel}
      role="dialog"
      aria-label={t("services")}
      className="absolute start-3 top-12 z-40 flex h-[min(34rem,calc(100vh-4rem))] w-[min(56rem,calc(100vw-1.5rem))] overflow-hidden rounded-b-xl border border-line bg-surface text-fg shadow-2xl"
    >
      <div
        ref={tabs}
        role="tablist"
        aria-orientation="vertical"
        aria-label={t("serviceCategories")}
        onKeyDown={onTabKey}
        className="flex w-60 shrink-0 flex-col gap-0.5 overflow-y-auto border-e border-line bg-surface-2/50 p-2"
      >
        {sections.map((s, i) => (
          <div key={s.id} className="contents">
            {i === 2 && (
              <>
                <div role="presentation" className="mx-2 my-2 border-t border-line" />
                <div role="presentation" className="px-3 pb-1 text-xs font-bold text-fg-muted">{t("byLayer")}</div>
              </>
            )}
            <SectionTab id={s.id} active={section === s.id && !searching} focusable={section === s.id} onClick={() => setSection(s.id)} icon={s.icon}>
              <span className="flex-1">{s.label}</span>
              {s.layer !== undefined && s.layer !== null && <span className="text-xs tabular-nums text-fg-subtle">{t("layerShort", { layer: s.layer })}</span>}
            </SectionTab>
          </div>
        ))}
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="border-b border-line p-3">
          <div className="relative">
            <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" />
            <input
              ref={input}
              type="search"
              aria-label={t("searchServices")}
              aria-controls="services-results"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("searchServices")}
              className="h-9 w-full rounded-lg border border-control bg-surface pe-3 ps-9 text-sm placeholder:text-fg-subtle focus:border-accent focus:outline-2 focus:outline-accent"
            />
          </div>
        </div>
        <div id="services-results" role="tabpanel" aria-labelledby={`services-tab-${section}`} className="min-h-0 flex-1 overflow-y-auto p-3">
          <h2 className="px-2 pb-2 text-sm font-bold">{heading}</h2>
          <p role="status" aria-live="polite" className="sr-only">
            {t("resultCount", { count: listed.length })}
          </p>
          {listed.length === 0 && <p className="px-2 py-6 text-sm text-fg-muted">{empty}</p>}
          <ul className="grid gap-1 md:grid-cols-2">
            {listed.map((a) => {
              const Icon = a.icon ?? AppWindow;
              return (
                <li key={a.id} className="group flex items-start gap-1 rounded-lg hover:bg-surface-2">
                  <Link to={a.basePath} onClick={onClose} className="flex min-w-0 flex-1 gap-2 rounded-lg px-2.5 py-2 focus-visible:outline-2 focus-visible:outline-accent">
                    <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-muted" />
                    <span className="min-w-0">
                      <span className="flex items-center gap-2">
                        <span className="truncate text-sm font-semibold text-link group-hover:underline">{a.name}</span>
                        {a.kind === "external" && <span className="rounded border border-line px-1 text-xs text-fg-muted">{t("installed")}</span>}
                      </span>
                      <span className="mt-0.5 line-clamp-2 block text-xs text-fg-muted">{a.description}</span>
                    </span>
                  </Link>
                  <button
                    type="button"
                    aria-label={favorites.includes(a.id) ? t("removeFavourite", { app: a.name }) : t("addFavourite", { app: a.name })}
                    aria-pressed={favorites.includes(a.id)}
                    onClick={() => onToggleFavorite(a.id)}
                    className="m-1.5 rounded-md p-1 text-fg-subtle hover:bg-surface hover:text-warn focus-visible:outline-2 focus-visible:outline-accent"
                  >
                    <Star aria-hidden className={clsx("size-4", favorites.includes(a.id) && "fill-current text-warn")} />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </div>
  );
}

function SectionTab({ id, active, focusable, onClick, icon, children }: { id: Section; active: boolean; focusable: boolean; onClick: () => void; icon?: ReactNode; children: ReactNode }) {
  return (
    <button
      type="button"
      role="tab"
      id={`services-tab-${id}`}
      data-section={id}
      aria-selected={active}
      aria-controls="services-results"
      tabIndex={focusable ? 0 : -1}
      onClick={onClick}
      className={clsx(
        "flex items-center gap-2 rounded-lg px-3 py-1.5 text-start text-sm focus-visible:outline-2 focus-visible:outline-accent",
        active ? "bg-accent-soft font-semibold text-accent" : "text-fg hover:bg-surface-2",
      )}
    >
      {icon}
      {children}
    </button>
  );
}

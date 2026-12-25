import { clsx } from "clsx";
import { ChevronRight, Menu, PanelLeftClose, PanelLeftOpen, X } from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, NavLink } from "react-router";
import { format } from "@openkaldera/i18n";
import { GuideButton, GuideContext, GuidePane, type Guide } from "./guide";
import { uiMessages } from "./messages";
import { useLargeScreen } from "./workspace";

const SideNavigationShown = createContext(false);

/** Whether the app's menu is open beside the page (from the md size up), so a page need not repeat its links. */
export const useSideNavigationShown = () => useContext(SideNavigationShown);

/**
 * The console page frame: top navigation, optional side navigation, and the content column. Layout only; the
 * shell decides the links and the top bar's contents.
 */
export function AppLayout({
  topNavigation,
  navigation,
  navigationOpen = true,
  onNavigationChange,
  breadcrumbs,
  notifications,
  children,
  contentWidth = "default",
  density = "comfortable",
  bleed = false,
  aside,
  guide,
  context,
}: {
  topNavigation: ReactNode;
  navigation?: ReactNode;
  navigationOpen?: boolean;
  onNavigationChange?: (open: boolean) => void;
  breadcrumbs?: ReactNode;
  notifications?: ReactNode;
  children: ReactNode;
  contentWidth?: "form" | "default" | "full";
  /** "compact" for analysis and monitoring pages: smaller controls, rows, panel padding and page margins. */
  density?: "comfortable" | "compact";
  /** No page padding on large screens: the page (an analysis workspace) fills the content area edge to edge. */
  bleed?: boolean;
  /** A pane docked beside the page, such as the assistant on a workspace page. */
  aside?: ReactNode;
  /** How to read the open page, shown beside it on request. */
  guide?: Guide;
  /** Small screens: what the page is about, on the row of the navigation button, where the top bar has no room. */
  context?: ReactNode;
}) {
  const [drawer, setDrawer] = useState(false);
  const large = useLargeScreen();
  return (
    <GuideContext.Provider value={guide ?? null}>
      <div className="flex h-full flex-col">
        {/* The skip link comes first in the tab order (WCAG 2.4.1). */}
        <a
          href="#main"
          className="sr-only z-50 rounded-md bg-surface px-4 py-2 text-sm font-medium text-fg shadow focus:not-sr-only focus:fixed focus:start-4 focus:top-2 focus:outline-2 focus:outline-accent"
        >
          {format(uiMessages, "skipToContent")}
        </a>
        {topNavigation}
        <div className="flex min-h-0 flex-1">
          {navigation && navigationOpen && (
            <aside className="relative flex w-52 shrink-0 flex-col overflow-y-auto border-e border-line bg-sidebar max-md:hidden">
              {navigation}
              {onNavigationChange && (
                <button
                  type="button"
                  onClick={() => onNavigationChange(false)}
                  aria-label={format(uiMessages, "closeNavigation")}
                  className="absolute end-2 top-3 flex size-7 items-center justify-center rounded-lg text-sidebar-muted hover:bg-surface-2 hover:text-fg"
                >
                  <PanelLeftClose aria-hidden className="size-4" />
                </button>
              )}
            </aside>
          )}
          {navigation && !navigationOpen && onNavigationChange && (
            <div className="flex w-10 shrink-0 justify-center border-e border-line bg-sidebar pt-3 max-md:hidden">
              <button
                type="button"
                onClick={() => onNavigationChange(true)}
                aria-label={format(uiMessages, "openNavigation")}
                className="flex size-7 items-center justify-center rounded-lg text-sidebar-muted hover:bg-surface-2 hover:text-fg"
              >
                <PanelLeftOpen aria-hidden className="size-4" />
              </button>
            </div>
          )}
          {/* relative: absolutely positioned content (sr-only labels) must not stretch the document past the window. */}
          <main id="main" tabIndex={-1} className="relative min-w-0 flex-1 overflow-y-auto bg-canvas focus:outline-none">
            <div
              data-density={density === "compact" ? "compact" : undefined}
              className={clsx(
                "mx-auto",
                density === "compact" ? "px-2 pb-4 pt-2 sm:px-3" : "px-4 pb-10 pt-4 sm:px-6",
                bleed && "lg:p-0",
                { form: "max-w-5xl", default: "max-w-7xl", full: "max-w-none" }[contentWidth],
              )}
            >
              {(navigation || context) && (
                <div className="relative mb-3 flex items-center gap-2 md:hidden">
                  {navigation && <NavigationDrawer open={drawer} onOpenChange={setDrawer}>{navigation}</NavigationDrawer>}
                  {context}
                </div>
              )}
              {(breadcrumbs || (guide && !bleed)) && (
                <div className={clsx("flex items-center justify-between gap-3", density === "compact" ? "mb-2" : "mb-3")}>
                  <div className="min-w-0">{breadcrumbs}</div>
                  {!bleed && <GuideButton />}
                </div>
              )}
              {notifications && <div className={clsx("flex flex-col gap-2", density === "compact" ? "mb-2" : "mb-4")}>{notifications}</div>}
              {guide?.open && !large && <GuidePane guide={guide} beside={false} />}
              <SideNavigationShown.Provider value={Boolean(navigation && navigationOpen)}>{children}</SideNavigationShown.Provider>
            </div>
          </main>
          {guide?.open && large && <GuidePane guide={guide} beside />}
          {aside}
        </div>
      </div>
    </GuideContext.Provider>
  );
}

/**
 * Small screens: the app's navigation is a modal drawer opened from a Menu button above the page. Focus moves
 * into it and stays there (Tab cycles), Escape or the close button closes it, and focus returns to the button.
 * Following a link closes it too.
 */
function NavigationDrawer({ open, onOpenChange, children }: { open: boolean; onOpenChange: (open: boolean) => void; children: ReactNode }) {
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const items = () => [...(panel.current?.querySelectorAll<HTMLElement>("a[href], button:not([disabled])") ?? [])];
    items()[0]?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onOpenChange(false);
        return;
      }
      if (e.key !== "Tab") return;
      const list = items();
      if (list.length === 0) return;
      const first = list[0]!;
      const last = list[list.length - 1]!;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    const back = button.current;
    return () => {
      document.removeEventListener("keydown", onKey);
      back?.focus();
    };
  }, [open, onOpenChange]);
  return (
    <div className="shrink-0">
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => onOpenChange(true)}
        className="flex h-11 items-center gap-2 rounded-lg border border-line px-3 text-sm font-medium text-fg hover:bg-surface-2"
      >
        <Menu aria-hidden className="size-4" />
        {format(uiMessages, "openNavigation")}
      </button>
      {open && (
        <div className="fixed inset-0 z-50 flex" onClick={() => onOpenChange(false)}>
          <div aria-hidden className="absolute inset-0 bg-scrim" />
          <div
            ref={panel}
            role="dialog"
            aria-modal="true"
            aria-label={format(uiMessages, "navigation")}
            onClick={(e) => {
              e.stopPropagation();
              if ((e.target as HTMLElement).closest("a[href]")) onOpenChange(false);
            }}
            className="relative flex h-full w-[min(20rem,85vw)] flex-col overflow-y-auto border-e border-line bg-sidebar shadow-xl"
          >
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              aria-label={format(uiMessages, "closeNavigation")}
              className="absolute end-2 top-2 flex size-11 items-center justify-center rounded-lg text-sidebar-muted hover:bg-surface-2 hover:text-fg"
            >
              <X aria-hidden className="size-5" />
            </button>
            {children}
          </div>
        </div>
      )}
    </div>
  );
}

export type SideNavigationItem =
  | { type: "link"; text: string; href: string; end?: boolean; info?: ReactNode }
  | { type: "section"; text: string; items: SideNavigationItem[] }
  | { type: "divider" };

/** One app's side navigation. */
export function SideNavigation({ header, items }: { header?: { text: string; href: string }; items: SideNavigationItem[] }) {
  return (
    <nav aria-label={header ? format(uiMessages, "navigationOf", { name: header.text }) : format(uiMessages, "navigation")} className="flex-1 px-2 pb-6 pt-4">
      {header && (
        <div className="mb-3 border-b border-line px-2.5 pb-3 pe-8">
          <Link to={header.href} className="text-base font-bold text-sidebar-fg hover:underline">
            {header.text}
          </Link>
        </div>
      )}
      <NavItems items={items} />
    </nav>
  );
}

function NavItems({ items }: { items: SideNavigationItem[] }) {
  return (
    <ul className="flex flex-col gap-0.5">
      {items.map((item, i) => {
        if (item.type === "divider") return <li key={`d${i}`} role="separator" className="my-2 border-t border-line" />;
        if (item.type === "section")
          return (
            <li key={`s${i}`} className="mt-3">
              <div className="px-2.5 pb-1 text-xs font-bold text-sidebar-muted">{item.text}</div>
              <NavItems items={item.items} />
            </li>
          );
        return (
          <li key={item.href}>
            <NavLink
              to={item.href}
              end={item.end ?? true}
              className={({ isActive }) =>
                clsx(
                  "relative flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-sm transition-colors max-md:min-h-11",
                  isActive
                    ? "bg-sidebar-active font-semibold text-accent before:absolute before:inset-y-1.5 before:start-0 before:w-[3px] before:rounded-full before:bg-accent"
                    : "text-sidebar-muted hover:bg-surface-2 hover:text-sidebar-fg",
                )
              }
            >
              <span className="min-w-0 break-words">{item.text}</span>
              {item.info}
            </NavLink>
          </li>
        );
      })}
    </ul>
  );
}

export type BreadcrumbItem = { text: string; href: string };

export function BreadcrumbGroup({ items }: { items: BreadcrumbItem[] }) {
  return (
    <nav aria-label={format(uiMessages, "breadcrumb")}>
      <ol className="flex flex-wrap items-center gap-1 text-sm text-fg-muted">
        {items.map((c, i) => (
          <li key={`${c.href}-${i}`} className="flex items-center gap-1">
            {i > 0 && <ChevronRight aria-hidden className="size-3.5 text-fg-subtle" />}
            {i === items.length - 1 ? (
              <span className="font-medium text-fg" aria-current="page">
                {c.text}
              </span>
            ) : (
              <Link to={c.href} className="text-link hover:underline max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">
                {c.text}
              </Link>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** A heading with an optional counter, description and actions. h1 for pages, h2 for containers. */
export function Header({
  variant = "h2",
  counter,
  description,
  actions,
  info,
  children,
}: {
  variant?: "h1" | "h2" | "h3";
  counter?: string;
  description?: ReactNode;
  actions?: ReactNode;
  info?: ReactNode;
  children: ReactNode;
}) {
  const H = variant;
  return (
    <div className={clsx("flex flex-wrap items-start justify-between gap-[var(--d-gap-s)]", variant === "h1" && "mb-[min(1.25rem,var(--d-gap-l))]")}>
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <H className={clsx("text-fg", variant === "h1" ? "type-title" : variant === "h2" ? "type-heading" : "type-subheading")}>
            {children}
            {counter && <span className="ml-1.5 font-normal text-fg-muted">{counter}</span>}
          </H>
          {info}
        </div>
        {description && <p className={clsx("mt-1 text-fg-muted", variant === "h1" ? "type-body type-measure" : "text-sm")}>{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function SpaceBetween({
  direction = "vertical",
  size = "m",
  children,
  className,
}: {
  direction?: "vertical" | "horizontal";
  size?: "xs" | "s" | "m" | "l" | "xl";
  children: ReactNode;
  className?: string;
}) {
  const gap = { xs: "gap-1", s: "gap-[min(0.5rem,var(--d-gap))]", m: "gap-[var(--d-gap)]", l: "gap-[var(--d-gap-l)]", xl: "gap-[calc(var(--d-gap-l)*4/3)]" }[size];
  return <div className={clsx("flex", direction === "vertical" ? "flex-col" : "flex-row flex-wrap items-center", gap, className)}>{children}</div>;
}

export function ColumnLayout({ columns = 2, borders, children }: { columns?: 1 | 2 | 3 | 4; borders?: boolean; children: ReactNode }) {
  const cols = { 1: "", 2: "md:grid-cols-2", 3: "md:grid-cols-3", 4: "md:grid-cols-2 xl:grid-cols-4" }[columns];
  return <div className={clsx("grid gap-[var(--d-gap-l)]", cols, borders && "divide-line md:divide-x [&>*]:md:px-4 [&>*:first-child]:md:pl-0")}>{children}</div>;
}

export type KeyValueItem = { label: string; value: ReactNode; info?: ReactNode };

/** Label above value, in columns, for the summary at the top of a detail page. */
export function KeyValuePairs({ items, columns = 3 }: { items: KeyValueItem[]; columns?: 1 | 2 | 3 | 4 }) {
  const cols = { 1: "", 2: "sm:grid-cols-2", 3: "sm:grid-cols-2 lg:grid-cols-3", 4: "sm:grid-cols-2 lg:grid-cols-4" }[columns];
  return (
    <dl className={clsx("grid gap-x-8 gap-y-[var(--d-gap)]", cols)}>
      {items.map((it) => (
        <div key={it.label} className="min-w-0">
          <dt className="flex items-center gap-1.5 text-sm font-semibold text-fg-muted">
            {it.label}
            {it.info}
          </dt>
          <dd className="mt-0.5 break-words text-sm text-fg">{it.value ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

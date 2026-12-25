import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { ArrowLeft, Bell, Command } from "lucide-react";
import { useCurrentApp } from "@kalderaio/app-sdk";
import { PageHeader, buttonClass } from "@kalderaio/ui";
import { useNotifications } from "../api/client";
import { QuickAddDialog } from "../tasks/QuickAdd";
import { CommandPalette } from "./CommandPalette";
import { usePT } from "./text";
import { usePermissionsFor } from "./usePlanner";

const typing = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
const modalOpen = () => !!document.querySelector('[aria-modal="true"]');

/**
 * Every planner page: its header with the inbox and the command palette, and the shortcuts that work from anywhere
 * in the app: N quick-adds a task, "." opens the palette. A workspace page (board, calendar, timeline) runs edge to
 * edge under a one-line header that leads back to the planner.
 */
export function PlannerPage({ title, description, actions, toolbar, workspace, children }: { title: string; description?: string; actions?: ReactNode; toolbar?: ReactNode; workspace?: boolean; children: ReactNode }) {
  const t = usePT();
  const perms = usePermissionsFor();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const [adding, setAdding] = useState(false);
  const [palette, setPalette] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || typing(e.target) || modalOpen()) return;
      if (e.key === ".") {
        e.preventDefault();
        setPalette(true);
      } else if (e.key === "n" && perms.can("planner.tasks.create")) {
        e.preventDefault();
        setAdding(true);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [perms]);
  const tools = (
    <>
      <PaletteButton onOpen={() => setPalette(true)} />
      <InboxLink />
      {actions}
    </>
  );
  const overlays = (
    <>
      {adding && <QuickAddDialog onClose={() => setAdding(false)} />}
      <CommandPalette open={palette} onClose={() => setPalette(false)} onQuickAdd={() => setAdding(true)} />
    </>
  );
  if (workspace)
    return (
      <div className="flex min-h-full flex-col">
        <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-surface px-3 py-2 sm:px-4">
          <Link to={base} className={`${buttonClass("ghost", "sm")} -ms-1`}>
            <ArrowLeft aria-hidden className="size-4" />
            <span className="max-sm:sr-only">{t("appName")}</span>
          </Link>
          <h1 className="text-lg font-semibold text-fg" title={description}>{title}</h1>
          {toolbar}
          <div className="ms-auto flex flex-wrap items-center gap-2">{tools}</div>
        </header>
        {children}
        {overlays}
      </div>
    );
  return (
    <>
      <PageHeader title={title} description={description} actions={tools} />
      {toolbar && <div className="mb-4">{toolbar}</div>}
      {children}
      {overlays}
    </>
  );
}

function PaletteButton({ onOpen }: { onOpen: () => void }) {
  const t = usePT();
  return (
    <button type="button" onClick={onOpen} aria-keyshortcuts="." title={t("paletteOpenHint")} className={`${buttonClass("ghost", "md")} gap-2`}>
      <Command aria-hidden className="size-4" />
      <span className="max-lg:sr-only">{t("paletteOpen")}</span>
      <kbd aria-hidden className="rounded border border-line px-1.5 text-xs text-fg-muted max-lg:hidden">.</kbd>
    </button>
  );
}

/** The inbox from every page, with the unread count. */
function InboxLink() {
  const t = usePT();
  const q = useNotifications();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const unread = q.data?.unread ?? 0;
  return (
    <Link to={`${base}/inbox`} aria-label={t("inboxLink", { count: unread })} title={t("inboxLink", { count: unread })} className={`${buttonClass("ghost", "md", true)} relative`}>
      <Bell aria-hidden className="size-4" />
      {unread > 0 && <span aria-hidden className="absolute -end-0.5 -top-0.5 flex min-w-4 items-center justify-center rounded-full bg-accent px-1 text-xs font-semibold text-accent-fg">{unread}</span>}
    </Link>
  );
}

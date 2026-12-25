import { clsx } from "clsx";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { ArrowLeft, Bell, Command, Plus } from "lucide-react";
import { useCurrentApp } from "@openkaldera/app-sdk";
import { AboutButton, Button, IconButton, buttonClass, usePageTitle } from "@openkaldera/ui";
import { useNotifications } from "../api/client";
import { TaskPeek } from "../tasks/TaskPeek";
import { CommandPalette } from "./CommandPalette";
import { TaskActionsProvider, useTaskActions } from "./taskActions";
import { usePT } from "./text";
import { usePermissionsFor } from "./usePlanner";

const typing = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
const modalOpen = () => !!document.querySelector('[aria-modal="true"]');

type PageProps = {
  title: string;
  /** What the page is for, behind the info button. */
  description?: string;
  /** The list a detail page belongs to. */
  back?: { path: string; label: string };
  toolbar?: ReactNode;
  actions?: ReactNode;
  /** The page fills the window and scrolls its own parts, instead of scrolling as a whole. */
  fill?: boolean;
  children: ReactNode;
};

/**
 * Every planner page: one bar that stays in view, the page under it, and the open task beside it. Shortcuts that
 * work anywhere: N adds a task, "." opens the palette, J and K step through the page's tasks, Escape closes the task.
 */
export function PlannerPage(props: PageProps) {
  return (
    <TaskActionsProvider>
      <Page {...props} />
    </TaskActionsProvider>
  );
}

function Page({ title, description, back, toolbar, actions, fill, children }: PageProps) {
  usePageTitle(title);
  const t = usePT();
  const perms = usePermissionsFor();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const { peek, canPeek, order, open, close, add } = useTaskActions();
  const [palette, setPalette] = useState(false);
  const quickAdd = useCallback(() => add(), [add]);
  useEffect(() => {
    const step = (by: number) => {
      const at = peek ? order.indexOf(peek) : -1;
      const id = order[at < 0 ? 0 : at + by];
      if (id) open(id);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || typing(e.target) || modalOpen()) return;
      if (e.key === ".") setPalette(true);
      else if (e.key === "n" && perms.can("planner.tasks.create")) add();
      else if (e.key === "j" && canPeek && order.length) step(1);
      else if (e.key === "k" && canPeek && order.length) step(-1);
      else if (e.key === "Escape" && peek) close();
      else return;
      e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [perms, peek, canPeek, order, open, close, add]);
  return (
    <div className="flex min-w-0 flex-col gap-3 [&:not([data-density=compact]_*)]:[--d-header-y:0.375rem] [&:not([data-density=compact]_*)]:[--d-header:2.5rem] [&:not([data-density=compact]_*)]:[--d-pad:1rem] lg:h-[calc(100dvh-3rem)] lg:gap-0">
      <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 lg:min-h-12 lg:border-b lg:border-line lg:bg-surface lg:px-4 lg:py-1.5">
        <div className="flex min-w-0 items-center gap-1">
          {back && (
            <Link to={`${base}/${back.path}`} className={`${buttonClass("ghost", "sm")} -ms-2 shrink-0`}>
              <ArrowLeft aria-hidden className="size-4" />
              {back.label}
            </Link>
          )}
          <h1 className={clsx("min-w-0 text-lg font-semibold text-fg", back && "lg:truncate")} title={back ? title : undefined}>{title}</h1>
          {description && <AboutButton question={description} />}
        </div>
        {toolbar}
        <div className="ms-auto flex flex-wrap items-center gap-1.5">
          <IconButton icon={Command} label={t("paletteOpen")} shortcut="." aria-keyshortcuts="." onClick={() => setPalette(true)} />
          <InboxLink />
          {actions}
        </div>
      </header>
      <div className="relative flex min-h-0 min-w-0 lg:flex-1">
        <div className={clsx("relative flex min-w-0 flex-1 flex-col", fill ? "lg:min-h-0" : "lg:overflow-y-auto lg:p-4 lg:[&>*]:shrink-0")}>{children}</div>
        {peek && <TaskPeek id={peek} />}
      </div>
      <CommandPalette open={palette} onClose={() => setPalette(false)} onQuickAdd={quickAdd} />
    </div>
  );
}

/** The one way to add a task from a page's bar; the dialog's "More options" opens the full form. */
export function NewTaskButton() {
  const t = usePT();
  const perms = usePermissionsFor();
  const { add } = useTaskActions();
  return (
    <Button size="sm" variant="primary" onClick={() => add()} disabled={!perms.can("planner.tasks.create")} disabledReason={perms.reason("planner.tasks.create")} aria-keyshortcuts="n">
      <Plus aria-hidden className="size-4" />
      {t("newTask")}
    </Button>
  );
}

/** The planner's inbox from every page, with the unread count. */
function InboxLink() {
  const t = usePT();
  const q = useNotifications();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const unread = q.data?.unread ?? 0;
  return (
    <Link to={`${base}/inbox`} aria-label={t("inboxLink", { count: unread })} title={t("inboxLink", { count: unread })} className={`${buttonClass("ghost", "sm", true)} relative`}>
      <Bell aria-hidden className="size-4" />
      {unread > 0 && <span aria-hidden className="absolute -end-0.5 -top-0.5 flex min-w-4 items-center justify-center rounded-full bg-accent px-1 text-xs font-semibold leading-4 text-accent-fg">{unread}</span>}
    </Link>
  );
}

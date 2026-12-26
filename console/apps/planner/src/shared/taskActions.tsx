import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, Navigate, useSearchParams, type LinkProps } from "react-router";
import { useCurrentApp, useNotify } from "@openkaldera/app-sdk";
import { errorSummary, useLargeScreen } from "@openkaldera/ui";
import { usePatchTask } from "../api/client";
import type { Task } from "../api/schemas";
import type { TaskStatus } from "../model/domain";
import { BlockDialog } from "../tasks/BlockDialog";
import { QuickAddDialog, type QuickAddDefaults } from "../tasks/QuickAdd";
import { usePT } from "./text";

type TaskActions = {
  /** The task open in the side panel, from ?task=; null on small screens, where a task opens as a page. */
  peek: string | null;
  canPeek: boolean;
  open: (id: string) => void;
  close: () => void;
  /** The ids of the tasks on the page in reading order, for next and previous. */
  order: string[];
  setOrder: (ids: string[]) => void;
  setStatus: (task: Task, status: TaskStatus) => void;
  add: (defaults?: QuickAddDefaults) => void;
};

const Context = createContext<TaskActions>({ peek: null, canPeek: false, open: () => {}, close: () => {}, order: [], setOrder: () => {}, setStatus: () => {}, add: () => {} });
export const useTaskActions = () => useContext(Context);

/** What every page can do with a task: open it beside the page, change its status, and add one. */
export function TaskActionsProvider({ children }: { children: ReactNode }) {
  const t = usePT();
  const notify = useNotify();
  const patch = usePatchTask();
  const large = useLargeScreen();
  const [params, setParams] = useSearchParams();
  const [order, setOrder] = useState<string[]>([]);
  const [blocking, setBlocking] = useState<Task | null>(null);
  const [adding, setAdding] = useState<QuickAddDefaults | null>(null);
  const wanted = params.get("task");
  const peek = large ? wanted : null;
  const base = useCurrentApp()?.basePath ?? "/planner";

  const show = useCallback(
    (id: string | null) =>
      setParams(
        (p) => {
          const next = new URLSearchParams(p);
          if (id) next.set("task", id);
          else next.delete("task");
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );
  const { mutate } = patch;
  const move = useCallback(
    (task: Task, status: TaskStatus, blocked_reason?: string) =>
      mutate(
        { id: task.id, patch: blocked_reason === undefined ? { status } : { status, blocked_reason } },
        {
          onSuccess: () => notify({ type: "success", header: t("movedTo", { title: task.title, status: t(`status_${status}`) }) }),
          onError: (e) => notify({ type: "error", header: t("moveFailed", { title: task.title }), content: errorSummary(e) }),
        },
      ),
    [mutate, notify, t],
  );
  const setStatus = useCallback(
    (task: Task, status: TaskStatus) => {
      if (task.status === status) return;
      if (status === "blocked") setBlocking(task);
      else move(task, status);
    },
    [move],
  );
  const value = useMemo<TaskActions>(
    () => ({ peek, canPeek: large, open: show, close: () => show(null), order, setOrder, setStatus, add: (d = {}) => setAdding(d) }),
    [peek, large, show, order, setStatus],
  );
  if (wanted && !large) return <Navigate to={`${base}/tasks/${encodeURIComponent(wanted)}`} replace />;
  return (
    <Context.Provider value={value}>
      {children}
      {blocking && (
        <BlockDialog
          onClose={() => setBlocking(null)}
          onSubmit={(reason) => {
            move(blocking, "blocked", reason);
            setBlocking(null);
          }}
        />
      )}
      {adding && <QuickAddDialog defaults={adding} onClose={() => setAdding(null)} />}
    </Context.Provider>
  );
}

/** Tells the side panel which tasks come before and after the open one on this page. */
export function useTaskOrder(ids: string[]) {
  const { setOrder } = useTaskActions();
  const key = ids.join("\n");
  useEffect(() => {
    setOrder(key ? key.split("\n") : []);
    return () => setOrder([]);
  }, [key, setOrder]);
}

/** A link to a task that opens it beside the page; with a modifier key, or on a small screen, it goes to the task's page. */
export function TaskLink({ id, onClick, ...props }: Omit<LinkProps, "to"> & { id: string }) {
  const { open, canPeek, peek } = useTaskActions();
  const base = useCurrentApp()?.basePath ?? "/planner";
  return (
    <Link
      {...props}
      to={`${base}/tasks/${encodeURIComponent(id)}`}
      aria-current={peek === id || undefined}
      onClick={(e) => {
        onClick?.(e);
        if (!canPeek || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        open(id);
      }}
    />
  );
}

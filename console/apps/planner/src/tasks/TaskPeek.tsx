import { useEffect, useRef } from "react";
import { Link } from "react-router";
import { ChevronDown, ChevronUp, Maximize2, X } from "lucide-react";
import { useCurrentApp } from "@openkaldera/app-sdk";
import { EmptyState, ErrorState, IconButton, Loading, buttonClass } from "@openkaldera/ui";
import { useTask } from "../api/client";
import { useTaskActions } from "../shared/taskActions";
import { usePT } from "../shared/text";
import { TaskBody } from "./detail/TaskBody";

/** A task beside the page it was opened from, so the list, board or calendar stays where it was. */
export function TaskPeek({ id }: { id: string }) {
  const t = usePT();
  const q = useTask(id);
  const { order, open, close } = useTaskActions();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const heading = useRef<HTMLHeadingElement>(null);
  const at = order.indexOf(id);
  useEffect(() => {
    const opener = document.activeElement;
    heading.current?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected && (document.activeElement === document.body || !document.activeElement)) opener.focus();
    };
  }, []);
  return (
    <aside aria-label={t("openTaskPanel")} data-density="compact" className="flex w-[27rem] shrink-0 flex-col border-s border-line bg-surface max-xl:absolute max-xl:inset-y-0 max-xl:end-0 max-xl:z-20 max-xl:shadow-xl">
      <div className="flex shrink-0 items-start gap-1 border-b border-line py-2 pe-2 ps-4">
        <h2 ref={heading} tabIndex={-1} className="min-w-0 flex-1 break-words py-0.5 text-base font-semibold text-fg focus:outline-none">
          {q.data?.title ?? t("taskTitle")}
        </h2>
        {at >= 0 && (
          <>
            <IconButton icon={ChevronUp} label={t("previousTask")} shortcut="K" disabled={at === 0} onClick={() => open(order[at - 1]!)} />
            <IconButton icon={ChevronDown} label={t("nextTask")} shortcut="J" disabled={at === order.length - 1} onClick={() => open(order[at + 1]!)} />
          </>
        )}
        <Link to={`${base}/tasks/${encodeURIComponent(id)}`} aria-label={t("openTaskPage")} title={t("openTaskPage")} className={buttonClass("ghost", "sm", true)}>
          <Maximize2 aria-hidden className="size-4" />
        </Link>
        <IconButton icon={X} label={t("closeTask")} shortcut="Esc" onClick={close} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {q.isPending ? (
          <Loading />
        ) : q.isError ? (
          <div className="p-4">{(q.error as { status?: number }).status === 404 ? <EmptyState title={t("taskGoneTitle")} description={t("taskGoneBody")} /> : <ErrorState error={q.error} onRetry={() => q.refetch()} />}</div>
        ) : (
          <TaskBody key={q.data.id} task={q.data} panel />
        )}
      </div>
    </aside>
  );
}

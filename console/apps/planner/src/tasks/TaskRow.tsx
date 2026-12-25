import { clsx } from "clsx";
import { Link } from "react-router";
import { CheckSquare, Diamond, GitBranch, MapPin, MessageSquare, Repeat } from "lucide-react";
import { useCurrentApp } from "@kalderaio/app-sdk";
import type { Task } from "../api/schemas";
import { checklistProgress, isOverdue } from "../model/tasks";
import { AvatarStack, KindTag, PriorityMark, StatusPill } from "../shared/bits";
import { dueText, usePT } from "../shared/text";

/** One task in a list: what it is, who, when, and how far along. */
export function TaskRow({ task, todayDay, parentTitle, planTitle, selected, onSelect }: { task: Task; todayDay: string; parentTitle?: string; planTitle?: string; selected?: boolean; onSelect?: (on: boolean) => void }) {
  const t = usePT();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const cl = checklistProgress(task);
  const late = isOverdue(task, todayDay);
  return (
    <li className={clsx("@container", selected ? "bg-accent-soft/50" : "hover:bg-surface-2/60")}>
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-2.5 @2xl:grid-cols-[auto_auto_minmax(0,1fr)_7rem_9rem_5rem] @2xl:px-5">
      {onSelect ? (
        <input type="checkbox" checked={!!selected} onChange={(e) => onSelect(e.target.checked)} aria-label={t("selectTask", { title: task.title })} className="size-4 accent-accent" />
      ) : (
        <span />
      )}
      <span className="hidden @2xl:inline">
        <StatusPill status={task.status} compact />
      </span>
      <div className="min-w-0">
        <Link to={`${base}/tasks/${encodeURIComponent(task.id)}`} className={clsx("block truncate text-sm font-medium hover:underline", task.status === "done" ? "text-fg-muted line-through decoration-fg-subtle" : "text-fg")}>
          {task.milestone && <Diamond aria-label={t("milestone")} className="me-1 inline size-3.5 -translate-y-px text-accent" />}
          {task.title}
        </Link>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-fg-muted">
          <span className="@2xl:hidden">
            <StatusPill status={task.status} />
          </span>
          <KindTag kind={task.kind} />
          {parentTitle && (
            <span className="inline-flex min-w-0 items-center gap-1">
              <GitBranch aria-hidden className="size-3" />
              <span className="truncate">{t("subtaskOf", { title: parentTitle })}</span>
            </span>
          )}
          {planTitle && <span className="truncate">{planTitle}</span>}
          {task.stations.length > 0 && (
            <span className="inline-flex items-center gap-1">
              <MapPin aria-hidden className="size-3" />
              {task.stations.join(", ")}
            </span>
          )}
          {cl.total > 0 && (
            <span className="inline-flex items-center gap-1 tabular-nums">
              <CheckSquare aria-hidden className="size-3" />
              {t("checklistShort", { done: cl.done, total: cl.total })}
            </span>
          )}
          {task.comments.length > 0 && (
            <span className="inline-flex items-center gap-1 tabular-nums">
              <MessageSquare aria-hidden className="size-3" />
              {t("commentCount", { count: task.comments.length })}
            </span>
          )}
          {task.recurrence && (
            <span className="inline-flex items-center gap-1">
              <Repeat aria-hidden className="size-3" />
              {t(`repeat_${task.recurrence.unit}`)}
            </span>
          )}
        </div>
      </div>
      <span className="col-start-3 row-start-1 @2xl:col-auto @2xl:row-auto">
        <AvatarStack emails={task.assignees} />
      </span>
      <span className={clsx("col-span-2 col-start-2 text-xs @2xl:col-span-1 @2xl:col-auto @2xl:text-sm", late ? "font-medium text-bad" : task.due === todayDay && task.status !== "done" ? "font-medium text-warn" : "text-fg-muted")}>
        {task.due ? dueText(t, task.due, todayDay, task.status === "done") : t("noDue")}
      </span>
      <span className="hidden @2xl:inline">
        <PriorityMark priority={task.priority} withText />
      </span>
      </div>
    </li>
  );
}

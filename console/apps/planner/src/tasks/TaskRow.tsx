import { clsx } from "clsx";
import type { ReactNode } from "react";
import { CheckSquare, Diamond, GitBranch, MapPin, MessageSquare, Repeat } from "lucide-react";
import type { Task } from "../api/schemas";
import { checklistProgress, isOverdue } from "../model/tasks";
import { AvatarStack, KIND_ICON, PriorityMark } from "../shared/bits";
import { TaskLink, useTaskActions } from "../shared/taskActions";
import { dueText, usePT } from "../shared/text";
import { StatusMenu } from "./StatusControls";

/** One task on one line: its status, what it is, where, who, when and how urgent. In a narrow place, on two. */
export function TaskRow({ task, todayDay, parentTitle, planTitle, selected, onSelect, action }: { task: Task; todayDay: string; parentTitle?: string; planTitle?: string; selected?: boolean; onSelect?: (on: boolean) => void; action?: ReactNode }) {
  const t = usePT();
  const { peek } = useTaskActions();
  const cl = checklistProgress(task);
  const late = isOverdue(task, todayDay);
  const Kind = KIND_ICON[task.kind];
  const due = task.due ? dueText(t, task.due, todayDay, task.status === "done") : t("noDue");
  const dueTone = late ? "font-medium text-bad" : task.due === todayDay && task.status !== "done" ? "font-medium text-warn" : "text-fg-muted";
  const where = task.stations.length > 2 ? `${task.stations.slice(0, 2).join(", ")} +${task.stations.length - 2}` : task.stations.join(", ");
  return (
    <li className={clsx("@container relative", peek === task.id ? "bg-accent-soft shadow-[inset_3px_0_0_var(--c-accent)]" : selected ? "bg-accent-soft/50" : "hover:bg-surface-2/60")}>
      <div className="flex min-h-9 items-center gap-2 px-3 py-1 lg:px-4">
        {onSelect && (
          <span className="relative z-[1] inline-flex size-6 shrink-0 items-center justify-center">
            <input type="checkbox" checked={!!selected} onChange={(e) => onSelect(e.target.checked)} aria-label={t("selectTask", { title: task.title })} className="size-4 accent-accent" />
          </span>
        )}
        <span className="relative z-[1] inline-flex"><StatusMenu task={task} /></span>
        <div className="min-w-0 flex-1 @2xl:flex @2xl:items-center @2xl:gap-3">
          <TaskLink data-compact id={task.id} className={clsx("block min-w-0 truncate text-sm font-medium after:absolute after:inset-0 hover:underline focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent", task.status === "done" ? "text-fg-muted line-through decoration-fg-subtle" : "text-fg")}>
            {task.milestone && <Diamond aria-label={t("milestone")} className="me-1 inline size-3.5 -translate-y-px text-accent" />}
            {task.title}
          </TaskLink>
          <div className="flex min-w-0 items-center gap-x-2.5 text-xs text-fg-muted max-w-full @2xl:max-w-[45%] @2xl:shrink-0">
            <span className={clsx("shrink-0 @2xl:hidden", dueTone)}>{due}</span>
            <span title={t(`kind_${task.kind}`)} className="shrink-0">
              <Kind aria-hidden className="size-3.5" />
              <span className="sr-only">{t(`kind_${task.kind}`)}</span>
            </span>
            {where && (
              <span className="inline-flex min-w-0 items-center gap-1 @2xl:hidden">
                <MapPin aria-hidden className="size-3 shrink-0" />
                <span className="truncate">{where}</span>
              </span>
            )}
            {cl.total > 0 && (
              <span title={t("checklist")} className="inline-flex shrink-0 items-center gap-1 tabular-nums">
                <CheckSquare aria-hidden className="size-3" />
                {t("checklistShort", { done: cl.done, total: cl.total })}
              </span>
            )}
            {task.comments.length > 0 && (
              <span title={t("commentsTab", { count: task.comments.length })} className="inline-flex shrink-0 items-center gap-1 tabular-nums">
                <MessageSquare aria-hidden className="size-3" />
                {t("commentCount", { count: task.comments.length })}
              </span>
            )}
            {task.recurrence && (
              <span title={t(`repeat_${task.recurrence.unit}`)} className="shrink-0">
                <Repeat aria-hidden className="size-3" />
                <span className="sr-only">{t(`repeat_${task.recurrence.unit}`)}</span>
              </span>
            )}
            {(parentTitle ?? planTitle) && (
              <span className="hidden min-w-0 items-center gap-1 @2xl:inline-flex">
                {parentTitle && <GitBranch aria-hidden className="size-3 shrink-0" />}
                <span className="truncate">{parentTitle ? t("subtaskOf", { title: parentTitle }) : planTitle}</span>
              </span>
            )}
          </div>
        </div>
        <span title={task.stations.join(", ")} className="hidden w-24 shrink-0 truncate text-xs text-fg-muted @2xl:block">{where}</span>
        <span className="shrink-0 @2xl:w-20">
          <AvatarStack emails={task.assignees} size="xs" />
        </span>
        <span className={clsx("hidden w-36 shrink-0 whitespace-nowrap text-sm @2xl:block", dueTone)}>{due}</span>
        <span className="flex w-5 shrink-0 justify-center"><PriorityMark priority={task.priority} /></span>
        {action && <span className="relative z-[1] shrink-0">{action}</span>}
      </div>
    </li>
  );
}

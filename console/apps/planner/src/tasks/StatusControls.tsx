import { clsx } from "clsx";
import type { Task } from "../api/schemas";
import { TASK_STATUSES, type TaskStatus } from "../model/domain";
import { STATUS_ICON, STATUS_TEXT, StatusPill } from "../shared/bits";
import { useTaskActions } from "../shared/taskActions";
import { usePT } from "../shared/text";
import { usePermissionsFor } from "../shared/usePlanner";

/** The status as its icon, changed in place: the native menu lies over the icon, so it works by touch and keyboard. */
export function StatusMenu({ task }: { task: Task }) {
  const t = usePT();
  const { setStatus } = useTaskActions();
  const Icon = STATUS_ICON[task.status];
  if (!usePermissionsFor().can("planner.tasks.update"))
    return (
      <span className="inline-flex size-6 shrink-0 items-center justify-center">
        <StatusPill status={task.status} compact />
      </span>
    );
  return (
    <span className="relative inline-flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-surface-2 focus-within:outline-2 focus-within:outline-accent">
      <Icon aria-hidden className={clsx("size-4", STATUS_TEXT[task.status])} />
      <select
        aria-label={t("moveTask", { title: task.title })}
        title={t(`status_${task.status}`)}
        value={task.status}
        onChange={(e) => setStatus(task, e.target.value as TaskStatus)}
        className="absolute inset-0 size-full cursor-pointer appearance-none opacity-0"
      >
        {TASK_STATUSES.map((s) => (
          <option key={s} value={s}>{t(`status_${s}`)}</option>
        ))}
      </select>
    </span>
  );
}

export function StatusSwitch({ task }: { task: Task }) {
  const t = usePT();
  const { setStatus } = useTaskActions();
  const canEdit = usePermissionsFor().can("planner.tasks.update");
  return (
    <div role="group" aria-label={t("fieldStatus")} className="inline-flex flex-wrap gap-0.5 rounded-control bg-surface-2 p-0.5">
      {TASK_STATUSES.map((s) => {
        const Icon = STATUS_ICON[s];
        const on = task.status === s;
        return (
          <button
            key={s}
            type="button"
            aria-pressed={on}
            disabled={!canEdit}
            onClick={() => setStatus(task, s)}
            className={clsx("inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-sm font-medium disabled:cursor-not-allowed", on ? "bg-surface text-fg shadow-xs" : "text-fg-muted hover:text-fg")}
          >
            <Icon aria-hidden className={clsx("size-4", STATUS_TEXT[s])} />
            {t(`status_${s}`)}
          </button>
        );
      })}
    </div>
  );
}

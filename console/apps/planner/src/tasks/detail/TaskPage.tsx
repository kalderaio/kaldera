import { clsx } from "clsx";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { Bell, BellOff, BookmarkPlus, Pencil, Repeat, Trash2 } from "lucide-react";
import { useAppNavigate, useCurrentApp, useNotify } from "@kalderaio/app-sdk";
import { Button, ConfirmDialog, Container, EmptyState, ErrorState, Flashbar, FormField, Dialog, Loading, Textarea } from "@kalderaio/ui";
import { useCreateTaskTemplate, useDeleteTask, usePatchTask, usePlans, useSchedules, useTask, useTasks } from "../../api/client";
import type { Task } from "../../api/schemas";
import { TASK_STATUSES, type TaskStatus } from "../../model/domain";
import { isOverdue, openBlockers } from "../../model/tasks";
import { AvatarStack, KindTag, Meter, PersonLabel, PriorityMark, STATUS_ICON, STATUS_TEXT } from "../../shared/bits";
import { PlannerPage } from "../../shared/Frame";
import { InfraLinks, useInfrastructure } from "../../shared/infrastructure";
import { dueText, fmt, usePT } from "../../shared/text";
import { useMe, usePeople, usePermissionsFor, useToday } from "../../shared/usePlanner";
import { TaskFormDialog } from "../TaskForm";
import { Checklist } from "./Checklist";
import { Dependencies } from "./Dependencies";
import { Discussion } from "./Discussion";
import { Links } from "./Links";
import { Subtasks } from "./Subtasks";

export function TaskPage() {
  const t = usePT();
  const { id = "" } = useParams();
  const q = useTask(id);
  if (q.isPending) return <PlannerPage title={t("taskTitle")}><Loading /></PlannerPage>;
  if (q.isError)
    return (
      <PlannerPage title={t("taskTitle")}>
        {(q.error as { status?: number }).status === 404 ? <EmptyState headingLevel={2} title={t("taskGoneTitle")} description={t("taskGoneBody")} /> : <ErrorState error={q.error} onRetry={() => q.refetch()} />}
      </PlannerPage>
    );
  return <TaskDetail task={q.data} />;
}

function TaskDetail({ task }: { task: Task }) {
  const t = usePT();
  const me = useMe();
  const todayDay = useToday();
  const perms = usePermissionsFor();
  const people = usePeople();
  const infra = useInfrastructure();
  const plans = usePlans();
  const saveTemplate = useCreateTaskTemplate();
  const schedules = useSchedules();
  const all = useTasks();
  const patch = usePatchTask();
  const del = useDeleteTask();
  const notify = useNotify();
  const navigate = useAppNavigate();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [blocking, setBlocking] = useState(false);
  const canEdit = perms.can("planner.tasks.update");
  const byId = new Map((all.data ?? []).map((x) => [x.id, x]));
  const blockers = openBlockers(task, byId);
  const plan = plans.data?.find((p) => p.id === task.plan_id);
  const schedule = schedules.data?.find((s) => s.id === task.schedule_id);
  const parent = task.parent_id ? byId.get(task.parent_id) : undefined;
  const subtasks = (all.data ?? []).filter((x) => x.parent_id === task.id);
  const watching = task.watchers.includes(me);
  const late = isOverdue(task, todayDay);

  const setStatus = (status: TaskStatus, blocked_reason?: string) =>
    patch.mutate({ id: task.id, patch: blocked_reason === undefined ? { status } : { status, blocked_reason } }, { onSuccess: () => notify({ type: "success", header: t("statusChanged", { status: t(`status_${status}`) }) }) });

  return (
    <PlannerPage
      title={task.title}
     
      actions={
        <>
          <Button variant="ghost" onClick={() => patch.mutate({ id: task.id, patch: { watchers: watching ? task.watchers.filter((w) => w !== me) : [...task.watchers, me] } })} disabled={!canEdit} disabledReason={perms.reason("planner.tasks.update")} aria-pressed={watching}>
            {watching ? <BellOff aria-hidden className="size-4" /> : <Bell aria-hidden className="size-4" />}
            {watching ? t("unwatch") : t("watch")}
          </Button>
          {perms.can("planner.tasks.create") && (
            <Button
              variant="ghost"
              loading={saveTemplate.isPending}
              onClick={() =>
                saveTemplate.mutate(
                  { title: task.title, kind: task.kind, priority: task.priority, description: task.description, checklist: task.checklist.map((c) => c.text), estimate_hours: task.estimate_hours, recurrence: task.recurrence },
                  { onSuccess: () => notify({ type: "success", header: t("templateSaved", { title: task.title }) }), onError: (e) => notify({ type: "error", header: t("templateNotSaved"), content: e.message }) },
                )
              }
            >
              <BookmarkPlus aria-hidden className="size-4" />
              {t("saveAsTemplate")}
            </Button>
          )}
          <Button onClick={() => setEditing(true)} disabled={!canEdit} disabledReason={perms.reason("planner.tasks.update")}>
            <Pencil aria-hidden className="size-4" />
            {t("edit")}
          </Button>
          <Button variant="danger" onClick={() => setDeleting(true)} disabled={!perms.can("planner.tasks.delete")} disabledReason={perms.reason("planner.tasks.delete")}>
            <Trash2 aria-hidden className="size-4" />
            {t("delete")}
          </Button>
        </>
      }
    >
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <div role="group" aria-label={t("fieldStatus")} className="inline-flex flex-wrap rounded-xl border border-line bg-surface p-1 shadow-card">
          {TASK_STATUSES.map((s) => {
            const Icon = STATUS_ICON[s];
            const on = task.status === s;
            return (
              <button
                key={s}
                type="button"
                aria-pressed={on}
                disabled={!canEdit || patch.isPending}
                onClick={() => (on ? undefined : s === "blocked" ? setBlocking(true) : setStatus(s))}
                className={clsx("inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-sm font-medium disabled:cursor-not-allowed", on ? "bg-accent-soft text-fg" : "text-fg-muted hover:bg-surface-2 hover:text-fg disabled:hover:bg-transparent")}
              >
                <Icon aria-hidden className={clsx("size-4", STATUS_TEXT[s])} />
                {t(`status_${s}`)}
              </button>
            );
          })}
        </div>
        {task.due && <span className={clsx("text-sm", late ? "font-semibold text-bad" : "text-fg-muted")}>{dueText(t, task.due, todayDay, task.status === "done")}</span>}
        <PriorityMark priority={task.priority} withText />
        <KindTag kind={task.kind} />
      </div>
      <div className="mb-5 flex flex-col gap-3 empty:hidden">
        {patch.isError && <Flashbar tone="bad" title={t("changeFailed")}>{patch.error.message}</Flashbar>}
        {task.status === "blocked" && <Flashbar tone="bad" title={t("blockedTitle")}>{task.blocked_reason || t("blockedNoReason")}</Flashbar>}
        {blockers.length > 0 && task.status !== "done" && (
          <Flashbar tone="warn" title={t("waitingForTitle", { count: blockers.length })}>
            {blockers.map((b, i) => (
              <span key={b.id}>
                {i > 0 && ", "}
                <Link className="text-link hover:underline" to={`${base}/tasks/${encodeURIComponent(b.id)}`}>{b.title}</Link>
              </span>
            ))}
          </Flashbar>
        )}
      </div>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex min-w-0 flex-col gap-5">
          {task.description && (
            <Container title={t("fieldDescription")}>
              <p className="whitespace-pre-wrap text-sm text-fg">{task.description}</p>
            </Container>
          )}
          <Checklist task={task} canEdit={canEdit} />
          {!task.parent_id && <Subtasks task={task} subtasks={subtasks} canEdit={canEdit && perms.can("planner.tasks.create")} todayDay={todayDay} />}
          <Dependencies task={task} all={all.data ?? []} canEdit={canEdit} />
          <Links task={task} canEdit={canEdit} />
          <Discussion task={task} canEdit={canEdit} />
        </div>
        <div className="flex min-w-0 flex-col gap-5">
          <Container title={t("details")}>
            <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-3 text-sm">
              <dt className="text-fg-muted">{t("fieldAssignees")}</dt>
              <dd className="flex flex-col gap-1.5">{task.assignees.length ? task.assignees.map((a) => <PersonLabel key={a} email={a} />) : <span className="text-fg-subtle">{t("unassigned")}</span>}</dd>
              <dt className="text-fg-muted">{t("fieldStart")}</dt>
              <dd>{task.start ? fmt.dayYear(task.start) : "—"}</dd>
              <dt className="text-fg-muted">{t("fieldDue")}</dt>
              <dd>{task.due ? fmt.dayYear(task.due) : "—"}</dd>
              {task.recurrence && (
                <>
                  <dt className="text-fg-muted">{t("fieldRepeat")}</dt>
                  <dd className="inline-flex items-center gap-1.5">
                    <Repeat aria-hidden className="size-3.5" />
                    {t("repeatEvery", { count: task.recurrence.every, unit: t(`unit_${task.recurrence.unit}`, { count: task.recurrence.every }) })}
                  </dd>
                </>
              )}
              <dt className="text-fg-muted">{t("fieldInfrastructure")}</dt>
              <dd>
                <InfraLinks refs={[...task.stations.map(infra.station), ...task.sites.map(infra.site), ...task.assets.map(infra.asset)]} />
              </dd>
              <dt className="text-fg-muted">{t("fieldPlan")}</dt>
              <dd>{plan ? <Link to={`${base}/plans/${encodeURIComponent(plan.id)}`} className="text-link hover:underline">{plan.title}</Link> : "—"}</dd>
              {parent && (
                <>
                  <dt className="text-fg-muted">{t("parentTask")}</dt>
                  <dd><Link to={`${base}/tasks/${encodeURIComponent(parent.id)}`} className="text-link hover:underline">{parent.title}</Link></dd>
                </>
              )}
              {schedule && (
                <>
                  <dt className="text-fg-muted">{t("fieldSchedule")}</dt>
                  <dd><Link to={`${base}/maintenance/${encodeURIComponent(schedule.id)}`} className="text-link hover:underline">{t("scheduleAt", { title: schedule.title, station: schedule.station || infra.site(schedule.site_id).label })}</Link></dd>
                </>
              )}
              <dt className="text-fg-muted">{t("effort")}</dt>
              <dd className="flex flex-col gap-1.5">
                <span className="tabular-nums">{t("effortValue", { logged: fmt.hours(task.logged_hours), estimate: fmt.hours(task.estimate_hours) })}</span>
                {task.estimate_hours > 0 && <Meter value={task.logged_hours / task.estimate_hours} tone={task.logged_hours > task.estimate_hours ? "warn" : "info"} label={t("effort")} />}
              </dd>
              <dt className="text-fg-muted">{t("watchers")}</dt>
              <dd><AvatarStack emails={task.watchers} max={6} /></dd>
              <dt className="text-fg-muted">{t("created")}</dt>
              <dd className="text-fg-muted">{t("createdBy", { who: people.nameOf(task.created_by), when: fmt.ago(task.created_at) })}</dd>
            </dl>
          </Container>
        </div>
      </div>
      {editing && <TaskFormDialog task={task} onClose={() => setEditing(false)} />}
      {blocking && <BlockDialog onClose={() => setBlocking(false)} onSubmit={(reason) => (setStatus("blocked", reason), setBlocking(false))} />}
      <ConfirmDialog
        open={deleting}
        title={t("deleteTaskTitle", { title: task.title })}
        description={subtasks.length ? t("deleteTaskBodySubtasks", { count: subtasks.length }) : t("deleteTaskBody")}
        confirmLabel={t("delete")}
        busy={del.isPending}
        error={del.error}
        onCancel={() => setDeleting(false)}
        onConfirm={() =>
          del.mutate(task.id, {
            onSuccess: () => {
              notify({ type: "success", header: t("taskDeleted", { title: task.title }) });
              navigate("tasks");
            },
          })
        }
      />
    </PlannerPage>
  );
}

function BlockDialog({ onClose, onSubmit }: { onClose: () => void; onSubmit: (reason: string) => void }) {
  const t = usePT();
  const [reason, setReason] = useState("");
  return (
    <Dialog
      open
      size="sm"
      title={t("blockTitle")}
      description={t("blockBody")}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("cancel")}</Button>
          <Button variant="primary" onClick={() => onSubmit(reason.trim())}>{t("markBlocked")}</Button>
        </>
      }
    >
      <FormField label={t("blockReason")} stretch>
        <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={1000} />
      </FormField>
    </Dialog>
  );
}

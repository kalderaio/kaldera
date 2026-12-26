import { useState } from "react";
import { useParams } from "react-router";
import { BellOff, BellPlus, BookmarkPlus, Pencil, Trash2 } from "lucide-react";
import { useAppNavigate, useNotify } from "@openkaldera/app-sdk";
import { Button, ConfirmDialog, EmptyState, ErrorState, errorSummary, IconButton, Loading } from "@openkaldera/ui";
import { useCreateTaskTemplate, useDeleteTask, usePatchTask, useTask, useTasks } from "../../api/client";
import type { Task } from "../../api/schemas";
import { PlannerPage } from "../../shared/Frame";
import { usePT } from "../../shared/text";
import { useMe, usePermissionsFor } from "../../shared/usePlanner";
import { TaskFormDialog } from "../TaskForm";
import { TaskBody } from "./TaskBody";

export function TaskPage() {
  const t = usePT();
  const { id = "" } = useParams();
  const q = useTask(id);
  const back = { path: "tasks", label: t("tasksTitle") };
  if (q.isPending) return <PlannerPage title={t("taskTitle")} back={back}><Loading /></PlannerPage>;
  if (q.isError)
    return (
      <PlannerPage title={t("taskTitle")} back={back}>
        {(q.error as { status?: number }).status === 404 ? <EmptyState headingLevel={2} title={t("taskGoneTitle")} description={t("taskGoneBody")} /> : <ErrorState error={q.error} onRetry={() => q.refetch()} />}
      </PlannerPage>
    );
  return <TaskDetail key={q.data.id} task={q.data} />;
}

function TaskDetail({ task }: { task: Task }) {
  const t = usePT();
  const me = useMe();
  const perms = usePermissionsFor();
  const saveTemplate = useCreateTaskTemplate();
  const all = useTasks();
  const patch = usePatchTask();
  const del = useDeleteTask();
  const notify = useNotify();
  const navigate = useAppNavigate();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const canEdit = perms.can("planner.tasks.update");
  const subtasks = (all.data ?? []).filter((x) => x.parent_id === task.id).length;
  const watching = task.watchers.includes(me);

  return (
    <PlannerPage
      title={task.title}
      back={{ path: "tasks", label: t("tasksTitle") }}
      actions={
        <>
          <IconButton
            icon={watching ? BellOff : BellPlus}
            label={watching ? t("unwatch") : t("watch")}
            onClick={() => patch.mutate({ id: task.id, patch: { watchers: watching ? task.watchers.filter((w) => w !== me) : [...task.watchers, me] } })}
            disabled={!canEdit}
            disabledReason={perms.reason("planner.tasks.update")}
          />
          {perms.can("planner.tasks.create") && (
            <IconButton
              icon={BookmarkPlus}
              label={t("saveAsTemplate")}
              loading={saveTemplate.isPending}
              onClick={() =>
                saveTemplate.mutate(
                  { title: task.title, kind: task.kind, priority: task.priority, description: task.description, checklist: task.checklist.map((c) => c.text), estimate_hours: task.estimate_hours, recurrence: task.recurrence },
                  { onSuccess: () => notify({ type: "success", header: t("templateSaved", { title: task.title }) }), onError: (e) => notify({ type: "error", header: t("templateNotSaved"), content: errorSummary(e) }) },
                )
              }
            />
          )}
          <IconButton variant="danger" icon={Trash2} label={t("delete")} onClick={() => setDeleting(true)} disabled={!perms.can("planner.tasks.delete")} disabledReason={perms.reason("planner.tasks.delete")} />
          <Button size="sm" onClick={() => setEditing(true)} disabled={!canEdit} disabledReason={perms.reason("planner.tasks.update")}>
            <Pencil aria-hidden className="size-4" />
            {t("edit")}
          </Button>
        </>
      }
    >
      <TaskBody task={task} />
      {editing && <TaskFormDialog task={task} onClose={() => setEditing(false)} />}
      <ConfirmDialog
        open={deleting}
        title={t("deleteTaskTitle", { title: task.title })}
        description={subtasks ? t("deleteTaskBodySubtasks", { count: subtasks }) : t("deleteTaskBody")}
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

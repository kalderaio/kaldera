import { useState } from "react";
import { Plus } from "lucide-react";
import { Button, Container, Input } from "@openkaldera/ui";
import { useCreateTask } from "../../api/client";
import type { Task } from "../../api/schemas";
import { Meter } from "../../shared/bits";
import { usePT } from "../../shared/text";
import { TaskRow } from "../TaskRow";

export function Subtasks({ task, subtasks, canEdit, todayDay }: { task: Task; subtasks: Task[]; canEdit: boolean; todayDay: string }) {
  const t = usePT();
  const create = useCreateTask();
  const [title, setTitle] = useState("");
  const done = subtasks.filter((s) => s.status === "done").length;
  if (!canEdit && subtasks.length === 0) return null;
  return (
    <Container
      title={t("subtasks")}
      description={subtasks.length ? t("subtasksProgress", { done, total: subtasks.length }) : undefined}
      actions={subtasks.length > 0 ? <span className="w-28"><Meter value={done / subtasks.length} label={t("subtasks")} /></span> : undefined}
      flush
    >
      {subtasks.length > 0 && (
        <ul className="divide-y divide-line">
          {subtasks.map((s) => (
            <TaskRow key={s.id} task={s} todayDay={todayDay} />
          ))}
        </ul>
      )}
      {canEdit && (
        <form
          className="flex gap-2 border-t border-line p-4 first:border-t-0"
          onSubmit={(e) => {
            e.preventDefault();
            if (!title.trim()) return;
            create.mutate(
              { title: title.trim(), parent_id: task.id, plan_id: task.plan_id, stations: task.stations, kind: task.kind, due: task.due, assignees: task.assignees.slice(0, 1) },
              { onSuccess: () => setTitle("") },
            );
          }}
        >
          <Input aria-label={t("addSubtask")} placeholder={t("addSubtask")} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
          <Button type="submit" size="sm" loading={create.isPending} disabled={!title.trim()}>
            <Plus aria-hidden className="size-4" />
            {t("add")}
          </Button>
        </form>
      )}
      {create.isError && <p role="alert" className="px-4 pb-3 text-sm text-bad">{create.error.message}</p>}
    </Container>
  );
}

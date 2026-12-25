import { useState } from "react";
import { Plus, X } from "lucide-react";
import { Button, Container, IconButton, Input } from "@openkaldera/ui";
import { usePatchTask } from "../../api/client";
import type { Task } from "../../api/schemas";
import { checklistProgress } from "../../model/tasks";
import { Meter } from "../../shared/bits";
import { usePT } from "../../shared/text";

export function Checklist({ task, canEdit }: { task: Task; canEdit: boolean }) {
  const t = usePT();
  const patch = usePatchTask();
  const [text, setText] = useState("");
  const p = checklistProgress(task);
  const save = (checklist: Task["checklist"]) => patch.mutate({ id: task.id, patch: { checklist } });
  if (!canEdit && p.total === 0) return null;
  return (
    <Container
      title={t("checklist")}
      description={p.total ? t("checklistProgress", { done: p.done, total: p.total }) : undefined}
      actions={p.total > 0 ? <span className="w-28"><Meter value={p.done / p.total} label={t("checklist")} /></span> : undefined}
    >
      {p.total > 0 && (
        <ul className="mb-3 flex flex-col gap-1">
          {task.checklist.map((c) => (
            <li key={c.id} className="group flex items-center gap-2 rounded-md px-1 py-1 hover:bg-surface-2/60">
              <label className="flex min-w-0 flex-1 items-center gap-2 text-sm">
                <input type="checkbox" className="size-4 shrink-0 accent-accent" checked={c.done} disabled={!canEdit} onChange={(e) => save(task.checklist.map((x) => (x.id === c.id ? { ...x, done: e.target.checked } : x)))} />
                <span className={c.done ? "text-fg-muted line-through" : "text-fg"}>{c.text}</span>
              </label>
              {canEdit && <IconButton variant="ghost" size="sm" icon={X} label={t("removeItem", { item: c.text })} onClick={() => save(task.checklist.filter((x) => x.id !== c.id))} />}
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!text.trim()) return;
            save([...task.checklist, { id: "", text: text.trim(), done: false }]);
            setText("");
          }}
        >
          <Input aria-label={t("addChecklistItem")} placeholder={t("addChecklistItem")} value={text} onChange={(e) => setText(e.target.value)} maxLength={300} />
          <Button type="submit" size="sm" disabled={!text.trim()}>
            <Plus aria-hidden className="size-4" />
            {t("add")}
          </Button>
        </form>
      )}
    </Container>
  );
}

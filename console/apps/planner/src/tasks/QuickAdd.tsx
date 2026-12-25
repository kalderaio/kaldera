import { useMemo, useState } from "react";
import { CalendarDays, Flag, MapPin, Tag, User } from "lucide-react";
import { useNotify } from "@openkaldera/app-sdk";
import { Button, Dialog, ErrorState, FormField, Input } from "@openkaldera/ui";
import { useCreateTask } from "../api/client";
import type { TaskStatus } from "../model/domain";
import { parseQuickAdd } from "../model/quickAdd";
import { dueText, usePT } from "../shared/text";
import { useMe, usePeople, useStations, useToday } from "../shared/usePlanner";
import { TaskFormDialog } from "./TaskForm";

export type QuickAddDefaults = { due?: string; plan_id?: string; status?: TaskStatus };

/** One line to a task: dates, @people, !priority and #kind are read from the text as it is typed. */
export function QuickAddDialog({ onClose, defaults }: { onClose: () => void; defaults?: QuickAddDefaults }) {
  const t = usePT();
  const me = useMe();
  const todayDay = useToday();
  const people = usePeople();
  const stations = useStations();
  const create = useCreateTask();
  const notify = useNotify();
  const [text, setText] = useState("");
  const [full, setFull] = useState(false);
  const parsed = useMemo(() => parseQuickAdd(text, { today: todayDay, people: people.list, me, stations: stations.codes }), [text, todayDay, people.list, me, stations.codes]);
  const due = parsed.due ?? defaults?.due ?? null;

  const submit = () => {
    if (!parsed.title) return;
    create.mutate(
      { title: parsed.title, due, assignees: parsed.assignees, priority: parsed.priority ?? "normal", kind: parsed.kind ?? "task", stations: parsed.stations, plan_id: defaults?.plan_id ?? "", status: defaults?.status ?? "todo" },
      {
        onSuccess: (task) => {
          notify({ type: "success", header: t("taskCreated", { title: task.title }) });
          setText("");
          onClose();
        },
      },
    );
  };

  if (full)
    return (
      <TaskFormDialog
        onClose={onClose}
        initial={{ title: parsed.title, due, assignees: parsed.assignees, priority: parsed.priority ?? "normal", kind: parsed.kind ?? "task", stations: parsed.stations, plan_id: defaults?.plan_id ?? "", status: defaults?.status ?? "todo" }}
      />
    );

  const chips = [
    due && { icon: CalendarDays, text: dueText(t, due, todayDay) },
    ...parsed.assignees.map((a) => ({ icon: User, text: people.nameOf(a) })),
    parsed.priority && { icon: Flag, text: t(`priority_${parsed.priority}`) },
    parsed.kind && { icon: Tag, text: t(`kind_${parsed.kind}`) },
    ...parsed.stations.map((s) => ({ icon: MapPin, text: stations.label(s) })),
  ].filter(Boolean) as { icon: typeof User; text: string }[];

  return (
    <Dialog
      open
      title={t("quickAddTitle")}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={() => setFull(true)}>
            {t("quickAddMore")}
          </Button>
          <Button variant="primary" loading={create.isPending} disabled={!parsed.title} onClick={submit}>
            {t("quickAddCreate")}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="flex flex-col gap-3"
      >
        <FormField label={t("quickAddLabel")} description={t("quickAddHint")} stretch>
          <Input value={text} onChange={(e) => setText(e.target.value)} placeholder={t("quickAddPlaceholder")} autoComplete="off" />
        </FormField>
        <div aria-live="polite" className="flex min-h-7 flex-wrap items-center gap-1.5">
          {parsed.title && (
            <>
              <span className="sr-only">{t("quickAddPreview", { title: parsed.title })}</span>
              {chips.map((c, i) => (
                <span key={i} className="inline-flex items-center gap-1 rounded-md bg-accent-soft px-2 py-0.5 text-xs font-medium text-accent">
                  <c.icon aria-hidden className="size-3.5" />
                  {c.text}
                </span>
              ))}
            </>
          )}
        </div>
        {create.isError && <ErrorState error={create.error} />}
      </form>
    </Dialog>
  );
}

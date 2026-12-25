import { useState } from "react";
import { Link } from "react-router";
import { CalendarPlus, LayoutTemplate, ListChecks, Plus, Repeat, Trash2, X } from "lucide-react";
import { useCurrentApp, useNotify } from "@openkaldera/app-sdk";
import { Button, ConfirmDialog, Container, Dialog, EmptyState, ErrorState, FormField, IconButton, Input, Loading, Select, Textarea, buttonClass } from "@openkaldera/ui";
import { useCreateTaskTemplate, useDeleteTaskTemplate, useTaskTemplates, useTemplates } from "../api/client";
import type { TaskTemplate } from "../api/schemas";
import { INTERVAL_UNITS, PRIORITIES, TASK_KINDS, type IntervalUnit, type Priority, type TaskKind } from "../model/domain";
import { KindTag, PriorityMark } from "../shared/bits";
import { PlannerPage } from "../shared/Frame";
import { fmt, usePT } from "../shared/text";
import { usePeople, usePermissionsFor } from "../shared/usePlanner";
import { TaskFormDialog } from "../tasks/TaskForm";

/** Work to start from: task templates (a checklist, an estimate, a repetition) and the survey plan templates. */
export function TemplatesPage() {
  const t = usePT();
  const perms = usePermissionsFor();
  const [creating, setCreating] = useState(false);
  return (
    <PlannerPage
      title={t("templatesTitle")}
      description={t("templatesDescription")}
      actions={
        <Button size="sm" variant="primary" onClick={() => setCreating(true)} disabled={!perms.can("planner.tasks.create")} disabledReason={perms.reason("planner.tasks.create")}>
          <Plus aria-hidden className="size-4" />
          {t("newTaskTemplate")}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <TaskTemplates />
        <PlanTemplates />
      </div>
      {creating && <TaskTemplateDialog onClose={() => setCreating(false)} />}
    </PlannerPage>
  );
}

function TaskTemplates() {
  const t = usePT();
  const q = useTaskTemplates();
  const perms = usePermissionsFor();
  const people = usePeople();
  const del = useDeleteTaskTemplate();
  const notify = useNotify();
  const [using, setUsing] = useState<TaskTemplate | null>(null);
  const [deleting, setDeleting] = useState<TaskTemplate | null>(null);
  return (
    <Container title={t("taskTemplatesTitle")} description={t("taskTemplatesHint")} flush>
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <div className="p-5"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div>
      ) : q.data.length === 0 ? (
        <EmptyState icon={LayoutTemplate} title={t("noTaskTemplatesTitle")} description={t("noTaskTemplatesBody")} />
      ) : (
        <ul className="grid gap-3 p-4 sm:grid-cols-2 xl:grid-cols-3">
          {q.data.map((x) => (
            <li key={x.id} className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-4">
              <div className="flex items-start gap-2">
                <h3 className="min-w-0 flex-1 text-sm font-semibold text-fg">{x.title}</h3>
                <PriorityMark priority={x.priority} />
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
                <KindTag kind={x.kind} />
                {x.checklist.length > 0 && <span className="inline-flex items-center gap-1"><ListChecks aria-hidden className="size-3.5" />{t("checklistItems", { count: x.checklist.length })}</span>}
                {x.estimate_hours > 0 && <span>{t("hoursShort", { hours: fmt.hours(x.estimate_hours) })}</span>}
                {x.recurrence && <span className="inline-flex items-center gap-1"><Repeat aria-hidden className="size-3.5" />{t("repeatEvery", { count: x.recurrence.every, unit: t(`unit_${x.recurrence.unit}`, { count: x.recurrence.every }) })}</span>}
              </div>
              {x.description && <p className="line-clamp-2 text-sm text-fg-muted">{x.description}</p>}
              <p className="text-xs text-fg-subtle">{t("templateBy", { who: people.nameOf(x.created_by), when: fmt.ago(x.created_at) })}</p>
              <div className="mt-auto flex gap-2 pt-1">
                <Button size="sm" onClick={() => setUsing(x)} disabled={!perms.can("planner.tasks.create")} disabledReason={perms.reason("planner.tasks.create")}>
                  <CalendarPlus aria-hidden className="size-4" />
                  {t("useTemplate")}
                </Button>
                {perms.can("planner.tasks.delete") && (
                  <Button size="sm" variant="ghost" onClick={() => setDeleting(x)}>
                    <Trash2 aria-hidden className="size-4" />
                    {t("delete")}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {using && (
        <TaskFormDialog
          templateId={using.id}
          initial={{ title: using.title, description: using.description, kind: using.kind, priority: using.priority, estimate_hours: using.estimate_hours, recurrence: using.recurrence }}
          onClose={() => setUsing(null)}
        />
      )}
      <ConfirmDialog
        open={!!deleting}
        title={t("deleteTemplateTitle", { title: deleting?.title ?? "" })}
        description={t("deleteTemplateBody")}
        confirmLabel={t("delete")}
        busy={del.isPending}
        error={del.error}
        onCancel={() => setDeleting(null)}
        onConfirm={() =>
          deleting &&
          del.mutate(deleting.id, {
            onSuccess: () => {
              notify({ type: "success", header: t("templateDeleted", { title: deleting.title }) });
              setDeleting(null);
            },
          })
        }
      />
    </Container>
  );
}

function PlanTemplates() {
  const t = usePT();
  const q = useTemplates();
  const perms = usePermissionsFor();
  const base = useCurrentApp()?.basePath ?? "/planner";
  return (
    <Container title={t("planTemplatesTitle")} description={t("planTemplatesHint")} flush>
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <div className="p-5"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div>
      ) : (
        <ul className="grid gap-3 p-4 lg:grid-cols-3">
          {q.data.map((p) => (
            <li key={p.id} className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-4">
              <h3 className="text-sm font-semibold text-fg">{p.title}</h3>
              <p className="text-xs text-fg-muted">{t(`planKind_${p.kind}`)} · {t("templateDays", { count: p.duration_days })}</p>
              <p className="text-sm text-fg-muted">{p.description}</p>
              <ol className="flex flex-col gap-1 border-s-2 border-line ps-3 text-xs text-fg">
                {p.tasks.map((x) => (
                  <li key={x.key} className="flex items-baseline gap-2">
                    <span className="w-12 shrink-0 tabular-nums text-fg-subtle">{t("dayOffset", { day: x.offset_days })}</span>
                    <span className={x.milestone ? "font-medium" : undefined}>{x.title}</span>
                  </li>
                ))}
              </ol>
              {perms.can("planner.plans.create") && (
                <Link to={`${base}/plans?template=${encodeURIComponent(p.id)}`} className={`${buttonClass("secondary", "sm")} mt-auto self-start`}>
                  <CalendarPlus aria-hidden className="size-4" />
                  {t("planFromTemplate")}
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
    </Container>
  );
}

function TaskTemplateDialog({ onClose }: { onClose: () => void }) {
  const t = usePT();
  const notify = useNotify();
  const create = useCreateTaskTemplate();
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<TaskKind>("task");
  const [priority, setPriority] = useState<Priority>("normal");
  const [description, setDescription] = useState("");
  const [hours, setHours] = useState("");
  const [repeat, setRepeat] = useState<"" | IntervalUnit>("");
  const [every, setEvery] = useState("1");
  const [items, setItems] = useState<string[]>([]);
  const [item, setItem] = useState("");
  const [tried, setTried] = useState(false);
  const add = () => item.trim() && (setItems([...items, item.trim()]), setItem(""));
  const submit = () => {
    setTried(true);
    if (!title.trim()) return;
    create.mutate(
      { title: title.trim(), kind, priority, description, checklist: items, estimate_hours: hours ? Number(hours) : 0, recurrence: repeat ? { every: Number(every) || 1, unit: repeat } : null },
      {
        onSuccess: (x) => {
          notify({ type: "success", header: t("templateSaved", { title: x.title }) });
          onClose();
        },
      },
    );
  };
  return (
    <Dialog
      open
      title={t("newTaskTemplate")}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("cancel")}</Button>
          <Button variant="primary" loading={create.isPending} onClick={submit}>{t("save")}</Button>
        </>
      }
    >
      <form noValidate className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => (e.preventDefault(), submit())}>
        <div className="sm:col-span-2">
          <FormField label={t("fieldTitle")} errorText={tried && !title.trim() ? t("errTitle") : null} stretch>
            <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
          </FormField>
        </div>
        <FormField label={t("fieldKind")} stretch>
          <Select value={kind} onChange={(e) => setKind(e.target.value as TaskKind)} options={TASK_KINDS.map((k) => ({ value: k, label: t(`kind_${k}`) }))} />
        </FormField>
        <FormField label={t("fieldPriority")} stretch>
          <Select value={priority} onChange={(e) => setPriority(e.target.value as Priority)} options={PRIORITIES.map((k) => ({ value: k, label: t(`priority_${k}`) }))} />
        </FormField>
        <div className="sm:col-span-2">
          <FormField label={t("fieldDescription")} stretch>
            <Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} />
          </FormField>
        </div>
        <FormField label={t("fieldEstimate")} stretch>
          <Input type="number" min={0} max={1000} step={0.5} value={hours} onChange={(e) => setHours(e.target.value)} />
        </FormField>
        <FormField label={t("fieldRepeat")} stretch>
          <Select value={repeat} onChange={(e) => setRepeat(e.target.value as "" | IntervalUnit)} options={[{ value: "", label: t("repeatNever") }, ...INTERVAL_UNITS.map((u) => ({ value: u, label: t(`repeat_${u}`) }))]} />
        </FormField>
        {repeat && (
          <FormField label={t("fieldEvery")} stretch>
            <Input type="number" min={1} max={365} value={every} onChange={(e) => setEvery(e.target.value)} />
          </FormField>
        )}
        <fieldset className="flex flex-col gap-2 sm:col-span-2">
          <legend className="mb-1 text-sm font-semibold text-fg">{t("checklistTemplate")}</legend>
          {items.map((x, i) => (
            <div key={`${x}-${i}`} className="flex items-center gap-2 text-sm">
              <span className="min-w-0 flex-1 text-fg">{x}</span>
              <IconButton variant="ghost" size="sm" icon={X} label={t("removeItem", { item: x })} onClick={() => setItems(items.filter((_, j) => j !== i))} />
            </div>
          ))}
          <div className="flex gap-2">
            <Input aria-label={t("addChecklistItem")} placeholder={t("addChecklistItem")} value={item} onChange={(e) => setItem(e.target.value)} maxLength={300}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  add();
                }
              }}
            />
            <Button size="sm" disabled={!item.trim()} onClick={add}>
              <Plus aria-hidden className="size-4" />
              {t("add")}
            </Button>
          </div>
        </fieldset>
        {create.isError && <div className="sm:col-span-2"><ErrorState error={create.error} /></div>}
      </form>
    </Dialog>
  );
}

import { useState } from "react";
import { useNotify } from "@openkaldera/app-sdk";
import { Button, Checkbox, Dialog, ErrorState, FormField, Input, Select, Textarea } from "@openkaldera/ui";
import { useCreateTask, usePatchTask, usePlans, useTaskTemplates, type TaskInput } from "../api/client";
import type { Task } from "../api/schemas";
import { INTERVAL_UNITS, PRIORITIES, TASK_KINDS, TASK_STATUSES, type IntervalUnit } from "../model/domain";
import { ChipSelect } from "../shared/ChipSelect";
import { useInfrastructure } from "../shared/infrastructure";
import { usePT } from "../shared/text";
import { usePeople, useStations } from "../shared/usePlanner";

type Draft = Required<Pick<Task, "title" | "description" | "kind" | "status" | "priority" | "assignees" | "stations" | "sites" | "assets" | "plan_id" | "milestone">> & {
  start: string;
  due: string;
  estimate: string;
  repeat: "" | IntervalUnit;
  every: string;
};

function draftOf(t?: Partial<Task>): Draft {
  return {
    title: t?.title ?? "",
    description: t?.description ?? "",
    kind: t?.kind ?? "task",
    status: t?.status ?? "todo",
    priority: t?.priority ?? "normal",
    assignees: t?.assignees ?? [],
    stations: t?.stations ?? [],
    sites: t?.sites ?? [],
    assets: t?.assets ?? [],
    plan_id: t?.plan_id ?? "",
    milestone: t?.milestone ?? false,
    start: t?.start ?? "",
    due: t?.due ?? "",
    estimate: t?.estimate_hours ? String(t.estimate_hours) : "",
    repeat: t?.recurrence?.unit ?? "",
    every: String(t?.recurrence?.every ?? 1),
  };
}

/** The full task editor for the fields set at creation; checklist, links, dependencies and time are on the task's page. */
export function TaskFormDialog({ task, initial, templateId = "", onClose, onCreated }: { task?: Task; initial?: Partial<Task>; templateId?: string; onClose: () => void; onCreated?: (t: Task) => void }) {
  const t = usePT();
  const notify = useNotify();
  const people = usePeople();
  const stations = useStations();
  const plans = usePlans();
  const infra = useInfrastructure();
  const templates = useTaskTemplates();
  const [template, setTemplate] = useState(templateId);
  const create = useCreateTask();
  const patch = usePatchTask();
  const [d, setD] = useState<Draft>(() => draftOf(task ?? initial));
  const [tried, setTried] = useState(false);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));

  const errors = {
    title: !d.title.trim() ? t("errTitle") : null,
    due: d.start && d.due && d.start > d.due ? t("errStartAfterDue") : d.repeat && !d.due ? t("errRepeatNeedsDue") : null,
    estimate: d.estimate && !(Number(d.estimate) >= 0 && Number(d.estimate) <= 1000) ? t("errHours") : null,
    every: d.repeat && !(Number(d.every) >= 1 && Number(d.every) <= 365) ? t("errEvery") : null,
  };
  const valid = Object.values(errors).every((e) => !e);
  const mutation = task ? patch : create;

  const submit = () => {
    setTried(true);
    if (!valid) return;
    const body: TaskInput = {
      title: d.title.trim(), description: d.description, kind: d.kind, priority: d.priority, assignees: d.assignees, stations: d.stations, sites: d.sites, assets: d.assets, plan_id: d.plan_id, milestone: d.milestone,
      start: d.start || null, due: d.due || null, estimate_hours: d.estimate ? Number(d.estimate) : 0, recurrence: d.repeat ? { every: Number(d.every), unit: d.repeat } : null, status: d.status,
    };
    if (task)
      patch.mutate(
        { id: task.id, patch: body },
        {
          onSuccess: () => {
            notify({ type: "success", header: t("taskSaved") });
            onClose();
          },
        },
      );
    else
      create.mutate(template ? { ...body, template_id: template } : body, {
        onSuccess: (x) => {
          notify({ type: "success", header: t("taskCreated", { title: x.title }) });
          onCreated?.(x);
          onClose();
        },
      });
  };

  const openPlans = (plans.data ?? []).filter((p) => p.status !== "done" && p.status !== "cancelled");
  return (
    <Dialog
      open
      title={task ? t("editTaskTitle") : t("newTaskTitle")}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button variant="primary" loading={mutation.isPending} onClick={submit}>
            {task ? t("save") : t("createTask")}
          </Button>
        </>
      }
    >
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="grid gap-4 sm:grid-cols-2"
      >
        {!task && (templates.data ?? []).length > 0 && (
          <div className="sm:col-span-2">
            <FormField label={t("startFromTemplate")} description={t("startFromTemplateHint")} stretch>
              <Select
                value={template}
                onChange={(e) => {
                  setTemplate(e.target.value);
                  const tpl = templates.data?.find((x) => x.id === e.target.value);
                  if (tpl)
                    setD((x) => ({
                      ...x, title: x.title || tpl.title, description: x.description || tpl.description, kind: tpl.kind, priority: tpl.priority,
                      estimate: tpl.estimate_hours ? String(tpl.estimate_hours) : x.estimate, repeat: tpl.recurrence?.unit ?? x.repeat, every: String(tpl.recurrence?.every ?? x.every),
                    }));
                }}
                options={[{ value: "", label: t("noTemplate") }, ...(templates.data ?? []).map((x) => ({ value: x.id, label: x.title }))]}
              />
            </FormField>
          </div>
        )}
        <div className="sm:col-span-2">
          <FormField label={t("fieldTitle")} errorText={tried ? errors.title : null} stretch>
            <Input value={d.title} onChange={(e) => set("title", e.target.value)} maxLength={200} />
          </FormField>
        </div>
        <div className="sm:col-span-2">
          <FormField label={t("fieldDescription")} stretch>
            <Textarea value={d.description} onChange={(e) => set("description", e.target.value)} rows={3} />
          </FormField>
        </div>
        <FormField label={t("fieldKind")} stretch>
          <Select value={d.kind} onChange={(e) => set("kind", e.target.value as Draft["kind"])} options={TASK_KINDS.map((k) => ({ value: k, label: t(`kind_${k}`) }))} />
        </FormField>
        <FormField label={t("fieldPriority")} stretch>
          <Select value={d.priority} onChange={(e) => set("priority", e.target.value as Draft["priority"])} options={PRIORITIES.map((k) => ({ value: k, label: t(`priority_${k}`) }))} />
        </FormField>
        <FormField label={t("fieldStatus")} stretch>
          <Select value={d.status} onChange={(e) => set("status", e.target.value as Draft["status"])} options={TASK_STATUSES.map((k) => ({ value: k, label: t(`status_${k}`) }))} />
        </FormField>
        <FormField label={t("fieldPlan")} stretch>
          <Select value={d.plan_id} onChange={(e) => set("plan_id", e.target.value)} options={[{ value: "", label: t("noPlan") }, ...openPlans.map((p) => ({ value: p.id, label: p.title }))]} />
        </FormField>
        <FormField label={t("fieldStart")} stretch>
          <Input type="date" value={d.start} onChange={(e) => set("start", e.target.value)} />
        </FormField>
        <FormField label={t("fieldDue")} errorText={tried ? errors.due : null} stretch>
          <Input type="date" value={d.due} onChange={(e) => set("due", e.target.value)} />
        </FormField>
        <div className="sm:col-span-2">
          <ChipSelect label={t("fieldAssignees")} addLabel={t("addAssignee")} value={d.assignees} onChange={(v) => set("assignees", v)} options={people.list.map((p) => ({ value: p.email, label: p.display_name }))} />
        </div>
        <div className="sm:col-span-2">
          <ChipSelect label={t("fieldStations")} addLabel={t("addStation")} value={d.stations} onChange={(v) => set("stations", v)} options={stations.codes.map((c) => ({ value: c, label: stations.label(c) }))} />
        </div>
        <div className="sm:col-span-2">
          <ChipSelect label={t("fieldPlaces")} addLabel={t("addPlace")} value={d.sites} onChange={(v) => set("sites", v)} options={infra.places} />
        </div>
        <div className="sm:col-span-2">
          <ChipSelect label={t("fieldEquipmentRefs")} addLabel={t("addEquipment")} value={d.assets} onChange={(v) => set("assets", v)} options={infra.equipment()} />
        </div>
        <FormField label={t("fieldEstimate")} errorText={tried ? errors.estimate : null} stretch>
          <Input type="number" min={0} max={1000} step={0.5} inputMode="decimal" value={d.estimate} onChange={(e) => set("estimate", e.target.value)} />
        </FormField>
        <div className="flex items-end pb-1.5">
          <Checkbox checked={d.milestone} onChange={(v) => set("milestone", v)}>
            {t("fieldMilestone")}
          </Checkbox>
        </div>
        <FormField label={t("fieldRepeat")} stretch>
          <Select value={d.repeat} onChange={(e) => set("repeat", e.target.value as Draft["repeat"])} options={[{ value: "", label: t("repeatNever") }, ...INTERVAL_UNITS.map((u) => ({ value: u, label: t(`repeat_${u}`) }))]} />
        </FormField>
        {d.repeat && (
          <FormField label={t("fieldEvery")} errorText={tried ? errors.every : null} stretch>
            <Input type="number" min={1} max={365} value={d.every} onChange={(e) => set("every", e.target.value)} />
          </FormField>
        )}
        <button type="submit" hidden />
      </form>
      {mutation.isError && (
        <div className="mt-4">
          <ErrorState error={mutation.error} />
        </div>
      )}
    </Dialog>
  );
}

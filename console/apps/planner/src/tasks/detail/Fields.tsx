import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Repeat } from "lucide-react";
import { useCurrentApp } from "@openkaldera/app-sdk";
import { Input, MultiSelect, Select } from "@openkaldera/ui";
import { usePatchTask, usePlans, useSchedules, type TaskInput } from "../../api/client";
import type { Task } from "../../api/schemas";
import { isDay } from "../../model/dates";
import { PRIORITIES, TASK_KINDS, type Priority, type TaskKind } from "../../model/domain";
import { AvatarStack, KindTag, Meter, PersonLabel, PriorityMark } from "../../shared/bits";
import { InfraLinks, useInfrastructure } from "../../shared/infrastructure";
import { TaskLink } from "../../shared/taskActions";
import { fmt, usePT } from "../../shared/text";
import { usePeople, useStations } from "../../shared/usePlanner";

/** Who, when, where and how urgent, each changed where it stands; the form is for the rest. */
export function Fields({ task, parent, canEdit }: { task: Task; parent?: Task; canEdit: boolean }) {
  const t = usePT();
  const people = usePeople();
  const stations = useStations();
  const infra = useInfrastructure();
  const plans = usePlans();
  const schedules = useSchedules();
  const patch = usePatchTask();
  const base = useCurrentApp()?.basePath ?? "/planner";
  const save = (p: TaskInput) => patch.mutate({ id: task.id, patch: p });
  const plan = plans.data?.find((p) => p.id === task.plan_id);
  const schedule = schedules.data?.find((s) => s.id === task.schedule_id);
  const others = [...task.sites.map(infra.site), ...task.assets.map(infra.asset)];
  return (
    <dl className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2 text-sm [&_dt]:text-fg-muted">
      <dt>{t("fieldAssignees")}</dt>
      <dd>
        {canEdit ? (
          <MultiSelect label={t("fieldAssignees")} empty={t("unassigned")} options={people.list.map((p) => ({ value: p.email, label: p.display_name }))} value={task.assignees} onChange={(assignees) => save({ assignees })} />
        ) : task.assignees.length ? (
          <span className="flex flex-col gap-1">{task.assignees.map((a) => <PersonLabel key={a} email={a} />)}</span>
        ) : (
          t("unassigned")
        )}
      </dd>
      <dt>{t("fieldDue")}</dt>
      <dd>{canEdit ? <DayInput label={t("fieldDue")} value={task.due} onSave={(due) => save({ due })} /> : task.due ? fmt.dayYear(task.due) : "—"}</dd>
      <dt>{t("fieldStart")}</dt>
      <dd>{canEdit ? <DayInput label={t("fieldStart")} value={task.start} onSave={(start) => save({ start })} /> : task.start ? fmt.dayYear(task.start) : "—"}</dd>
      <dt>{t("fieldPriority")}</dt>
      <dd>
        {canEdit ? (
          <Select aria-label={t("fieldPriority")} value={task.priority} options={PRIORITIES.map((p) => ({ value: p, label: t(`priority_${p}`) }))} onChange={(e) => save({ priority: e.target.value as Priority })} />
        ) : (
          <PriorityMark priority={task.priority} withText />
        )}
      </dd>
      <dt>{t("fieldKind")}</dt>
      <dd>
        {canEdit ? (
          <Select aria-label={t("fieldKind")} value={task.kind} options={TASK_KINDS.map((k) => ({ value: k, label: t(`kind_${k}`) }))} onChange={(e) => save({ kind: e.target.value as TaskKind })} />
        ) : (
          <KindTag kind={task.kind} />
        )}
      </dd>
      <dt>{t("fieldStations")}</dt>
      <dd className="flex flex-col gap-1">
        {canEdit && <MultiSelect label={t("fieldStations")} empty={t("noStation")} options={stations.codes.map((c) => ({ value: c, label: stations.label(c) }))} value={task.stations} onChange={(v) => save({ stations: v })} />}
        {(task.stations.length > 0 || others.length > 0) && <InfraLinks refs={[...task.stations.map(infra.station), ...others]} />}
        {!canEdit && task.stations.length + others.length === 0 && "—"}
      </dd>
      <dt>{t("fieldPlan")}</dt>
      <dd>{plan ? <Link to={`${base}/plans/${encodeURIComponent(plan.id)}`} className="text-link hover:underline">{plan.title}</Link> : "—"}</dd>
      {parent && (
        <>
          <dt>{t("parentTask")}</dt>
          <dd><TaskLink id={parent.id} className="text-link hover:underline">{parent.title}</TaskLink></dd>
        </>
      )}
      {schedule && (
        <>
          <dt>{t("fieldSchedule")}</dt>
          <dd><Link to={`${base}/maintenance/${encodeURIComponent(schedule.id)}`} className="text-link hover:underline">{t("scheduleAt", { title: schedule.title, station: schedule.station || infra.site(schedule.site_id).label })}</Link></dd>
        </>
      )}
      {task.recurrence && (
        <>
          <dt>{t("fieldRepeat")}</dt>
          <dd className="inline-flex items-center gap-1.5">
            <Repeat aria-hidden className="size-3.5" />
            {t("repeatEvery", { count: task.recurrence.every, unit: t(`unit_${task.recurrence.unit}`, { count: task.recurrence.every }) })}
          </dd>
        </>
      )}
      <dt>{t("effort")}</dt>
      <dd className="flex flex-col gap-1">
        <span className="tabular-nums">{t("effortValue", { logged: fmt.hours(task.logged_hours), estimate: fmt.hours(task.estimate_hours) })}</span>
        {task.estimate_hours > 0 && <Meter value={task.logged_hours / task.estimate_hours} tone={task.logged_hours > task.estimate_hours ? "warn" : "info"} label={t("effort")} />}
      </dd>
      <dt>{t("watchers")}</dt>
      <dd>{task.watchers.length ? <AvatarStack emails={task.watchers} max={6} size="xs" /> : "—"}</dd>
      <dt>{t("created")}</dt>
      <dd className="text-fg-muted">{t("createdBy", { who: people.nameOf(task.created_by), when: fmt.ago(task.created_at) })}</dd>
      {patch.isError && <dd role="alert" className="col-span-2 text-bad">{t("changeFailed")}: {patch.error.message}</dd>}
    </dl>
  );
}

/** A date saved once it is a whole one: typing a year passes through years like 0002. */
function DayInput({ label, value, onSave }: { label: string; value: string | null; onSave: (d: string | null) => void }) {
  const [text, setText] = useState(value ?? "");
  useEffect(() => setText(value ?? ""), [value]);
  return (
    <Input
      type="date"
      aria-label={label}
      value={text}
      onChange={(e) => {
        const v = e.target.value;
        setText(v);
        if (isDay(v) && v >= "2000" && v !== value) onSave(v);
      }}
      onBlur={() => !text && value && onSave(null)}
    />
  );
}

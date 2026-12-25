import { useState } from "react";
import { Plus, X } from "lucide-react";
import { useNotify } from "@openkaldera/app-sdk";
import { Button, Checkbox, Dialog, ErrorState, FormField, IconButton, Input, Select, Textarea } from "@openkaldera/ui";
import { useCreateSchedule, useMarkDone, usePatchSchedule } from "../api/client";
import type { Schedule } from "../api/schemas";
import { INTERVAL_UNITS, WORK_TYPES, type IntervalUnit, type WorkType } from "../model/domain";
import { placeKey, useInfrastructure } from "../shared/infrastructure";
import { usePT } from "../shared/text";
import { usePeople, useStations, useToday } from "../shared/usePlanner";

/** Records a visit: when, what was found, and each checklist item as passed or not. */
export function MarkDoneDialog({ schedule, onClose }: { schedule: Schedule; onClose: () => void }) {
  const t = usePT();
  const todayDay = useToday();
  const notify = useNotify();
  const done = useMarkDone();
  const infra = useInfrastructure();
  const where = infra.place(placeKey(schedule)).short;
  const inRegistry = !!(schedule.site_id || schedule.asset_id);
  const [record, setRecord] = useState(true);
  const [day, setDay] = useState(todayDay);
  const [notes, setNotes] = useState("");
  const [results, setResults] = useState(schedule.checklist.map((text) => ({ text, ok: true })));
  const tooEarly = !!schedule.last_done && day < schedule.last_done;
  const valid = !!day && day <= todayDay && !tooEarly;
  return (
    <Dialog
      open
      title={t("markDoneTitle", { title: schedule.title, station: where })}
      description={schedule.open_task_id ? t("markDoneClosesTask") : undefined}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("cancel")}</Button>
          <Button
            variant="primary"
            loading={done.isPending}
            disabled={!valid}
            onClick={() =>
              done.mutate(
                { id: schedule.id, day, notes: notes.trim(), results, record_in_registry: inRegistry && record },
                {
                  onSuccess: (after) => {
                    const st = after.log[0]?.registry_status ?? "skipped";
                    notify({
                      type: st === "forbidden" || st === "unavailable" || st === "failed" ? "warning" : "success",
                      header: t("visitRecorded", { title: schedule.title, station: where }),
                      content: st === "skipped" ? undefined : t(`registryHint_${st}`),
                    });
                    onClose();
                  },
                },
              )
            }
          >
            {t("recordVisit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <FormField label={t("visitDay")} errorText={tooEarly ? t("errVisitBeforeLast") : day > todayDay ? t("errFuture") : null} stretch>
          <Input type="date" max={todayDay} value={day} onChange={(e) => setDay(e.target.value)} />
        </FormField>
        {results.length > 0 && (
          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1 text-sm font-semibold text-fg">{t("checklistResults")}</legend>
            {results.map((r, i) => (
              <Checkbox key={r.text} checked={r.ok} onChange={(ok) => setResults(results.map((x, j) => (j === i ? { ...x, ok } : x)))}>
                {r.text}
              </Checkbox>
            ))}
            <p className="text-xs text-fg-muted">{t("checklistResultsHint")}</p>
          </fieldset>
        )}
        <FormField label={t("visitNotes")} stretch>
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} maxLength={4000} />
        </FormField>
        {inRegistry && (
          <div className="flex flex-col gap-1">
            <Checkbox checked={record} onChange={setRecord}>
              {t("registryRecord", { target: schedule.asset_id ? infra.asset(schedule.asset_id).label : infra.place(placeKey(schedule)).label })}
            </Checkbox>
            <p className="ps-6 text-xs text-fg-muted">{t("registryRecordHint")}</p>
          </div>
        )}
        {done.isError && <ErrorState error={done.error} />}
      </div>
    </Dialog>
  );
}

export function ScheduleDialog({ schedule, station, onClose }: { schedule?: Schedule; station?: string; onClose: () => void }) {
  const t = usePT();
  const todayDay = useToday();
  const people = usePeople();
  const stations = useStations();
  const infra = useInfrastructure();
  const notify = useNotify();
  const create = useCreateSchedule();
  const patch = usePatchSchedule();
  const m = schedule ? patch : create;
  // A place is a registry site id, or "st:<code>" for a station the registry does not list (it cannot be reached).
  const initialPlace = schedule ? schedule.site_id || `st:${schedule.station}` : station ? infra.siteOfStation(station) || `st:${station}` : "";
  const [st, setSt] = useState(initialPlace);
  const [asset, setAsset] = useState(schedule?.asset_id ?? "");
  const [autoOpen, setAutoOpen] = useState(String(schedule?.auto_open_days ?? 0));
  const [workType, setWorkType] = useState<WorkType>(schedule?.work_type ?? "inspection");
  const [title, setTitle] = useState(schedule?.title ?? "");
  const [every, setEvery] = useState(String(schedule?.every ?? 1));
  const [unit, setUnit] = useState<IntervalUnit>(schedule?.unit ?? "month");
  const [assignee, setAssignee] = useState(schedule?.default_assignee ?? "");
  const [hours, setHours] = useState(String(schedule?.estimate_hours ?? ""));
  const [last, setLast] = useState(schedule?.last_done ?? "");
  const [items, setItems] = useState<string[]>(schedule?.checklist ?? []);
  const [item, setItem] = useState("");
  const [tried, setTried] = useState(false);
  const errors = {
    title: !title.trim() ? t("errTitle") : null,
    every: !(Number(every) >= 1 && Number(every) <= 365) ? t("errEvery") : null,
    last: last && last > todayDay ? t("errFuture") : null,
    station: !st ? t("errStation") : null,
    autoOpen: !(Number(autoOpen) >= 0 && Number(autoOpen) <= 90) ? t("errAutoOpen") : null,
  };
  const placeOptions = infra.ready
    ? infra.allPlaces.map((p) => ({ value: p.value, label: p.label }))
    : stations.codes.map((c) => ({ value: `st:${c}`, label: stations.label(c) }));
  const where = st.startsWith("st:") ? { station: st.slice(3), site_id: "" } : { site_id: st, station: "" };
  const equipment = st && !st.startsWith("st:") ? infra.equipment(st) : [];
  const valid = Object.values(errors).every((e) => !e);
  const submit = () => {
    setTried(true);
    if (!valid) return;
    const place = where.station ? { station: where.station } : { site_id: where.site_id };
    const body = {
      ...place, asset_id: asset, title: title.trim(), every: Number(every), unit, default_assignee: assignee, estimate_hours: hours ? Number(hours) : 0, checklist: items,
      auto_open_days: Number(autoOpen) || 0, work_type: workType, ...(schedule ? {} : { last_done: last || null }),
    };
    const done = () => {
      notify({ type: "success", header: schedule ? t("scheduleSaved") : t("scheduleCreated", { title: title.trim(), station: where.station || infra.place(where.site_id).short }) });
      onClose();
    };
    if (schedule) patch.mutate({ id: schedule.id, patch: { ...body, last_done: last || null } }, { onSuccess: done });
    else create.mutate(body, { onSuccess: done });
  };
  return (
    <Dialog
      open
      title={schedule ? t("editScheduleTitle") : t("newScheduleTitle")}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("cancel")}</Button>
          <Button variant="primary" loading={m.isPending} onClick={submit}>{schedule ? t("save") : t("createSchedule")}</Button>
        </>
      }
    >
      <form
        noValidate
        className="grid gap-4 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <FormField label={t("schedulePlace")} errorText={tried ? errors.station : null} stretch>
          <Select
            value={st}
            onChange={(e) => {
              setSt(e.target.value);
              setAsset("");
            }}
            options={[{ value: "", label: t("pickPlace"), disabled: true }, ...placeOptions]}
          />
        </FormField>
        <FormField label={t("scheduleEquipment")} description={t("scheduleEquipmentHint")} stretch>
          <Select value={asset} onChange={(e) => setAsset(e.target.value)} disabled={equipment.length === 0} options={[{ value: "", label: t("wholePlace") }, ...equipment]} />
        </FormField>
        <FormField label={t("fieldTitle")} errorText={tried ? errors.title : null} stretch>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
        </FormField>
        <FormField label={t("fieldEvery")} errorText={tried ? errors.every : null} stretch>
          <Input type="number" min={1} max={365} value={every} onChange={(e) => setEvery(e.target.value)} />
        </FormField>
        <FormField label={t("intervalUnit")} stretch>
          <Select value={unit} onChange={(e) => setUnit(e.target.value as IntervalUnit)} options={INTERVAL_UNITS.map((u) => ({ value: u, label: t(`unitPlural_${u}`) }))} />
        </FormField>
        <FormField label={t("defaultAssignee")} stretch>
          <Select value={assignee} onChange={(e) => setAssignee(e.target.value)} options={[{ value: "", label: t("unassigned") }, ...people.list.map((p) => ({ value: p.email, label: p.display_name }))]} />
        </FormField>
        <FormField label={t("fieldEstimate")} stretch>
          <Input type="number" min={0} max={1000} step={0.5} value={hours} onChange={(e) => setHours(e.target.value)} />
        </FormField>
        <FormField label={t("workType")} description={t("workTypeHint")} stretch>
          <Select value={workType} onChange={(e) => setWorkType(e.target.value as WorkType)} options={WORK_TYPES.map((w) => ({ value: w, label: t(`workType_${w}`) }))} />
        </FormField>
        <FormField label={t("autoOpen")} description={t("autoOpenHint")} errorText={tried ? errors.autoOpen : null} stretch>
          <Input type="number" min={0} max={90} value={autoOpen} onChange={(e) => setAutoOpen(e.target.value)} />
        </FormField>
        <FormField label={t("lastDone")} description={t("lastDoneHint")} errorText={tried ? errors.last : null} stretch>
          <Input type="date" max={todayDay} value={last} onChange={(e) => setLast(e.target.value)} />
        </FormField>
        <fieldset className="flex flex-col gap-2 sm:col-span-2">
          <legend className="mb-1 text-sm font-semibold text-fg">{t("checklistTemplate")}</legend>
          {items.map((x, i) => (
            <div key={`${x}-${i}`} className="flex items-center gap-2 text-sm">
              <span className="min-w-0 flex-1 text-fg">{x}</span>
              <IconButton variant="ghost" size="sm" icon={X} label={t("removeItem", { item: x })} onClick={() => setItems(items.filter((_, j) => j !== i))} />
            </div>
          ))}
          <div className="flex gap-2">
            <Input aria-label={t("addChecklistItem")} placeholder={t("addChecklistItem")} value={item} onChange={(e) => setItem(e.target.value)} maxLength={300} onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                if (item.trim()) (setItems([...items, item.trim()]), setItem(""));
              }
            }} />
            <Button size="sm" disabled={!item.trim()} onClick={() => (setItems([...items, item.trim()]), setItem(""))}>
              <Plus aria-hidden className="size-4" />
              {t("add")}
            </Button>
          </div>
        </fieldset>
        {m.isError && <div className="sm:col-span-2"><ErrorState error={m.error} /></div>}
      </form>
    </Dialog>
  );
}

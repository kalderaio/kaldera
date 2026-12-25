import { useState } from "react";
import { useNotify } from "@kalderaio/app-sdk";
import { Checkbox, Field, Input, Select, Textarea } from "@kalderaio/ui";
import { useCreateEvent, usePatchEvent } from "../api/client";
import { EVENT_KINDS, type DeformationEvent, type EventKind } from "../api/schemas";
import { FormDialog } from "../shared/FormDialog";
import { useDT } from "../shared/frame";
import { KIND_KEY } from "./kinds";

/** Kinds that usually move a monument or its antenna, so a fit should estimate an offset. */
const STEP_BY_DEFAULT: EventKind[] = ["antenna_change", "earthquake"];

const local = (t: number) => {
  const d = new Date(t);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

/** Creates an event, or edits one. Opened from the events page and from a chart (prefilled with the day and station). */
export function EventDialog({ open, onClose, event, initial, stations }: { open: boolean; onClose: () => void; event?: DeformationEvent | null; initial?: { at?: number; stations?: string[] }; stations: string[] }) {
  const t = useDT();
  const notify = useNotify();
  const create = useCreateEvent();
  const patch = usePatchEvent();
  const [kind, setKind] = useState<EventKind>(event?.kind ?? "antenna_change");
  const [at, setAt] = useState(local(event ? Date.parse(event.at) : (initial?.at ?? Date.now())));
  const [title, setTitle] = useState(event?.title ?? "");
  const [notes, setNotes] = useState(event?.notes ?? "");
  const [chosen, setChosen] = useState<string[]>(event?.stations ?? initial?.stations ?? []);
  const [step, setStep] = useState(event?.step ?? true);
  const [touched, setTouched] = useState(false);
  const mut = event ? patch : create;
  const titleError = touched && !title.trim() ? t("errTitle") : null;
  const atMs = Date.parse(at);
  const atError = touched && (!Number.isFinite(atMs) || atMs > Date.now() + 3_600_000) ? t("errFuture") : null;

  const submit = () => {
    setTouched(true);
    if (!title.trim() || !Number.isFinite(atMs) || atMs > Date.now() + 3_600_000) return;
    const body = { kind, at: new Date(atMs).toISOString(), title: title.trim(), notes, stations: chosen, step };
    const done = () => {
      notify({ type: "success", header: t(event ? "eventSaved" : "eventAdded", { title: body.title }) });
      onClose();
    };
    if (event) patch.mutate({ id: event.id, patch: body }, { onSuccess: done });
    else create.mutate(body, { onSuccess: done });
  };

  return (
    <FormDialog open={open} title={t(event ? "editEvent" : "addEvent")} description={t("eventDialogHelp")} submitLabel={t(event ? "save" : "addEvent")} pending={mut.isPending} error={mut.error} onClose={onClose} onSubmit={submit}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t("eventKind")}>
          <Select
            options={EVENT_KINDS.map((k) => ({ value: k, label: t(KIND_KEY[k]) }))}
            value={kind}
            onChange={(e) => {
              const k = e.target.value as EventKind;
              setKind(k);
              if (!event) setStep(STEP_BY_DEFAULT.includes(k));
            }}
          />
        </Field>
        <Field label={t("eventAt")} hint={t("eventAtHint")} error={atError}>
          <Input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} invalid={!!atError} />
        </Field>
      </div>
      <Field label={t("eventTitle")} error={titleError}>
        <Input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} invalid={!!titleError} />
      </Field>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-xs font-medium text-fg">{t("eventStations")}</legend>
        <p className="text-xs text-fg-muted">{t("eventStationsHint")}</p>
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {stations.map((s) => (
            <Checkbox key={s} checked={chosen.includes(s)} onChange={(v) => setChosen((c) => (v ? [...c, s] : c.filter((x) => x !== s)))}>
              {s}
            </Checkbox>
          ))}
        </div>
      </fieldset>
      <Checkbox checked={step} onChange={setStep}>
        {t("eventStep")}
      </Checkbox>
      <p className="-mt-2 text-xs text-fg-muted">{t("eventStepHint")}</p>
      <Field label={t("eventNotes")}>
        <Textarea rows={3} value={notes} maxLength={2000} onChange={(e) => setNotes(e.target.value)} />
      </Field>
    </FormDialog>
  );
}

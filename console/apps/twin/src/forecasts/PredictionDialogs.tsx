import { useEffect, useId, useState } from "react";
import { useNotify } from "@openkaldera/app-sdk";
import { Button, Dialog, ErrorState, Field, Input, Select, Textarea } from "@openkaldera/ui";
import { useCreatePlannerTask, useDismissPrediction } from "../api/client";
import type { Forecast, Prediction } from "../api/schemas";
import { useTT } from "../shared/condition";
import { forecastSummary } from "../shared/ForecastChart";
import { useBase } from "../shared/links";
import { suggestedChecklist, suggestedTitle } from "../shared/tasks";

const PRIORITIES = ["low", "normal", "high", "urgent"] as const;
const PRIORITY_KEY = { low: "prioLow", normal: "prioNormal", high: "prioHigh", urgent: "prioUrgent" } as const;

/** Opens the suggested work as a Planner task, filled in from the prediction; every field can be changed first. */
export function CreateTaskDialog({ prediction, forecast, where, onClose }: { prediction: Prediction | null; forecast: Forecast | undefined; where: string; onClose: () => void }) {
  const t = useTT();
  const notify = useNotify();
  const create = useCreatePlannerTask();
  const base = useBase();
  const formId = useId();
  const [title, setTitle] = useState("");
  const [priority, setPriority] = useState<string>("normal");
  const [due, setDue] = useState("");
  const [description, setDescription] = useState("");
  useEffect(() => {
    if (!prediction) return;
    setTitle(suggestedTitle(t, prediction, where));
    setPriority(prediction.suggested.priority);
    setDue(prediction.due.slice(0, 10));
    setDescription(forecast ? forecastSummary(t, forecast, where) : "");
    create.reset();
  }, [prediction?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!prediction) return null;
  const invalid = !title.trim() ? t("taskTitleRequired") : !due ? t("taskDueRequired") : null;
  const submit = () => {
    if (invalid) return;
    create.mutate(
      { prediction, title: title.trim(), priority, due, description, checklist: suggestedChecklist(t, prediction), link: `${window.location.origin}${base}/forecasts?prediction=${encodeURIComponent(prediction.id)}`, linkTitle: t("taskLinkTitle") },
      {
        onSuccess: () => {
          notify({ type: "success", header: t("taskCreated"), content: title.trim() });
          onClose();
        },
      },
    );
  };
  return (
    <Dialog
      open
      title={t("taskDialogTitle")}
      description={t("taskDialogDescription")}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("cancel")}</Button>
          <Button variant="primary" type="submit" form={formId} loading={create.isPending} disabled={!!invalid} disabledReason={invalid ?? undefined}>
            {t("taskCreate")}
          </Button>
        </>
      }
    >
      <form id={formId} className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <Field label={t("taskTitle")} error={!title.trim() ? t("taskTitleRequired") : null}>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t("taskPriority")}>
            <Select value={priority} onChange={(e) => setPriority(e.target.value)} options={PRIORITIES.map((p) => ({ value: p, label: t(PRIORITY_KEY[p]) }))} />
          </Field>
          <Field label={t("taskDue")} hint={t("taskDueHint")}>
            <Input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
          </Field>
        </div>
        <Field label={t("taskDescription")}>
          <Textarea rows={4} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <div className="rounded-lg bg-surface-2 px-3 py-2 text-xs text-fg-muted">
          <div className="mb-1 font-semibold text-fg">{t("taskChecklist")}</div>
          <ul className="list-disc ps-4">
            {suggestedChecklist(t, prediction).map((c) => <li key={c}>{c}</li>)}
          </ul>
        </div>
        {create.isError && <ErrorState error={create.error} />}
      </form>
    </Dialog>
  );
}

/** Dismissing asks why, so the next person sees the reasoning; a dismissed prediction can be restored. */
export function DismissDialog({ prediction, onClose }: { prediction: Prediction | null; onClose: () => void }) {
  const t = useTT();
  const notify = useNotify();
  const dismiss = useDismissPrediction();
  const formId = useId();
  const [reason, setReason] = useState("");
  useEffect(() => {
    setReason("");
    dismiss.reset();
  }, [prediction?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!prediction) return null;
  const empty = !reason.trim();
  return (
    <Dialog
      open
      size="sm"
      title={t("dismissTitle")}
      description={t("dismissDescription")}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("cancel")}</Button>
          <Button variant="primary" type="submit" form={formId} loading={dismiss.isPending} disabled={empty} disabledReason={empty ? t("dismissReasonRequired") : undefined}>
            {t("dismiss")}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (empty) return;
          dismiss.mutate({ id: prediction.id, reason: reason.trim() }, { onSuccess: () => { notify({ type: "success", header: t("dismissed") }); onClose(); } });
        }}
      >
        <Field label={t("dismissReason")} hint={t("dismissReasonHint")}>
          <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
        </Field>
        {dismiss.isError && <ErrorState error={dismiss.error} />}
      </form>
    </Dialog>
  );
}

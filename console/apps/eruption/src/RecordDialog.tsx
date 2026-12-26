import { useState, type FormEvent } from "react";
import { zoneName } from "@openkaldera/app-sdk";
import { ApiError, type ActivityAlert } from "@openkaldera/sdk";
import { Button, Dialog, FormField, Input, Textarea } from "@openkaldera/ui";
import { useChangeRecord, type Eruption, type RecordChange } from "./api";
import { fromInput, toInput } from "./model";
import { useET } from "./shared";

export type DialogState = { mode: "declare"; alert?: ActivityAlert } | { mode: "end" | "correct" | "withdraw"; eruption: Eruption };

const TITLE = { declare: "declareTitle", end: "endTitle", correct: "correctTitle", withdraw: "withdrawTitle" } as const;
const BODY = { declare: "declareBody", end: "endBody", correct: "correctBody", withdraw: "withdrawBody" } as const;
const SUBMIT = { declare: "declare", end: "end", correct: "save", withdraw: "withdrawTitle" } as const;

/** Declares, ends, corrects or takes back an eruption. Mount it anew for each opening, so it starts from the record as it is. */
export function RecordDialog({ state, volcano, name, tz: shown, onClose }: { state: DialogState; volcano: string; name: string; tz: string; onClose: () => void }) {
  const t = useET();
  // As it was when the dialog opened: a later change would shift what was typed.
  const [tz] = useState(shown);
  const change = useChangeRecord(volcano);
  const { mode } = state;
  const old = state.mode === "declare" ? null : state.eruption;
  const alert = state.mode === "declare" ? state.alert : undefined;
  const nowIso = new Date().toISOString();
  const [began, setBegan] = useState(() => toInput(old?.began_at ?? alert?.started_at ?? nowIso, tz));
  const [ended, setEnded] = useState(() => (mode === "end" ? toInput(nowIso, tz) : old?.ended_at ? toInput(old.ended_at, tz) : ""));
  const [note, setNote] = useState(old?.note ?? "");
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);

  // A time left as it was keeps its seconds, which the field does not show.
  const exact = (v: string, was: string | null | undefined) => (was && toInput(was, tz) === v ? was : fromInput(v, tz));
  const from = exact(began, old?.began_at ?? alert?.started_at);
  const to = ended ? exact(ended, old?.ended_at) : null;
  const future = (iso: string | null) => !!iso && Date.parse(iso) > Date.now() + 60_000;
  const beganError = !from ? t("needTime") : future(from) ? t("inFuture") : null;
  const endedError = mode === "end" && !to ? t("needTime") : future(to) ? t("inFuture") : from && to && Date.parse(to) <= Date.parse(from) ? t("endBeforeBegin") : null;
  const reasonError = reason.trim() ? null : t("needReason");
  const valid = mode === "withdraw" ? !reasonError : !beganError && !endedError;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!valid || change.isPending) return;
    const period = { began_at: from!, ended_at: to, note };
    const c: RecordChange = !old ? { do: "declare", period, alertId: alert?.id } : mode === "withdraw" ? { do: "withdraw", eruption: old, reason } : { do: "update", eruption: old, period };
    change.mutate(c, { onSuccess: onClose });
  };
  const err = change.error;
  const failed = !err ? null : err instanceof ApiError && err.status === 412 ? t("changedMeanwhile") : err instanceof ApiError && err.status === 409 ? t("alreadyDeclared") : err.message;
  const id = "eruption-record-form";
  return (
    <Dialog
      open
      title={t(TITLE[mode], { name })}
      description={t(BODY[mode])}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t("cancel")}</Button>
          <Button type="submit" form={id} variant={mode === "withdraw" ? "destructive" : "primary"} loading={change.isPending}>{t(SUBMIT[mode])}</Button>
        </>
      }
    >
      <form id={id} noValidate onSubmit={submit} className="flex flex-col gap-4">
        {mode === "withdraw" ? (
          <FormField label={t("reason")} errorText={tried ? reasonError : null}>
            <Textarea rows={3} maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} />
          </FormField>
        ) : (
          <>
            {mode !== "end" && (
              <FormField label={t("beganAt")} constraintText={t("zoneHint", { zone: zoneName(tz) })} errorText={tried ? beganError : null}>
                <Input type="datetime-local" value={began} onChange={(e) => setBegan(e.target.value)} />
              </FormField>
            )}
            {mode !== "declare" && (
              <FormField label={t("endedAt")} constraintText={mode === "correct" ? `${t("endedHint")} ${t("zoneHint", { zone: zoneName(tz) })}` : t("zoneHint", { zone: zoneName(tz) })} errorText={tried ? endedError : null}>
                <Input type="datetime-local" value={ended} onChange={(e) => setEnded(e.target.value)} />
              </FormField>
            )}
            <FormField label={t("note")} constraintText={t("noteHint")}>
              <Textarea rows={3} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
            </FormField>
          </>
        )}
        {failed && <p role="alert" className="text-sm font-medium text-bad">{failed}</p>}
      </form>
    </Dialog>
  );
}

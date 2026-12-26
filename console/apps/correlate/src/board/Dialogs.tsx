import { zoneLabel } from "@openkaldera/app-sdk";
import { useId, useState } from "react";
import { Button, Checkbox, Dialog, ErrorState, FormField, Input, SegmentedControl, Textarea } from "@openkaldera/ui";
import { dayStart, offsetAt } from "../model/grid";
import { MAX_DAYS } from "../model/spec";
import { useCT } from "../text";

const DAY = 86_400;
export const dayInput = (t: number, zone: string) => new Date((t + offsetAt(t, zone)) * 1000).toISOString().slice(0, 10);
/** Midnight in the zone at the start of a day written YYYY-MM-DD. */
export const dayTime = (day: string, zone: string) => {
  const utc = Date.parse(`${day}T12:00:00Z`) / 1000;
  return dayStart(utc - offsetAt(utc, zone), zone);
};

export function DatesDialog({ from, to, zone, now, onApply, onClose }: { from: number; to: number; zone: string; now: number; onApply: (from: number, to: number) => void; onClose: () => void }) {
  const t = useCT();
  const [a, setA] = useState(dayInput(from, zone));
  const [b, setB] = useState(dayInput(to - 1, zone));
  const today = dayInput(now, zone);
  const start = a ? dayTime(a, zone) : NaN;
  const end = b ? dayStart(dayTime(b, zone) + 1.5 * DAY, zone) : NaN;
  const error = !(start < end) || start > now ? t("datesOrder") : end - start > (MAX_DAYS + 0.1) * DAY ? t("datesLong", { n: MAX_DAYS }) : null;
  return (
    <Dialog
      open size="sm" title={t("dates")} onClose={onClose}
      footer={<><Button variant="ghost" onClick={onClose}>{t("cancel")}</Button><Button variant="primary" disabled={!!error} disabledReason={error ?? undefined} onClick={() => onApply(start, end)}>{t("apply")}</Button></>}
    >
      <div className="flex flex-col gap-3">
        <FormField label={`${t("from")} (${zoneLabel(zone)})`}><Input type="date" max={today} value={a} onChange={(e) => setA(e.target.value)} /></FormField>
        <FormField label={`${t("to")} (${zoneLabel(zone)})`} errorText={error}><Input type="date" max={today} value={b} onChange={(e) => setB(e.target.value)} /></FormField>
      </div>
    </Dialog>
  );
}

export function CompareDialog({ from, zone, onApply, onClose }: { from: number; zone: string; onApply: (from: number) => void; onClose: () => void }) {
  const t = useCT();
  const [day, setDay] = useState("");
  const time = day ? dayTime(day, zone) : NaN;
  const ok = time < from;
  return (
    <Dialog
      open size="sm" title={t("compareTitle")} description={t("compareBody")} onClose={onClose}
      footer={<><Button variant="ghost" onClick={onClose}>{t("cancel")}</Button><Button variant="primary" disabled={!ok} onClick={() => onApply(time)}>{t("apply")}</Button></>}
    >
      <FormField label={`${t("compareFrom")} (${zoneLabel(zone)})`}><Input type="date" max={dayInput(from - DAY, zone)} value={day} onChange={(e) => setDay(e.target.value)} /></FormField>
    </Dialog>
  );
}

export function NoteDialog({ span, text: first, onKeep, onClose }: { span: string; text: string; onKeep: (text: string) => void; onClose: () => void }) {
  const t = useCT();
  const [text, setText] = useState(first);
  return (
    <Dialog
      open size="sm" title={t("noteTitle")} description={span} onClose={onClose}
      footer={<><Button variant="ghost" onClick={onClose}>{t("cancel")}</Button><Button variant="primary" disabled={!text.trim()} onClick={() => onKeep(text.trim())}>{t("noteSave")}</Button></>}
    >
      <FormField label={t("noteText")}><Textarea value={text} maxLength={1000} onChange={(e) => setText(e.target.value)} /></FormField>
    </Dialog>
  );
}
export type SaveInput = { kind: "board" | "template"; title: string; description: string; shared: boolean };

export function SaveDialog({ start, busy, error, onSave, onClose }: { start: SaveInput; busy: boolean; error: unknown; onSave: (x: SaveInput) => void; onClose: () => void }) {
  const t = useCT();
  const id = useId();
  const [x, setX] = useState(start);
  const [tried, setTried] = useState(false);
  const missing = !x.title.trim();
  const save = () => {
    setTried(true);
    if (!missing) onSave({ ...x, title: x.title.trim(), description: x.description.trim() });
  };
  return (
    <Dialog
      open title={t("saveTitle")} onClose={onClose}
      footer={<><Button variant="ghost" onClick={onClose}>{t("cancel")}</Button><Button variant="primary" loading={busy} type="submit" form={id}>{t("save")}</Button></>}
    >
      <form
        id={id} noValidate className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <div className="flex flex-col gap-1">
          <span className="text-sm font-semibold text-fg">{t("saveKind")}</span>
          <SegmentedControl label={t("saveKind")} value={x.kind} onChange={(kind) => setX({ ...x, kind })} options={[{ value: "board", label: t("kind_board") }, { value: "template", label: t("kind_template") }]} />
          <span className="text-xs text-fg-muted">{t(`kindHint_${x.kind}`)}</span>
        </div>
        <FormField label={t("title")} errorText={tried && missing ? t("titleNeeded") : null}><Input value={x.title} maxLength={200} onChange={(e) => setX({ ...x, title: e.target.value })} /></FormField>
        <FormField label={t("description")}><Textarea value={x.description} maxLength={1000} onChange={(e) => setX({ ...x, description: e.target.value })} /></FormField>
        <div>
          <Checkbox checked={x.shared} onChange={(shared) => setX({ ...x, shared })}>{t("share")}</Checkbox>
          <p className="ps-6 text-xs text-fg-muted">{t("shareHint")}</p>
        </div>
        {!!error && <ErrorState error={error} />}
      </form>
    </Dialog>
  );
}

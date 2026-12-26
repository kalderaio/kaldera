import { useState } from "react";
import { Camera, ImageOff, X } from "lucide-react";
import { useNotify } from "@openkaldera/app-sdk";
import { mediaUrl, useMediaNear, useMediaObjectUrl } from "@openkaldera/sdk";
import { Button, Checkbox, Dialog, errorSummary, FormField, Input, Select, Textarea } from "@openkaldera/ui";
import { useSaveObservation } from "../api/hooks";
import { useCameras } from "../api/platform";
import { OBS_COLOURS, OBS_DIRECTIONS, OBS_SOURCES, type Observation, type ObservationInput } from "../api/schemas";
import { fromUtcInput, toFeet, toMetres, toUtcInput } from "../model/vona";
import { fmt, useAT } from "../text";

type Frame = Observation["frames"][number];

export function ObservationDialog({ open, volcano, editing, onClose }: { open: boolean; volcano: string; editing: Observation | null; onClose: () => void }) {
  const t = useAT();
  const notify = useNotify();
  const save = useSaveObservation();
  const [v, setV] = useState<ObservationInput>(() =>
    editing
      ? { volcano: editing.volcano, observed_at: editing.observed_at, height_m: editing.height_m, height_ref: editing.height_ref, top_obscured: editing.top_obscured, direction: editing.direction, source: editing.source, colour: editing.colour, notes: editing.notes, frames: editing.frames }
      : { volcano, observed_at: new Date(Math.floor(Date.now() / 60_000) * 60_000).toISOString(), height_m: null, height_ref: "amsl", top_obscured: false, direction: "unknown", source: "visual", colour: "unknown", notes: "", frames: [] },
  );
  const set = (p: Partial<ObservationInput>) => setV((c) => ({ ...c, ...p }));
  const ft = v.height_m !== null ? Math.round(toFeet(v.height_m)) : null;
  const future = Date.parse(v.observed_at) > Date.now() + 5 * 60_000;
  const submit = () =>
    save.mutate(
      { id: editing?.id ?? null, body: v },
      {
        onSuccess: () => {
          notify({ type: "success", header: editing ? t("obsUpdated") : t("obsRecorded") });
          onClose();
        },
        onError: (e) => notify({ type: "error", header: t("saveFailed"), content: errorSummary(e) }),
      },
    );
  return (
    <Dialog
      open={open}
      title={editing ? t("editObservation") : t("recordObservation")}
      description={t("obsDialogHint")}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t("cancel")}</Button>
          <Button variant="primary" loading={save.isPending} onClick={submit} disabled={future || !v.observed_at} disabledReason={future ? t("obsFuture") : undefined}>
            {t("save")}
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <FormField label={t("fObservedAt")} description={t("utcHint")} errorText={future ? t("obsFuture") : null} stretch>
          <Input type="datetime-local" value={toUtcInput(v.observed_at)} onChange={(e) => set({ observed_at: fromUtcInput(e.target.value) ?? v.observed_at })} />
        </FormField>
        <FormField label={t("fSource")} stretch>
          <Select value={v.source} onChange={(e) => set({ source: e.target.value as ObservationInput["source"] })} options={OBS_SOURCES.map((s) => ({ value: s, label: t(`src_${s}`) }))} />
        </FormField>
        <FormField label={t("fCloudHeightM")} description={ft !== null ? t("heightBoth", { m: fmt.num(v.height_m!), ft: fmt.num(ft) }) : t("obsHeightEmpty")} stretch>
          <div className="grid grid-cols-2 gap-2">
            <Input type="number" min={0} aria-label={t("heightInM")} value={v.height_m ?? ""} onChange={(e) => set({ height_m: e.target.value === "" ? null : Number(e.target.value) })} />
            <Input type="number" min={0} aria-label={t("heightInFt")} value={ft ?? ""} onChange={(e) => set({ height_m: e.target.value === "" ? null : Math.round(toMetres(Number(e.target.value))) })} />
          </div>
        </FormField>
        <FormField label={t("fCloudRef")} stretch>
          <Select value={v.height_ref} onChange={(e) => set({ height_ref: e.target.value as ObservationInput["height_ref"] })} options={[{ value: "amsl", label: t("ref_amsl") }, { value: "abv_source", label: t("ref_abv_source") }]} />
        </FormField>
        <FormField label={t("fDirection")} stretch>
          <Select value={v.direction} onChange={(e) => set({ direction: e.target.value as ObservationInput["direction"] })} options={OBS_DIRECTIONS.map((d) => ({ value: d, label: t(`dir_${d}`) }))} />
        </FormField>
        <FormField label={t("fColour")} stretch>
          <Select value={v.colour} onChange={(e) => set({ colour: e.target.value as ObservationInput["colour"] })} options={OBS_COLOURS.map((c) => ({ value: c, label: t(`colour_${c}`) }))} />
        </FormField>
        <div className="sm:col-span-2">
          <Checkbox checked={v.top_obscured} onChange={(x) => set({ top_obscured: x })}>
            {t("fTopObscured")}
          </Checkbox>
        </div>
        <div className="sm:col-span-2">
          <FormField label={t("fNotes")} stretch>
            <Textarea rows={3} value={v.notes} onChange={(e) => set({ notes: e.target.value })} />
          </FormField>
        </div>
        <div className="sm:col-span-2">
          <FramePicker at={v.observed_at} frames={v.frames} onChange={(frames) => set({ frames })} />
        </div>
      </div>
    </Dialog>
  );
}

function FramePicker({ at, frames, onChange }: { at: string; frames: Frame[]; onChange: (f: Frame[]) => void }) {
  const t = useAT();
  const cams = useCameras();
  const [sid, setSid] = useState("");
  const near = useMediaNear(sid ? [sid] : [], sid ? at : null, 1800);
  const seg = sid ? (near.data?.get(sid) ?? null) : null;
  const cam = cams.data?.find((c) => c.sid === sid);
  const attached = !!seg && frames.some((f) => f.sid === seg.sid && f.sha256 === seg.sha256);
  return (
    <fieldset className="rounded-lg border border-line p-3">
      <legend className="px-1 text-sm font-semibold text-fg">{t("framesTitle")}</legend>
      <p className="mb-2 text-xs text-fg-muted">{t("framesHint")}</p>
      {frames.length > 0 && (
        <ul className="mb-3 flex flex-wrap gap-2">
          {frames.map((f) => (
            <li key={`${f.sid}-${f.sha256}`} className="relative">
              <Thumb sid={f.sid} sha={f.sha256} label={t("frameAlt", { station: f.station || f.sid, time: fmt.dateTime(f.start) })} />
              <button type="button" onClick={() => onChange(frames.filter((x) => x !== f))} aria-label={t("removeFrame")} className="absolute end-1 top-1 rounded-full bg-surface p-1 text-fg shadow focus-visible:outline-2 focus-visible:outline-accent">
                <X aria-hidden className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <FormField label={t("fCamera")} stretch>
          <Select value={sid} onChange={(e) => setSid(e.target.value)} placeholder={cams.isError ? t("camerasUnavailable") : t("chooseCamera")} options={(cams.data ?? []).map((c) => ({ value: c.sid, label: `${c.station} · ${c.sensor || c.sid}` }))} />
        </FormField>
      </div>
      {sid && (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          {near.isPending ? (
            <span className="text-sm text-fg-muted">{t("findingFrame")}</span>
          ) : seg ? (
            <>
              <Thumb sid={seg.sid} sha={seg.sha256} label={t("frameAlt", { station: cam?.station ?? seg.sid, time: fmt.dateTime(seg.start) })} />
              <span className="text-sm text-fg-muted">{t("frameAt", { time: fmt.dateTime(seg.start) })}</span>
              <Button size="sm" disabled={attached || frames.length >= 6} disabledReason={frames.length >= 6 ? t("framesMax") : undefined} onClick={() => onChange([...frames, { sid: seg.sid, sha256: seg.sha256, start: seg.start, station: cam?.station ?? "" }])}>
                <Camera aria-hidden className="size-4" />
                {attached ? t("frameAttached") : t("attachFrame")}
              </Button>
            </>
          ) : (
            <span className="inline-flex items-center gap-2 text-sm text-fg-muted">
              <ImageOff aria-hidden className="size-4" />
              {t("noFrameNear")}
            </span>
          )}
        </div>
      )}
    </fieldset>
  );
}

export function Thumb({ sid, sha, label }: { sid: string; sha: string; label: string }) {
  const img = useMediaObjectUrl(mediaUrl(sid, sha, { thumb: true }));
  return img.src ? (
    <img src={img.src} alt={label} className="h-20 w-28 rounded-md border border-line object-cover" />
  ) : (
    <span role="img" aria-label={label} className="flex h-20 w-28 items-center justify-center rounded-md border border-dashed border-line text-fg-muted">
      <ImageOff aria-hidden className="size-4" />
    </span>
  );
}

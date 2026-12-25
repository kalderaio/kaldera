import { useRef, useState, type DragEvent, type FormEvent } from "react";
import { Paperclip, X } from "lucide-react";
import { format, formatBytes, formatDateTime, useT } from "@openkaldera/i18n";
import { Button, Field, inputClass, IconButton } from "@openkaldera/ui";
import { addEvent, uploadAttachment, useRegistryWrite } from "../api";
import { FormDialog } from "../forms";
import { ACCEPT, checkUpload, type Attachment } from "../gallery/media";
import { registryMessages } from "../messages";
import { WORK_TYPES, type NetworkDocument } from "../schema";
import { siteLocation } from "../sites";
import { concernOptions, WORK_KINDS, type Entry, type WorkKind } from "./model";

/** "2026-11-28T14:05" in the browser's time zone, for a datetime-local input. */
function localInput(iso?: string | null): string {
  const d = iso ? new Date(iso) : new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * Record work done at a place, or correct an earlier record. New files are uploaded to the place first,
 * then attached; files already uploaded can be attached too. A correction starts from the record it replaces.
 */
export function WorkRecordDialog({
  open,
  onClose,
  doc,
  objectType,
  objectId,
  correcting,
}: {
  open: boolean;
  onClose: () => void;
  doc: NetworkDocument;
  objectType: string;
  objectId: string;
  correcting?: Entry;
}) {
  const t = useT(registryMessages);
  const [kind, setKind] = useState<WorkKind>((correcting?.kind as WorkKind) ?? "maintenance");
  const [workType, setWorkType] = useState(correcting?.work_type ?? "inspection");
  const [summary, setSummary] = useState(correcting?.summary ?? "");
  const [detail, setDetail] = useState(correcting?.detail ?? "");
  const [concerns, setConcerns] = useState(correcting?.concerns ?? "");
  const [when, setWhen] = useState(localInput(correcting?.performed_at ?? correcting?.at));
  const [by, setBy] = useState(correcting?.performed_by ?? "");
  const [picked, setPicked] = useState<string[]>(correcting?.attachment_ids ?? []);
  const [files, setFiles] = useState<File[]>([]);
  const [progress, setProgress] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const options = concernOptions(doc, objectId);
  // On an asset: the place it is at now, where the record will also appear.
  const assetSite = objectType === "asset" ? doc.assets.find((a) => a.id === objectId)?.site_id : undefined;
  const assetPlace = assetSite ? siteLocation(doc, assetSite) : null;
  const existing: Attachment[] = doc.attachments.filter((a) => a.object_type === objectType && a.object_id === objectId);

  const write = useRegistryWrite(async () => {
    const ids = [...picked];
    for (const [i, f] of files.entries()) {
      setProgress(t("wlUploading", { n: i + 1, total: files.length }));
      const c = checkUpload(f);
      if (!c.ok) throw new Error(t("wlFileRefused", { name: f.name }));
      const up = await uploadAttachment({ objectType, objectId, kind: c.kind, file: f, contentType: c.contentType });
      ids.push(up.id);
    }
    setProgress(null);
    return addEvent(objectType, objectId, {
      kind,
      summary: summary.trim(),
      detail: detail.trim(),
      attachment_ids: ids,
      corrects: correcting?.id,
      performed_at: new Date(when).toISOString(),
      concerns: concerns || undefined,
      work_type: kind === "maintenance" ? workType : undefined,
      performed_by: by.trim() || undefined,
    });
  });

  const addFiles = (list: FileList | File[]) => {
    const next = [...list];
    const refused = next.filter((f) => !checkUpload(f).ok);
    setLocalError(refused.length ? t("wlFilesRefused", { names: refused.map((f) => f.name).join(", ") }) : null);
    setFiles((cur) => [...cur, ...next.filter((f) => checkUpload(f).ok)]);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    addFiles(e.dataTransfer.files);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    if (!summary.trim()) return setLocalError(t("writeAShortSummary"));
    if (!when || Number.isNaN(Date.parse(when))) return setLocalError(t("wlWhenRequired"));
    if (new Date(when).getTime() > Date.now() + 5 * 60_000) return setLocalError(t("wlWhenFuture"));
    write.mutate(undefined, { onSuccess: onClose, onError: () => setProgress(null) });
  };

  return (
    <FormDialog
      open={open}
      title={correcting ? t("wlCorrectTitle") : t("wlAddTitle")}
      description={correcting ? t("wlCorrectBody", { when: formatDateTime(correcting.performed_at || correcting.at, { dateStyle: "medium" }) }) : t("wlAddBody")}
      onClose={onClose}
      onSubmit={submit}
      pending={write.isPending}
      error={localError ? new Error(localError) : write.error ? write.error : null}
      submitLabel={progress ?? (correcting ? t("wlSaveCorrection") : t("wlSave"))}
    >
      <fieldset>
        <legend className="mb-2 text-xs font-medium text-fg">{t("type")}</legend>
        <div role="radiogroup" className="inline-flex rounded-lg border border-control p-0.5">
          {WORK_KINDS.map((k) => (
            <label key={k} className="cursor-pointer rounded-md px-3 py-1.5 text-sm text-fg-muted has-[:checked]:bg-accent has-[:checked]:font-medium has-[:checked]:text-white has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent">
              <input type="radio" name="wl-kind" value={k} checked={kind === k} onChange={() => setKind(k)} className="sr-only" />
              {t(`wlKind_${k}`)}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="grid gap-4 md:grid-cols-2">
        {kind === "maintenance" && (
          <Field label={t("wlWorkType")}>
            <select className={inputClass} value={workType} onChange={(e) => setWorkType(e.target.value)}>
              {WORK_TYPES.map((w) => (
                <option key={w} value={w}>
                  {format(registryMessages, `wlWork_${w}` as never)}
                </option>
              ))}
            </select>
          </Field>
        )}
        {objectType === "asset" ? (
          <p className="self-end text-sm text-fg-muted">{assetPlace ? t("wlAssetAt", { place: assetPlace }) : t("wlAssetNowhere")}</p>
        ) : (
        <Field label={t("wlConcerns")} hint={t("wlConcernsHint")}>
          <select className={inputClass} value={concerns} onChange={(e) => setConcerns(e.target.value)}>
            <option value="">{t("wlWholePlace")}</option>
            {(["instrument", "asset", "room"] as const).map((g) => {
              const opts = options.filter((o) => o.group === g);
              return opts.length ? (
                <optgroup key={g} label={t(`wlGroup_${g}`)}>
                  {opts.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label}
                    </option>
                  ))}
                </optgroup>
              ) : null;
            })}
          </select>
        </Field>
        )}
      </div>

      <Field label={t("summary")} hint={t("wlSummaryHint")}>
        <input className={inputClass} value={summary} onChange={(e) => setSummary(e.target.value)} maxLength={200} />
      </Field>

      <div className="grid gap-4 md:grid-cols-2">
        <Field label={t("wlWhen")} hint={t("wlWhenHint")}>
          <input type="datetime-local" className={inputClass} value={when} max={localInput()} onChange={(e) => setWhen(e.target.value)} />
        </Field>
        <Field label={t("wlBy")} hint={t("wlByHint")}>
          <input className={inputClass} value={by} onChange={(e) => setBy(e.target.value)} maxLength={120} />
        </Field>
      </div>

      <Field label={t("detail")} hint={t("readingsWhatWasDone")}>
        <textarea className={inputClass + " h-24 py-2"} value={detail} onChange={(e) => setDetail(e.target.value)} />
      </Field>

      <section aria-label={t("wlFiles")}>
        <h3 className="mb-2 text-xs font-medium text-fg">{t("wlFiles")}</h3>
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={`flex flex-wrap items-center gap-3 rounded-lg border-2 border-dashed px-4 py-3 text-sm ${dragging ? "border-accent bg-accent-soft" : "border-line"}`}
        >
          <Paperclip aria-hidden className="size-4 text-fg-muted" />
          <span className="text-fg-muted">{t("wlDropHint")}</span>
          <Button size="sm" onClick={() => input.current?.click()}>
            {t("wlChooseFiles")}
          </Button>
          <input
            ref={input}
            type="file"
            multiple
            accept={ACCEPT}
            className="sr-only"
            tabIndex={-1}
            aria-hidden
            onChange={(e) => {
              if (e.target.files) addFiles(e.target.files);
              e.target.value = "";
            }}
          />
        </div>
        {files.length > 0 && (
          <ul className="mt-2 flex flex-col gap-1 text-sm">
            {files.map((f, i) => (
              <li key={`${f.name}-${i}`} className="flex items-center justify-between gap-2 rounded-md bg-surface-2 px-3 py-1.5">
                <span className="min-w-0 truncate">
                  {f.name} <span className="text-xs text-fg-muted">{formatBytes(f.size)}</span>
                </span>
                <IconButton variant="ghost" icon={X} label={t("wlRemoveFile", { name: f.name })} onClick={() => setFiles(files.filter((_, j) => j !== i))} />
              </li>
            ))}
          </ul>
        )}
        {existing.length > 0 && (
          <details className="mt-3" open={picked.length > 0}>
            <summary className="cursor-pointer text-sm text-link">{t("wlAttachExisting", { count: existing.length })}</summary>
            <div className="mt-2 flex max-h-40 flex-col gap-1.5 overflow-y-auto">
              {existing.map((a) => (
                <label key={a.id} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" className="size-4 accent-accent" checked={picked.includes(a.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, a.id] : picked.filter((x) => x !== a.id))} />
                  {a.filename}
                </label>
              ))}
            </div>
          </details>
        )}
      </section>
    </FormDialog>
  );
}

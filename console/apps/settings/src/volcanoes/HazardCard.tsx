/** A volcano's hazard zone map: its own document, with its own save, history and restore. */
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";
import { useNotify, useT } from "@openkaldera/app-sdk";
import { formatDateTime, formatNumber, SettingsHistoryButton, SettingsSaveBar, useSaveSettingsDoc } from "@openkaldera/sdk";
import { Button, ConfirmDialog, Container, Dialog, ErrorState, Field, FieldError, Flashbar, GeoMap, IconButton, Input, Loading, Select, type MapPoint } from "@openkaldera/ui";
import { hazardQuery, HAZARDS_BASE, hazardUnderlay, MAX_POINTS, pointCount, readZoneFile, simplify, zoneCorners, zonesFrom, type HazardMap, type HazardZone, type ZoneFile, type ZoneFileError } from "@openkaldera/registry";
import { settingsMessages } from "../messages";

const FAR_KM = 50;
const MAX_FILE = 50 * 1024 * 1024;
const BLANK: HazardMap = { title: "", source: "", issued: "", zones: [] };

type Summit = { lat?: number; lon?: number };
type Props = { volcano: string; name: string; summit: Summit | undefined; can: boolean; reason?: string; draft: HazardMap | undefined; onDraft: (d: HazardMap | undefined) => void };

function countHazardChanges(a: HazardMap, b: HazardMap): number {
  const fields = (["title", "source", "issued"] as const).filter((k) => a[k] !== b[k]).length;
  const n = Math.max(a.zones.length, b.zones.length);
  return fields + Array.from({ length: n }, (_, i) => i).filter((i) => {
    const [x, y] = [a.zones[i], b.zones[i]];
    return !x || !y || x.name !== y.name || x.meaning !== y.meaning || x.color !== y.color || x.areas !== y.areas;
  }).length;
}

/** Kilometres from the summit to the nearest part of the box around the zones. */
function kmFromSummit(map: HazardMap, s: Summit | undefined): number {
  const [a, b] = zoneCorners(map);
  if (!a || !b || s?.lat === undefined || s.lon === undefined) return 0;
  const dy = Math.max(a.lat - s.lat, 0, s.lat - b.lat) * 111;
  const dx = Math.max(a.lon - s.lon, 0, s.lon - b.lon) * 111 * Math.cos((s.lat * Math.PI) / 180);
  return Math.hypot(dx, dy);
}

export function HazardCard({ volcano, name, summit, can, reason, draft, onDraft }: Props) {
  const t = useT(settingsMessages);
  const notify = useNotify();
  const q = useQuery(hazardQuery(volcano));
  const save = useSaveSettingsDoc(HAZARDS_BASE);
  const [file, setFile] = useState<ZoneFile | null>(null);
  const [fileError, setFileError] = useState<ZoneFileError | "tooBig" | null>(null);
  const [moved, setMoved] = useState(0);
  const [removing, setRemoving] = useState(false);
  const entry = q.data ?? null;
  const saved = entry?.doc ?? BLANK;
  const d = draft ?? saved;
  const underlay = useMemo(() => hazardUnderlay([d]), [d]);
  const corners = useMemo(() => zoneCorners(d), [d]);
  if (q.isPending) return <Loading label={t("loading")} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;

  const set = (p: Partial<HazardMap>) => onDraft({ ...d, ...p });
  const setZone = (i: number, p: Partial<HazardZone>) => set({ zones: d.zones.map((z, k) => (k === i ? { ...z, ...p } : z)) });
  const swap = (i: number, k: number) => {
    const zones = [...d.zones];
    [zones[i], zones[k]] = [zones[k]!, zones[i]!];
    set({ zones });
  };
  const names = d.zones.map((z) => z.name.trim().toLowerCase());
  const problem =
    !d.title.trim() || !d.source.trim() || !d.issued ? t("hzNeedsSource")
    : d.zones.length === 0 ? t("hzNeedsZones")
    : names.some((n) => !n) ? t("hzNeedsNames")
    : new Set(names).size < names.length ? t("hzSameNames")
    : undefined;
  const take = (zones: HazardZone[]) => {
    const out = simplify(zones);
    setMoved(out.metres);
    // A new edition keeps what was written about zones of the same name.
    onDraft({ ...d, zones: out.zones.map((z) => { const old = d.zones.find((o) => o.name === z.name); return old ? { ...z, meaning: old.meaning, color: old.color } : z; }) });
  };
  const onFile = async (f: File | undefined) => {
    setFileError(null);
    if (!f) return;
    if (f.size > MAX_FILE) return setFileError("tooBig");
    const read = readZoneFile(await f.text());
    if (typeof read === "string") return setFileError(read);
    if (read.fields.length > 1) setFile(read);
    else take(zonesFrom(read, read.field, t("hzUnnamed")));
  };
  const far = kmFromSummit(d, summit);
  const points: MapPoint[] = summit?.lat !== undefined && summit.lon !== undefined ? [{ id: "summit", name, kind: "volcano", status: "facility", lat: summit.lat, lon: summit.lon }] : [];
  const write = (doc: HazardMap | null, note: string) =>
    save.mutate(
      { scope: volcano, version: entry?.version ?? 0, doc, note },
      {
        onSuccess: () => {
          onDraft(undefined);
          setMoved(0);
          setRemoving(false);
          notify({ type: "success", header: t(doc ? "hzPublished" : "hzRemoved", { name }) });
        },
        onError: (e) => notify({ type: "error", header: t("hzFailed"), content: e.message }),
      },
    );

  return (
    <>
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
        <Container
          title={t("hzTitle")}
          description={entry ? t("versionLine", { version: entry.version, who: entry.updated_by, when: formatDateTime(entry.updated_at) }) : t("hzNone")}
          actions={
            entry && (
              <>
                <SettingsHistoryButton base={HAZARDS_BASE} scope={volcano} label={t("hzTitle")} current={entry.version} canRollback={can} onNotice={(n) => { if (n.type === "success") onDraft(undefined); notify(n); }} />
                <Button size="sm" variant="ghost" disabled={!can} disabledReason={can ? undefined : reason} onClick={() => setRemoving(true)}>{t("hzRemove")}</Button>
              </>
            )
          }
        >
          <div className="flex flex-col gap-4">
            <Field label={t("hzFile")} hint={t("hzFileHint")}>
              <Input type="file" accept=".geojson,.json,application/geo+json,application/json" disabled={!can} onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ""; }} />
            </Field>
            {fileError && <FieldError id="hz-file-error">{t(`hzError_${fileError}`)}</FieldError>}
            {moved > 0 && <Flashbar tone="info" title={t("hzSimplified", { points: formatNumber(MAX_POINTS), metres: moved })} />}
            {far > FAR_KM && <Flashbar tone="warn" title={t("hzFar", { km: Math.round(far) })}>{t("hzFarBody")}</Flashbar>}
            <Field label={t("hzMapTitle")}><Input value={d.title} maxLength={120} disabled={!can} onChange={(e) => set({ title: e.target.value })} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label={t("hzSource")}><Input value={d.source} maxLength={120} disabled={!can} onChange={(e) => set({ source: e.target.value })} /></Field>
              <Field label={t("hzIssued")}><Input type="date" value={d.issued} max={new Date().toISOString().slice(0, 10)} disabled={!can} onChange={(e) => set({ issued: e.target.value })} /></Field>
            </div>
            {d.zones.length > 0 && (
              <fieldset className="flex flex-col gap-3">
                <legend className="mb-1 text-sm font-medium text-fg">{t("hzZones")}</legend>
                <p className="text-xs text-fg-muted">{t("hzOrder")}</p>
                <ol className="flex flex-col divide-y divide-line border-y border-line">
                  {d.zones.map((z, i) => (
                    <li key={i} className="flex flex-col gap-2 py-3">
                      <div className="flex items-center gap-2">
                        <input type="color" aria-label={t("hzColorOf", { zone: z.name })} value={z.color} disabled={!can} onChange={(e) => setZone(i, { color: e.target.value })} className="h-9 w-11 shrink-0 rounded-md border border-control bg-surface p-1" />
                        <Input aria-label={t("hzNameOf", { n: i + 1 })} value={z.name} maxLength={60} disabled={!can} onChange={(e) => setZone(i, { name: e.target.value })} />
                        <IconButton variant="ghost" icon={ArrowUp} label={t("hzUp", { zone: z.name })} disabled={!can || i === 0} onClick={() => swap(i, i - 1)} />
                        <IconButton variant="ghost" icon={ArrowDown} label={t("hzDown", { zone: z.name })} disabled={!can || i === d.zones.length - 1} onClick={() => swap(i, i + 1)} />
                        <IconButton variant="ghost" icon={Trash2} label={t("hzDrop", { zone: z.name })} disabled={!can} onClick={() => set({ zones: d.zones.filter((_, k) => k !== i) })} />
                      </div>
                      <Input aria-label={t("hzMeaningOf", { zone: z.name })} placeholder={t("hzMeaning")} value={z.meaning} maxLength={300} disabled={!can} onChange={(e) => setZone(i, { meaning: e.target.value })} />
                    </li>
                  ))}
                </ol>
              </fieldset>
            )}
          </div>
        </Container>
        <Container title={t("hzPreview")} description={d.zones.length ? t("hzPreviewOf", { zones: d.zones.length, points: pointCount(d.zones) }) : undefined} flush>
          <div className="p-3">
            {d.zones.length || points.length ? <GeoMap label={t("hzPreview")} points={points} links={[]} hiddenCount={0} extent={corners} underlay={underlay} /> : <p className="p-2 text-sm text-fg-muted">{t("hzNone")}</p>}
            <p className="mt-2 text-xs text-fg-muted">{t("hzPlanning")}</p>
          </div>
        </Container>
      </div>
      <SettingsSaveBar changes={draft ? countHazardChanges(saved, draft) : 0} saving={save.isPending} can={can && !problem} reason={can ? problem : reason} onSave={(note) => write(d, note)} onReset={() => { onDraft(undefined); setMoved(0); }} />
      {file && <ChooseField file={file} onClose={() => setFile(null)} onChoose={(field) => { take(zonesFrom(file, field, t("hzUnnamed"))); setFile(null); }} />}
      <ConfirmDialog open={removing} title={t("hzRemoveTitle", { name })} description={t("hzRemoveBody")} confirmLabel={t("hzRemove")} busy={save.isPending} error={save.error} onConfirm={() => write(null, "")} onCancel={() => setRemoving(false)} />
    </>
  );
}

/** Which attribute of the file names the zones, with the zones each choice gives. */
function ChooseField({ file, onClose, onChoose }: { file: ZoneFile; onClose: () => void; onChoose: (field: string) => void }) {
  const t = useT(settingsMessages);
  const [field, setField] = useState(file.field);
  const zones = useMemo(() => zonesFrom(file, field, t("hzUnnamed")), [file, field, t]);
  return (
    <Dialog
      open
      size="sm"
      title={t("hzChooseTitle")}
      description={t("hzChooseBody")}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t("cancel")}</Button>
          <Button variant="primary" onClick={() => onChoose(field)}>{t("hzUse", { count: zones.length })}</Button>
        </>
      }
    >
      <Field label={t("hzField")}>
        <Select value={field} onChange={(e) => setField(e.target.value)} options={file.fields.map((f) => ({ value: f, label: f }))} />
      </Field>
      <ul className="mt-3 flex flex-col gap-1 text-sm">
        {zones.map((z) => (
          <li key={z.name} className="flex items-center gap-2"><span aria-hidden className="size-3 rounded-sm" style={{ background: z.color }} />{z.name}</li>
        ))}
      </ul>
    </Dialog>
  );
}

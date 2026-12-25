import { useState } from "react";
import { Plus, Trash2, Undo2 } from "lucide-react";
import { useNotify } from "@openkaldera/app-sdk";
import { Button, ErrorState, Field, Input, Loading, Select } from "@openkaldera/ui";
import { useCameraSettings, useSaveCamera } from "../api/client";
import { FRAME_ROI, METRICS, ROI_KINDS, type Camera, type Metric, type RoiKind } from "../api/schemas";
import { useTT } from "../shared/frame";
import { num, Panel } from "../shared/ui";
import { ThermalFrame } from "../visual/ThermalFrame";

type Draft = { id: string; label: string; kind: RoiKind; polygon: [number, number][]; metric: Metric; threshold_c: number | null };

const slug = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32);
const pointsText = (p: [number, number][]) => p.map(([x, y]) => `${num(x, 3)} ${num(y, 3)}`).join(", ");
/** "x y, x y, …" with fractions of the frame from the top left. */
export function parsePoints(s: string): [number, number][] | null {
  const parts = s.split(",").map((x) => x.trim()).filter(Boolean);
  const out: [number, number][] = [];
  for (const p of parts) {
    const xy = p.split(/\s+/).map(Number);
    if (xy.length !== 2 || xy.some((v) => !Number.isFinite(v) || v < 0 || v > 1)) return null;
    out.push([xy[0]!, xy[1]!]);
  }
  return out;
}

export function validate(rois: Draft[]): string | null {
  const ids = new Set<string>();
  for (const r of rois) {
    if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(r.id) || r.id === FRAME_ROI) return "badId";
    if (ids.has(r.id)) return "dupId";
    ids.add(r.id);
    if (r.polygon.length < 3) return "fewPoints";
  }
  return null;
}

/** Regions drawn on the newest frame: a click adds a corner, and the list holds what each measures and its alarm level. */
export function RoiEditor({ cam, onDone }: { cam: Camera; onDone: () => void }) {
  const t = useTT();
  const settings = useCameraSettings(cam.sid);
  const save = useSaveCamera();
  const notify = useNotify();
  const [rois, setRois] = useState<Draft[] | null>(null);
  const [sel, setSel] = useState(0);
  const [drawing, setDrawing] = useState(false);
  const [note, setNote] = useState("");
  const [text, setText] = useState<Record<number, string>>({});
  if (settings.error) return <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />;
  if (!settings.data) return <Loading label={t("loading")} />;
  const doc = settings.data.doc ?? {};
  const list: Draft[] = rois ?? cam.rois.filter((r) => r.id !== FRAME_ROI).map((r) => ({ id: r.id, label: r.label, kind: r.kind, polygon: r.polygon, metric: r.metric, threshold_c: r.threshold_c }));
  const cur = list[sel] ?? null;
  const set = (i: number, patch: Partial<Draft>) => setRois(list.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  const add = () => {
    const n = list.length + 1;
    setRois([...list, { id: `region-${n}`, label: t("newRegion", { n }), kind: "other", polygon: [], metric: "p95", threshold_c: null }]);
    setSel(list.length);
    setDrawing(true);
  };
  const remove = (i: number) => { setRois(list.filter((_, k) => k !== i)); setSel(Math.max(0, i - 1)); setDrawing(false); };
  const problem = validate(list);
  const submit = () => {
    const out = list.map((r) => ({ id: r.id, label: r.label, kind: r.kind, polygon: r.polygon, metric: r.metric, ...(r.threshold_c !== null ? { threshold_c: r.threshold_c } : {}) }));
    save.mutate({ sid: cam.sid, change: { version: settings.data!.version, doc: { ...doc, rois: out }, note } }, {
      onSuccess: () => { notify({ type: "success", header: t("regionsSaved") }); onDone(); },
    });
  };
  const latest = cam.latest_frame?.status === "ok" ? cam.latest_frame.sha256 : null;
  return (
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <Panel id="th-draw" title={t("drawTitle")} actions={cur && drawing ? (
        <div className="flex gap-2">
          <Button size="sm" onClick={() => set(sel, { polygon: cur.polygon.slice(0, -1) })} disabled={cur.polygon.length === 0}><Undo2 aria-hidden className="size-4" />{t("undoPoint")}</Button>
          <Button size="sm" variant="primary" onClick={() => setDrawing(false)} disabled={cur.polygon.length < 3}>{t("finishShape")}</Button>
        </div>
      ) : undefined}>
        <ThermalFrame sid={cam.sid} sha256={latest} rois={list.filter((_, i) => !(drawing && i === sel)).map((r) => ({ ...r, latest: null }))} label={cam.label}
          selected={cur?.id ?? null} draft={drawing && cur ? cur.polygon : undefined}
          onPick={drawing && cur && cur.polygon.length < 64 ? (p) => set(sel, { polygon: [...cur.polygon, p] }) : undefined} />
        <p className="mt-2 text-sm text-fg-muted" aria-live="polite">{drawing && cur ? t("drawHint", { n: cur.polygon.length }) : t("drawIdle")}</p>
      </Panel>
      <Panel id="th-regions" title={t("regionsTitle")} actions={<Button size="sm" onClick={add} disabled={list.length >= 24}><Plus aria-hidden className="size-4" />{t("addRegion")}</Button>}>
        <div className="flex flex-col gap-4">
          {list.length === 0 && <p className="text-sm text-fg-muted">{t("noRegionsYet")}</p>}
          <ul className="flex flex-col gap-2">
            {list.map((r, i) => (
              <li key={i}>
                <button type="button" aria-pressed={i === sel} onClick={() => { setSel(i); setDrawing(false); }}
                  className={`flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-start text-sm ${i === sel ? "border-accent bg-accent-soft" : "border-line"}`}>
                  <span className="min-w-0 flex-1 truncate font-medium text-fg">{r.label || r.id}</span>
                  <span className="text-xs text-fg-muted">{t(`kind_${r.kind}`)} · {t("pointsCount", { n: r.polygon.length })}</span>
                </button>
              </li>
            ))}
          </ul>
          {cur && (
            <fieldset className="flex flex-col gap-3 rounded-lg border border-line p-3">
              <legend className="px-1 text-sm font-semibold text-fg">{cur.label || cur.id}</legend>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={t("regionLabel")}>
                  <Input value={cur.label} maxLength={60} onChange={(e) => set(sel, { label: e.target.value, ...(rois === null || cam.rois.some((x) => x.id === cur.id) ? {} : { id: slug(e.target.value) || cur.id }) })} />
                </Field>
                <Field label={t("regionId")} hint={t("regionIdHint")}>
                  <Input value={cur.id} maxLength={32} onChange={(e) => set(sel, { id: e.target.value })} />
                </Field>
                <Field label={t("regionKind")}>
                  <Select value={cur.kind} onChange={(e) => set(sel, { kind: e.target.value as RoiKind })} options={ROI_KINDS.map((k) => ({ value: k, label: t(`kind_${k}`) }))} />
                </Field>
                <Field label={t("regionMetric")} hint={t("regionMetricHint")}>
                  <Select value={cur.metric} onChange={(e) => set(sel, { metric: e.target.value as Metric })} options={METRICS.map((m) => ({ value: m, label: t(`metric_${m}`) }))} />
                </Field>
                <Field label={t("regionThreshold")} hint={t("regionThresholdHint")}>
                  <Input type="number" inputMode="decimal" min={-50} max={3000} value={cur.threshold_c ?? ""} onChange={(e) => set(sel, { threshold_c: e.target.value === "" ? null : Number(e.target.value) })} />
                </Field>
              </div>
              <Field label={t("regionPoints")} hint={t("regionPointsHint")}>
                <Input value={text[sel] ?? pointsText(cur.polygon)} onChange={(e) => {
                  setText({ ...text, [sel]: e.target.value });
                  const p = parsePoints(e.target.value);
                  if (p) set(sel, { polygon: p });
                }} onBlur={() => setText({})} className="font-mono text-xs" />
              </Field>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => { set(sel, { polygon: [] }); setDrawing(true); }}>{t("redraw")}</Button>
                <Button size="sm" variant="danger" onClick={() => remove(sel)}><Trash2 aria-hidden className="size-4" />{t("removeRegion")}</Button>
              </div>
            </fieldset>
          )}
          <Field label={t("changeNote")} hint={t("changeNoteHint")}>
            <Input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
          </Field>
          {problem && <p role="alert" className="text-sm text-bad">{t(`err_${problem}` as "err_badId")}</p>}
          {save.error && <p role="alert" className="rounded-md bg-bad-soft px-3 py-2 text-sm text-bad">{save.error.message}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button onClick={onDone}>{t("cancel")}</Button>
            <Button variant="primary" onClick={submit} loading={save.isPending} disabled={!!problem || drawing}>{t("saveRegions")}</Button>
          </div>
          <p className="text-xs text-fg-muted">{t("versionNote", { v: settings.data.version })}</p>
        </div>
      </Panel>
    </div>
  );
}

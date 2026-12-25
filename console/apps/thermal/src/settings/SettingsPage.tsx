import { useState, type ReactNode } from "react";
import { useNotify } from "@openkaldera/app-sdk";
import { Button, ErrorState, Field, Input, Loading, Select, Toggle } from "@openkaldera/ui";
import { useCameras, useCameraSettings, useSaveCamera, useSaveVolcano, useVolcanoes, useVolcanoHistory, useVolcanoSettings } from "../api/client";
import { CONFIDENCES, type Camera, type Tuning } from "../api/schemas";
import { ThermalPage, useThermalPermissions, useTT, useVolcano } from "../shared/frame";
import { Panel, when } from "../shared/ui";

export function SettingsPage() {
  const t = useTT();
  const { volcano } = useVolcano();
  return (
    <ThermalPage title={t("settingsTitle")} description={t("settingsDescription")}>
      {volcano && (
        <div className="grid items-start gap-5 xl:grid-cols-2">
          <VolcanoForm key={volcano.id} volcano={volcano.id} name={volcano.name} />
          <CameraList volcano={volcano.id} />
        </div>
      )}
    </ThermalPage>
  );
}

const n = (s: string) => (s.trim() === "" ? NaN : Number(s));

function VolcanoForm({ volcano, name }: { volcano: string; name: string }) {
  const t = useTT();
  const perms = useThermalPermissions();
  const vols = useVolcanoes();
  const doc = useVolcanoSettings(volcano);
  const hist = useVolcanoHistory(volcano);
  const save = useSaveVolcano();
  const notify = useNotify();
  const [form, setForm] = useState<Tuning | null>(null);
  const [note, setNote] = useState("");
  if (vols.error || doc.error) return <ErrorState error={vols.error ?? doc.error} onRetry={() => { void vols.refetch(); void doc.refetch(); }} />;
  const tuning = vols.data?.find((v) => v.id === volcano)?.tuning;
  if (!tuning || !doc.data) return <Loading label={t("loading")} />;
  const f = form ?? tuning;
  const can = perms.can("thermal.settings.update");
  const set = (patch: Partial<Tuning>) => setForm({ ...f, ...patch });
  const setAlarm = (patch: Partial<Tuning["alarm"]>) => setForm({ ...f, alarm: { ...f.alarm, ...patch } });
  const numField = (label: string, hint: string, v: number, on: (x: number) => void, min: number, max: number, step = 1) => (
    <Field label={label} hint={hint}>
      <Input type="number" inputMode="decimal" min={min} max={max} step={step} value={Number.isFinite(v) ? v : ""} disabled={!can} onChange={(e) => on(n(e.target.value))} />
    </Field>
  );
  const submit = () => {
    const body = {
      hotspots: { radius_km: f.radius_km, min_confidence: f.min_confidence, alarm: f.alarm },
      cameras: { baseline_h: f.baseline_h, anomaly_z: f.anomaly_z, min_baseline: f.min_baseline, stale_after_min: f.stale_after_min },
    };
    save.mutate({ volcano, change: { version: doc.data!.version, doc: body, note } }, { onSuccess: () => { notify({ type: "success", header: t("saved") }); setForm(null); setNote(""); } });
  };
  return (
    <Panel id="th-volcano" title={t("volcanoSettings", { volcano: name })}>
      <div className="flex flex-col gap-4">
        {!can && <p className="text-sm text-fg-muted">{t("settingsReadOnly")}</p>}
        <Group title={t("groupHotspots")}>
          {numField(t("radiusKm"), t("radiusKmHint"), f.radius_km, (x) => set({ radius_km: x }), 0.5, 100, 0.5)}
          <Field label={t("minConfidence")} hint={t("minConfidenceHint")}>
            <Select value={f.min_confidence} disabled={!can} onChange={(e) => set({ min_confidence: e.target.value as Tuning["min_confidence"] })} options={CONFIDENCES.map((c) => ({ value: c, label: t(`conf_${c}`) }))} />
          </Field>
          <div className="sm:col-span-2"><Toggle checked={f.alarm.enabled} disabled={!can} onChange={(v) => setAlarm({ enabled: v })}>{t("hotspotAlarm")}</Toggle></div>
          {numField(t("newWithinH"), t("newWithinHHint"), f.alarm.new_within_h, (x) => setAlarm({ new_within_h: x }), 1, 720)}
          {numField(t("warningVrp"), t("warningVrpHint"), f.alarm.warning_vrp_mw, (x) => setAlarm({ warning_vrp_mw: x }), 0, 100000)}
        </Group>
        <Group title={t("groupCameras")}>
          {numField(t("baselineH"), t("baselineHHint"), f.baseline_h, (x) => set({ baseline_h: x }), 1, 2160)}
          {numField(t("anomalyZ"), t("anomalyZHint"), f.anomaly_z, (x) => set({ anomaly_z: x }), 1, 20, 0.5)}
          {numField(t("minBaseline"), t("minBaselineHint"), f.min_baseline, (x) => set({ min_baseline: x }), 3, 10000)}
          {numField(t("staleAfter"), t("staleAfterHint"), f.stale_after_min, (x) => set({ stale_after_min: x }), 1, 1440)}
        </Group>
        {can && (
          <>
            <Field label={t("changeNote")} hint={t("changeNoteHint")}><Input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} /></Field>
            {save.error && <p role="alert" className="rounded-md bg-bad-soft px-3 py-2 text-sm text-bad">{save.error.message}</p>}
            <div className="flex justify-end gap-2">
              <Button onClick={() => setForm(null)} disabled={!form}>{t("cancel")}</Button>
              <Button variant="primary" onClick={submit} loading={save.isPending} disabled={!form}>{t("save")}</Button>
            </div>
          </>
        )}
        <History versions={hist.data ?? []} />
      </div>
    </Panel>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="rounded-lg border border-line p-3">
      <legend className="px-1 text-sm font-semibold text-fg">{title}</legend>
      <div className="grid gap-3 sm:grid-cols-2">{children}</div>
    </fieldset>
  );
}

function History({ versions }: { versions: { version: number; updated_by: string | null; updated_at: string | null; note: string }[] }) {
  const t = useTT();
  if (versions.length === 0) return <p className="text-xs text-fg-muted">{t("defaultsInUse")}</p>;
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-link">{t("historyTitle", { n: versions.length })}</summary>
      <ol className="mt-2 flex flex-col gap-1">
        {versions.map((v) => (
          <li key={v.version} className="text-xs text-fg-muted">
            {t("historyRow", { v: v.version, who: v.updated_by ?? "—", when: v.updated_at ? when(v.updated_at) : "—" })}{v.note ? ` · ${v.note}` : ""}
          </li>
        ))}
      </ol>
    </details>
  );
}

function CameraList({ volcano }: { volcano: string }) {
  const t = useTT();
  const cams = useCameras(volcano);
  const [open, setOpen] = useState<string | null>(null);
  if (cams.error) return <ErrorState error={cams.error} onRetry={() => void cams.refetch()} />;
  if (!cams.data) return <Loading label={t("loading")} />;
  return (
    <Panel id="th-cams" title={t("camerasTitle")}>
      {cams.data.length === 0 ? <p className="text-sm text-fg-muted">{t("noCamerasBody")}</p> : (
        <ul className="flex flex-col divide-y divide-line">
          {cams.data.map((c) => (
            <li key={c.sid} className="py-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="type-subheading text-fg">{c.label}</span>
                <span className="text-xs text-fg-muted">{c.sid}</span>
                <span className="text-xs text-fg-muted">{c.enabled ? t(`input_${c.input}`) : t("disabled")}</span>
                <Button size="sm" variant="ghost" className="ms-auto" aria-expanded={open === c.sid} onClick={() => setOpen(open === c.sid ? null : c.sid)}>{open === c.sid ? t("close") : t("edit")}</Button>
              </div>
              {open === c.sid && <CameraForm cam={c} onDone={() => setOpen(null)} />}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

type CamForm = { label: string; enabled: boolean; input: string; palette: string; lo: string; hi: string; scale: string; offset: string };

function CameraForm({ cam, onDone }: { cam: Camera; onDone: () => void }) {
  const t = useTT();
  const perms = useThermalPermissions();
  const s = useCameraSettings(cam.sid);
  const save = useSaveCamera();
  const notify = useNotify();
  const [form, setForm] = useState<CamForm | null>(null);
  const [note, setNote] = useState("");
  if (s.error) return <ErrorState error={s.error} onRetry={() => void s.refetch()} />;
  if (!s.data) return <Loading label={t("loading")} />;
  const e = s.data.effective;
  const doc = s.data.doc ?? {};
  const f: CamForm = form ?? { label: typeof doc.label === "string" ? doc.label : "", enabled: e.enabled, input: e.input, palette: e.palette, lo: e.span_c ? String(e.span_c[0]) : "", hi: e.span_c ? String(e.span_c[1]) : "", scale: String(e.scale), offset: String(e.offset) };
  const can = perms.can("thermal.cameras.update");
  const set = (patch: Partial<CamForm>) => setForm({ ...f, ...patch });
  const submit = () => {
    const span = f.lo !== "" && f.hi !== "" ? { span_c: [Number(f.lo), Number(f.hi)] } : {};
    const { span_c: _drop, ...rest } = doc as Record<string, unknown>;
    const body = { ...rest, ...(f.label ? { label: f.label } : {}), enabled: f.enabled, input: f.input, palette: f.palette, scale: Number(f.scale), offset: Number(f.offset), ...span };
    if (!f.label) delete (body as Record<string, unknown>).label;
    save.mutate({ sid: cam.sid, change: { version: s.data!.version, doc: body, note } }, { onSuccess: () => { notify({ type: "success", header: t("saved") }); onDone(); } });
  };
  return (
    <div className="mt-3 flex flex-col gap-3 rounded-lg border border-line p-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("cameraLabel")}><Input value={f.label} maxLength={80} disabled={!can} placeholder={cam.sensor} onChange={(x) => set({ label: x.target.value })} /></Field>
        <div className="flex items-end"><Toggle checked={f.enabled} disabled={!can} onChange={(v) => set({ enabled: v })}>{t("cameraEnabled")}</Toggle></div>
        <Field label={t("inputKind")} hint={t("inputKindHint")}>
          <Select value={f.input} disabled={!can} onChange={(x) => set({ input: x.target.value })} options={(["auto", "radiometric", "palette"] as const).map((v) => ({ value: v, label: t(`input_${v}`) }))} />
        </Field>
        <Field label={t("palette")}>
          <Select value={f.palette} disabled={!can} onChange={(x) => set({ palette: x.target.value })} options={(["ironbow", "white_hot", "black_hot"] as const).map((v) => ({ value: v, label: t(`pal_${v}`) }))} />
        </Field>
        <Field label={t("spanLo")} hint={t("spanHint")}><Input type="number" value={f.lo} disabled={!can} onChange={(x) => set({ lo: x.target.value })} /></Field>
        <Field label={t("spanHi")}><Input type="number" value={f.hi} disabled={!can} onChange={(x) => set({ hi: x.target.value })} /></Field>
        <Field label={t("scale")} hint={t("scaleHint")}><Input type="number" step="any" value={f.scale} disabled={!can} onChange={(x) => set({ scale: x.target.value })} /></Field>
        <Field label={t("offset")}><Input type="number" step="any" value={f.offset} disabled={!can} onChange={(x) => set({ offset: x.target.value })} /></Field>
      </div>
      {can && (
        <>
          <Field label={t("changeNote")}><Input value={note} maxLength={500} onChange={(x) => setNote(x.target.value)} /></Field>
          {save.error && <p role="alert" className="rounded-md bg-bad-soft px-3 py-2 text-sm text-bad">{save.error.message}</p>}
          <div className="flex justify-end gap-2">
            <Button onClick={onDone}>{t("cancel")}</Button>
            <Button variant="primary" onClick={submit} loading={save.isPending} disabled={!form}>{t("save")}</Button>
          </div>
        </>
      )}
    </div>
  );
}

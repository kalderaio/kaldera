import { useState } from "react";
import { useSearchParams } from "react-router";
import { formatDateTime, useNotify } from "@openkaldera/app-sdk";
import { Button, ConfirmDialog, ErrorState, Field, Input, Loading, Select, Table, Tabs, Td, Textarea, Th, Toggle } from "@openkaldera/ui";
import { useDeleteFumarole, useDeleteInstrument, useFumaroles, useInstruments, useSaveFumarole, useSaveInstrument, useSaveThresholds, useThresholds, type ThresholdsInput } from "../api/client";
import { INSTRUMENT_KINDS, type Fumarole, type Instrument, type Thresholds } from "../api/schemas";
import { FormDialog } from "../shared/FormDialog";
import { GasPage, useGasPermissions, useGT, useVolcano, type Volcano } from "../shared/frame";
import { bearingText, num, Panel, SampleBadge } from "../shared/ui";
import { FumarolePlan } from "../visual/FumarolePlan";
import { bearingKm } from "../visual/PlumeMap";

type Tab = "instruments" | "fumaroles" | "thresholds";
const TABS: Tab[] = ["instruments", "fumaroles", "thresholds"];

export function SettingsPage() {
  const t = useGT();
  const { volcano } = useVolcano();
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.find((x) => x === params.get("tab")) ?? "instruments";
  const setTab = (x: Tab) => { const p = new URLSearchParams(params); p.set("tab", x); setParams(p, { replace: true }); };
  const can = useGasPermissions().can("gas.settings.update");
  return (
    <GasPage title={t("settingsTitle")} description={t("settingsDescription")}>
      {volcano && (
        <div className="flex flex-col gap-4">
          <Tabs label={t("settingsTitle")} panelId="gs-settings" value={tab} onChange={setTab} tabs={TABS.map((x) => ({ id: x, label: t(`tab_${x}`) }))} />
          <div role="tabpanel" id="gs-settings" aria-labelledby={`gs-settings-tab-${tab}`}>
            {tab === "instruments" && <Instruments volcano={volcano} can={can} />}
            {tab === "fumaroles" && <Fumaroles volcano={volcano} can={can} />}
            {tab === "thresholds" && <ThresholdsForm volcano={volcano} can={can} />}
          </div>
        </div>
      )}
    </GasPage>
  );
}

function Instruments({ volcano, can }: { volcano: Volcano; can: boolean }) {
  const t = useGT();
  const q = useInstruments(volcano.id);
  const [edit, setEdit] = useState<Instrument | "new" | null>(null);
  const [del, setDel] = useState<Instrument | null>(null);
  const rm = useDeleteInstrument();
  const notify = useNotify();
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Loading label={t("loading")} />;
  return (
    <Panel id="gs-ins" title={t("instrumentsTitle")} actions={can ? <Button size="sm" variant="primary" onClick={() => setEdit("new")}>{t("addInstrument")}</Button> : undefined}>
      <div className="overflow-x-auto">
        <Table label={t("instrumentsTitle")}>
          <thead><tr><Th>{t("name")}</Th><Th>{t("kind")}</Th><Th>{t("placement")}</Th><Th>{t("scanPlaneHead")}</Th><Th>{t("status")}</Th>{can && <Th><span className="sr-only">{t("actions")}</span></Th>}</tr></thead>
          <tbody>
            {q.data.map((i) => {
              const p = bearingKm(volcano.lon, volcano.lat, i.lon, i.lat);
              return (
                <tr key={i.id} className="border-t border-line">
                  <Td><span className="font-medium text-fg">{i.display_name}</span> <span className="text-xs text-fg-muted">{i.id}</span> {i.origin === "sample" && <SampleBadge />}</Td>
                  <Td>{t(`kind_${i.kind}`)}</Td>
                  <Td>{t("placedAt", { km: num(p.km, 1), dir: bearingText(p.deg) })}</Td>
                  <Td>{i.scan ? t("scanPlaneValue", { b: num(i.scan.plane_bearing_deg), lo: num(i.scan.min_angle_deg), hi: num(i.scan.max_angle_deg) }) : "—"}</Td>
                  <Td>{i.active ? t("active") : t("inactive")}</Td>
                  {can && (
                    <Td>
                      <div className="flex gap-1">
                        <Button size="sm" variant="ghost" onClick={() => setEdit(i)} aria-label={t("editNamed", { name: i.display_name })}>{t("edit")}</Button>
                        <Button size="sm" variant="ghost" onClick={() => setDel(i)} aria-label={t("deleteNamed", { name: i.display_name })}>{t("delete")}</Button>
                      </div>
                    </Td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </Table>
      </div>
      {edit && <InstrumentDialog volcano={volcano} current={edit === "new" ? undefined : edit} onClose={() => setEdit(null)} />}
      <ConfirmDialog open={!!del} title={t("deleteInstrument")} description={t("deleteInstrumentBody", { name: del?.display_name ?? "" })} confirmLabel={t("delete")} busy={rm.isPending} error={rm.error}
        onCancel={() => { rm.reset(); setDel(null); }} onConfirm={() => del && rm.mutate(del.id, { onSuccess: () => { notify({ type: "success", header: t("deleted") }); setDel(null); } })} />
    </Panel>
  );
}

function InstrumentDialog({ volcano, current, onClose }: { volcano: Volcano; current?: Instrument; onClose: () => void }) {
  const t = useGT();
  const notify = useNotify();
  const m = useSaveInstrument();
  const [id, setId] = useState(current?.id ?? "");
  const [kind, setKind] = useState<Instrument["kind"]>(current?.kind ?? "scanning_doas");
  const [name, setName] = useState(current?.display_name ?? "");
  const [lon, setLon] = useState(current?.lon.toString() ?? "");
  const [lat, setLat] = useState(current?.lat.toString() ?? "");
  const [elev, setElev] = useState(current?.elevation_m?.toString() ?? "");
  const [station, setStation] = useState(current?.station ?? "");
  const [active, setActive] = useState(current?.active ?? true);
  const [notes, setNotes] = useState(current?.notes ?? "");
  const g = current?.scan;
  const [plane, setPlane] = useState(g?.plane_bearing_deg.toString() ?? "");
  const [cone, setCone] = useState(g?.cone_deg.toString() ?? "90");
  const [minA, setMinA] = useState(g?.min_angle_deg.toString() ?? "-75");
  const [maxA, setMaxA] = useState(g?.max_angle_deg.toString() ?? "75");
  const [step, setStep] = useState(g?.step_deg.toString() ?? "3.6");
  const place = lon && lat && Number.isFinite(Number(lon)) && Number.isFinite(Number(lat)) ? bearingKm(volcano.lon, volcano.lat, Number(lon), Number(lat)) : null;
  const submit = () => m.mutate({
    id: current?.id,
    body: {
      ...(current ? {} : { id, kind, volcano_id: volcano.id }), display_name: name, lon: Number(lon), lat: Number(lat), elevation_m: elev === "" ? null : Number(elev), station: station || null, active, notes,
      ...(kind === "scanning_doas" ? { scan: { plane_bearing_deg: Number(plane), cone_deg: Number(cone), min_angle_deg: Number(minA), max_angle_deg: Number(maxA), step_deg: Number(step) } } : {}),
    },
  }, { onSuccess: () => { notify({ type: "success", header: t("saved") }); onClose(); } });
  return (
    <FormDialog open title={current ? t("editInstrument") : t("addInstrument")} submitLabel={t("save")} pending={m.isPending} error={m.error} onClose={onClose} onSubmit={submit}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t("instrumentId")} hint={current ? undefined : t("idHint")}><Input value={id} onChange={(e) => setId(e.target.value)} disabled={!!current} /></Field>
        <Field label={t("kind")}><Select value={kind} disabled={!!current} onChange={(e) => setKind(e.target.value as Instrument["kind"])} options={INSTRUMENT_KINDS.map((k) => ({ value: k, label: t(`kind_${k}`) }))} /></Field>
        <Field label={t("name")}><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label={t("seismicStation")} hint={t("seismicStationHint")}><Input value={station} onChange={(e) => setStation(e.target.value)} /></Field>
        <Field label={t("longitude")}><Input type="number" step="any" value={lon} onChange={(e) => setLon(e.target.value)} /></Field>
        <Field label={t("latitude")}><Input type="number" step="any" value={lat} onChange={(e) => setLat(e.target.value)} /></Field>
        <Field label={t("elevation")}><Input type="number" value={elev} onChange={(e) => setElev(e.target.value)} /></Field>
      </div>
      {place && <p className="text-sm text-fg-muted">{t("placedFrom", { km: num(place.km, 1), dir: bearingText(place.deg), volcano: volcano.name })}</p>}
      {kind === "scanning_doas" && (
        <fieldset className="grid gap-4 rounded-lg border border-line p-3 sm:grid-cols-3">
          <legend className="px-1 text-sm font-medium text-fg">{t("scanGeometry")}</legend>
          <Field label={t("planeBearing")} hint={t("planeBearingHint")}><Input type="number" min={0} max={360} value={plane} onChange={(e) => setPlane(e.target.value)} /></Field>
          <Field label={t("coneAngle")}><Input type="number" min={10} max={90} value={cone} onChange={(e) => setCone(e.target.value)} /></Field>
          <Field label={t("stepAngle")}><Input type="number" step="any" value={step} onChange={(e) => setStep(e.target.value)} /></Field>
          <Field label={t("minAngle")}><Input type="number" min={-90} max={0} value={minA} onChange={(e) => setMinA(e.target.value)} /></Field>
          <Field label={t("maxAngle")}><Input type="number" min={0} max={90} value={maxA} onChange={(e) => setMaxA(e.target.value)} /></Field>
        </fieldset>
      )}
      <Toggle checked={active} onChange={setActive}>{t("activeToggle")}</Toggle>
      <Field label={t("notes")}><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} /></Field>
    </FormDialog>
  );
}

function Fumaroles({ volcano, can }: { volcano: Volcano; can: boolean }) {
  const t = useGT();
  const q = useFumaroles(volcano.id);
  const [edit, setEdit] = useState<Fumarole | "new" | null>(null);
  const [del, setDel] = useState<Fumarole | null>(null);
  const rm = useDeleteFumarole();
  const notify = useNotify();
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Loading label={t("loading")} />;
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <Panel id="gs-fplan" title={t("planTitle")}>
        <FumarolePlan fumaroles={q.data} temps={{}} summit={volcano} />
      </Panel>
      <Panel id="gs-fum" title={t("fumarolesTitle")} actions={can ? <Button size="sm" variant="primary" onClick={() => setEdit("new")}>{t("addFumarole")}</Button> : undefined}>
        <div className="overflow-x-auto">
          <Table label={t("fumarolesTitle")}>
            <thead><tr><Th>{t("name")}</Th><Th>{t("field")}</Th><Th>{t("placement")}</Th>{can && <Th><span className="sr-only">{t("actions")}</span></Th>}</tr></thead>
            <tbody>
              {q.data.map((f) => {
                const p = bearingKm(volcano.lon, volcano.lat, f.lon, f.lat);
                return (
                  <tr key={f.id} className="border-t border-line">
                    <Td><span className="font-medium text-fg">{f.display_name}</span> {f.origin === "sample" && <SampleBadge />}</Td>
                    <Td>{f.field || "—"}</Td>
                    <Td>{t("placedAtM", { m: num(p.km * 1000), dir: bearingText(p.deg) })}</Td>
                    {can && (
                      <Td>
                        <div className="flex gap-1">
                          <Button size="sm" variant="ghost" onClick={() => setEdit(f)} aria-label={t("editNamed", { name: f.display_name })}>{t("edit")}</Button>
                          <Button size="sm" variant="ghost" onClick={() => setDel(f)} aria-label={t("deleteNamed", { name: f.display_name })}>{t("delete")}</Button>
                        </div>
                      </Td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </div>
      </Panel>
      {edit && <FumaroleDialog volcano={volcano} current={edit === "new" ? undefined : edit} onClose={() => setEdit(null)} />}
      <ConfirmDialog open={!!del} title={t("deleteFumarole")} description={t("deleteFumaroleBody", { name: del?.display_name ?? "" })} confirmLabel={t("delete")} busy={rm.isPending} error={rm.error}
        onCancel={() => { rm.reset(); setDel(null); }} onConfirm={() => del && rm.mutate(del.id, { onSuccess: () => { notify({ type: "success", header: t("deleted") }); setDel(null); } })} />
    </div>
  );
}

function FumaroleDialog({ volcano, current, onClose }: { volcano: Volcano; current?: Fumarole; onClose: () => void }) {
  const t = useGT();
  const notify = useNotify();
  const m = useSaveFumarole();
  const [name, setName] = useState(current?.display_name ?? "");
  const [field, setField] = useState(current?.field ?? "");
  const [lon, setLon] = useState(current?.lon.toString() ?? "");
  const [lat, setLat] = useState(current?.lat.toString() ?? "");
  const [notes, setNotes] = useState(current?.notes ?? "");
  const submit = () => m.mutate({ id: current?.id, body: { ...(current ? {} : { volcano_id: volcano.id }), display_name: name, field, lon: Number(lon), lat: Number(lat), notes } },
    { onSuccess: () => { notify({ type: "success", header: t("saved") }); onClose(); } });
  return (
    <FormDialog open title={current ? t("editFumarole") : t("addFumarole")} submitLabel={t("save")} pending={m.isPending} error={m.error} onClose={onClose} onSubmit={submit}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t("name")}><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label={t("field")} hint={t("fieldHint")}><Input value={field} onChange={(e) => setField(e.target.value)} /></Field>
        <Field label={t("longitude")}><Input type="number" step="any" value={lon} onChange={(e) => setLon(e.target.value)} /></Field>
        <Field label={t("latitude")}><Input type="number" step="any" value={lat} onChange={(e) => setLat(e.target.value)} /></Field>
      </div>
      <Field label={t("notes")}><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} /></Field>
    </FormDialog>
  );
}

function ThresholdsForm({ volcano, can }: { volcano: Volcano; can: boolean }) {
  const t = useGT();
  const q = useThresholds(volcano.id);
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Loading label={t("loading")} />;
  return <ThresholdsEditor key={q.data.updated_at ?? "defaults"} th={q.data} volcano={volcano} can={can} />;
}

const FIELDS: { key: keyof ThresholdsInput; unit: string; optional?: boolean; step?: string }[] = [
  { key: "flux_watch_t_d", unit: "t/d" }, { key: "flux_warning_t_d", unit: "t/d" }, { key: "flux_window_h", unit: "h" }, { key: "min_good_scans", unit: "" },
  { key: "co2_so2_jump", unit: "×", step: "0.1" }, { key: "co2_so2_warning", unit: "", optional: true, step: "0.1" }, { key: "h2s_so2_jump", unit: "×", optional: true, step: "0.1" },
  { key: "ratio_window_h", unit: "h" }, { key: "baseline_days", unit: "d" },
];

function ThresholdsEditor({ th, volcano, can }: { th: Thresholds; volcano: Volcano; can: boolean }) {
  const t = useGT();
  const notify = useNotify();
  const m = useSaveThresholds();
  const [v, setV] = useState<Record<string, string>>(Object.fromEntries(FIELDS.map((f) => [f.key, th[f.key] === null ? "" : String(th[f.key])])));
  const nv = (k: string) => (v[k] === "" ? null : Number(v[k]));
  const submit = () => {
    const body = Object.fromEntries(FIELDS.map((f) => [f.key, nv(f.key)])) as ThresholdsInput;
    m.mutate({ volcano: volcano.id, body }, { onSuccess: () => notify({ type: "success", header: t("saved") }) });
  };
  return (
    <Panel id="gs-th" title={t("thresholdsTitle", { volcano: volcano.name })} actions={<span className="text-xs text-fg-muted">{th.defaults_in_use ? t("defaultsInUse") : t("updatedBy", { by: th.updated_by, when: th.updated_at ? formatDateTime(th.updated_at) : "" })}</span>}>
      <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); submit(); }} noValidate>
        <p className="text-sm text-fg-muted">{t("thresholdsRead", { watch: v.flux_watch_t_d || "—", warning: v.flux_warning_t_d || "—", window: v.flux_window_h || "—", n: v.min_good_scans || "—", jump: v.co2_so2_jump || "—", base: v.baseline_days || "—" })}</p>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {FIELDS.map((f) => (
            <Field key={f.key} label={f.unit ? `${t(`th_${f.key}`)} (${f.unit})` : t(`th_${f.key}`)} hint={f.optional ? t("optionalBlank") : undefined}>
              <Input type="number" inputMode="decimal" step={f.step ?? "1"} value={v[f.key]} disabled={!can} onChange={(e) => setV({ ...v, [f.key]: e.target.value })} />
            </Field>
          ))}
        </div>
        {m.error ? <p role="alert" className="rounded-md bg-bad-soft px-3 py-2 text-sm text-bad">{m.error.message}</p> : null}
        {can && <div><Button type="submit" variant="primary" loading={m.isPending}>{t("saveThresholds")}</Button></div>}
        <p className="text-xs text-fg-muted">{t("thresholdsAlarms")}</p>
      </form>
    </Panel>
  );
}

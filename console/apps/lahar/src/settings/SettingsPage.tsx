import { useState, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { useNotify } from "@openkaldera/app-sdk";
import { hasGeo, useNetwork } from "@openkaldera/registry";
import { Button, Checkbox, ConfirmDialog, Container, EmptyState, ErrorState, Field, IconButton, Input, ListFilter, Loading, Select, tabId, Tabs, Textarea, textMatches, Toggle, useNow } from "@openkaldera/ui";
import {
  useDeleteDetector, useDeleteGauge, useDeletePoint, useDeleteRiver, useSaveDetector, useSaveGauge, useSavePoint, useSaveRiver, useSaveThresholds, useSaveWarningSetup,
  type DetectorInput, type GaugeInput, type PointInput, type RiverInput,
} from "../api/client";
import { useBroadcastGroups, useBroadcastTemplates } from "../api/broadcast";
import { DEPOSIT_SOURCES, DETECTOR_KINDS, POINT_KINDS, type Detector, type DownstreamPoint, type Gauge, type River, type Thresholds } from "../api/schemas";
import { parseGeometry, toGeoJSON } from "../model/geo";
import { useCameras } from "../shared/cameras";
import { FormDialog } from "../shared/FormDialog";
import { LaharPage, useLaharPermissions, useLT } from "../shared/frame";
import { RiverSchematic } from "../shared/RiverSchematic";
import { km, pointKindLabel, volume } from "../shared/ui";
import { riverGauges, useLaharData, type LaharData } from "../shared/useLaharData";
import { fromLocal, toLocal } from "../events/LaharDialog";

const TABS = ["rivers", "points", "gauges", "detectors", "thresholds", "warnings"] as const;
type Tab = (typeof TABS)[number];
const PANEL = "lh-settings";
const num = (v: string) => (v.trim() === "" ? null : Number(v));
const str = (v: number | null | undefined) => (v === null || v === undefined ? "" : String(v));

export function SettingsPage() {
  const t = useLT();
  const perms = useLaharPermissions();
  const q = useLaharData();
  const [params, setParams] = useSearchParams();
  const tab = (TABS as readonly string[]).includes(params.get("tab") ?? "") ? (params.get("tab") as Tab) : "rivers";
  const setTab = (v: Tab) => {
    const p = new URLSearchParams(params);
    p.set("tab", v);
    setParams(p, { replace: true });
  };
  let body: ReactNode;
  if (!perms.pending && !perms.can("lahar.settings.update")) body = <EmptyState title={t("settingsDenied")} description={t("settingsDeniedBody")} headingLevel={2} />;
  else if (q.noVolcano) body = <EmptyState title={t("noVolcano")} description={t("noVolcanoBody")} headingLevel={2} />;
  else if (q.error) body = <ErrorState error={q.error} onRetry={q.refetch} />;
  else if (q.pending || !q.data) body = <Loading label={t("loading")} />;
  else {
    const d = q.data;
    body = (
      <div className="flex flex-col gap-4">
        <Tabs label={t("settingsSections")} tabs={TABS.map((id) => ({ id, label: t(`tab_${id}`) }))} value={tab} onChange={setTab} panelId={PANEL} />
        <div role="tabpanel" id={PANEL} aria-labelledby={tabId(PANEL, tab)}>
          {tab === "rivers" && <RiversTab d={d} />}
          {tab === "points" && <RiverScoped d={d}>{(r) => <PointsTab d={d} river={r} />}</RiverScoped>}
          {tab === "gauges" && <GaugesTab d={d} />}
          {tab === "detectors" && <RiverScoped d={d}>{(r) => <DetectorsTab d={d} river={r} />}</RiverScoped>}
          {tab === "thresholds" && <RiverScoped d={d}>{(r) => <ThresholdsTab key={r.id} river={r} />}</RiverScoped>}
          {tab === "warnings" && <RiverScoped d={d}>{(r) => <WarningsTab key={r.id} river={r} />}</RiverScoped>}
        </div>
      </div>
    );
  }
  return (
    <LaharPage title={t("settingsTitle")} description={t("settingsDescription")}>
      {body}
    </LaharPage>
  );
}

/** Tabs about one river: the river picker, then the tab. */
function RiverScoped({ d, children }: { d: LaharData; children: (r: River) => ReactNode }) {
  const t = useLT();
  const [params, setParams] = useSearchParams();
  if (d.rivers.length === 0) return <EmptyState title={t("noRivers")} description={t("addRiverFirst")} headingLevel={2} />;
  const river = d.rivers.find((r) => r.id === params.get("river")) ?? d.rivers[0]!;
  return (
    <div className="flex flex-col gap-4">
      <div className="w-full sm:w-64">
        <Field label={t("river")}>
          <Select
            value={river.id}
            onChange={(e) => {
              const p = new URLSearchParams(params);
              p.set("river", e.target.value);
              setParams(p, { replace: true });
            }}
            options={d.rivers.map((r) => ({ value: r.id, label: r.display_name }))}
          />
        </Field>
      </div>
      {children(river)}
    </div>
  );
}

function useDeleter<T>(del: { mutate: (id: string, o: { onSuccess: () => void }) => void; isPending: boolean; error: unknown; reset: () => void }, done: string) {
  const notify = useNotify();
  const [target, setTarget] = useState<T | null>(null);
  return {
    target,
    ask: (x: T) => {
      del.reset();
      setTarget(x);
    },
    cancel: () => setTarget(null),
    run: (id: string) => del.mutate(id, { onSuccess: () => { notify({ type: "success", header: done }); setTarget(null); } }),
    busy: del.isPending,
    error: del.error,
  };
}

function RowActions({ name, onEdit, onDelete }: { name: string; onEdit: () => void; onDelete: () => void }) {
  const t = useLT();
  return (
    <div className="flex justify-end gap-1">
      <IconButton label={t("editNamed", { name })} icon={Pencil} onClick={onEdit} />
      <IconButton label={t("deleteNamed", { name })} icon={Trash2} onClick={onDelete} />
    </div>
  );
}

function Table({ caption, head, children }: { caption: string; head: string[]; children: ReactNode }) {
  const t = useLT();
  return (
    <div className="max-h-[70dvh] overflow-auto">
      <table className="w-full min-w-[640px] text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="text-left text-xs text-fg-muted">
          <tr className="border-b border-line">
            {head.map((h, i) => <th key={i} scope="col" className="py-2 pe-3 font-medium">{h || <span className="sr-only">{t("colActions")}</span>}</th>)}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

// Rivers

function RiversTab({ d }: { d: LaharData }) {
  const t = useLT();
  const del = useDeleter<River>(useDeleteRiver(), t("riverDeleted"));
  const [edit, setEdit] = useState<River | "new" | null>(null);
  return (
    <Container title={t("riversTitle")} description={t("riversDescription")} actions={<Button variant="primary" onClick={() => setEdit("new")}><Plus className="size-4" />{t("addRiver")}</Button>}>
      {d.rivers.length === 0 ? (
        <EmptyState title={t("noRivers")} description={t("noRiversBody")} />
      ) : (
        <Table caption={t("riversTitle")} head={[t("river"), t("sector"), t("deposit"), t("pointsCount"), t("detectorsCount"), ""]}>
          {d.rivers.map((r) => (
            <tr key={r.id} className="border-b border-line last:border-0">
              <td className="py-2 pe-3 font-medium text-fg">{r.display_name}</td>
              <td className="py-2 pe-3">{r.sector}</td>
              <td className="py-2 pe-3 tabular-nums">{r.deposit.volume_m3 === null ? t("depositUnknown") : `${volume(r.deposit.volume_m3)} m³ · ${t(`source_${r.deposit.source}`)}`}</td>
              <td className="py-2 pe-3 tabular-nums">{d.points.filter((p) => p.river_id === r.id).length}</td>
              <td className="py-2 pe-3 tabular-nums">{d.detectors.filter((x) => x.river_id === r.id).length}</td>
              <td className="py-2"><RowActions name={r.display_name} onEdit={() => setEdit(r)} onDelete={() => del.ask(r)} /></td>
            </tr>
          ))}
        </Table>
      )}
      {edit && <RiverDialog d={d} river={edit === "new" ? null : edit} onClose={() => setEdit(null)} />}
      <ConfirmDialog
        open={!!del.target}
        title={t("deleteRiverTitle", { name: del.target?.display_name ?? "" })}
        description={t("deleteRiverBody")}
        confirmLabel={t("delete")}
        busy={del.busy} error={del.error}
        onCancel={del.cancel}
        onConfirm={() => del.target && del.run(del.target.id)}
      />
    </Container>
  );
}

function RiverDialog({ d, river, onClose }: { d: LaharData; river: River | null; onClose: () => void }) {
  const t = useLT();
  const notify = useNotify();
  const save = useSaveRiver();
  const [f, setF] = useState({
    name: river?.display_name ?? "",
    sector: river?.sector ?? "",
    channel: river ? toGeoJSON(river.channel, "LineString") : "",
    catchment: river ? toGeoJSON(river.catchment, "Polygon") : "",
    volume: str(river?.deposit.volume_m3),
    source: river?.deposit.source ?? "estimate",
    asOf: toLocal(river?.deposit.as_of ?? null),
    note: river?.deposit.note ?? "",
  });
  const [tried, setTried] = useState(false);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF({ ...f, [k]: v });
  const channel = parseGeometry(f.channel, "LineString");
  const catchment = parseGeometry(f.catchment, "Polygon");
  const errs = {
    name: tried && !f.name.trim() ? t("errRequired") : null,
    channel: tried && !channel ? t("errLine") : null,
    catchment: tried && !catchment ? t("errPolygon") : null,
  };
  const submit = () => {
    setTried(true);
    if (!f.name.trim() || !channel || !catchment) return;
    const body: RiverInput = { display_name: f.name.trim(), channel, catchment, deposit: { volume_m3: num(f.volume), source: f.source, as_of: fromLocal(f.asOf), note: f.note } };
    if (f.sector.trim()) body.sector = f.sector.trim();
    if (!river) body.volcano_id = d.volcano.id;
    save.mutate({ id: river?.id, body }, { onSuccess: () => { notify({ type: "success", header: t("riverSaved") }); onClose(); } });
  };
  return (
    <FormDialog open title={river ? t("editRiver") : t("addRiver")} description={t("riverDialogHelp")} submitLabel={t("save")} pending={save.isPending} error={save.error} onClose={onClose} onSubmit={submit}>
      <div className="grid gap-4 sm:grid-cols-[2fr_1fr]">
        <Field label={t("displayName")} error={errs.name}><Input value={f.name} maxLength={80} onChange={(e) => set("name", e.target.value)} /></Field>
        <Field label={t("sector")} hint={t("sectorHint")}><Input value={f.sector} maxLength={8} onChange={(e) => set("sector", e.target.value)} /></Field>
      </div>
      <Field label={t("channelGeo")} hint={t("channelGeoHint")} error={errs.channel}><Textarea rows={3} value={f.channel} onChange={(e) => set("channel", e.target.value)} className="font-mono text-xs" /></Field>
      <Field label={t("catchmentGeo")} hint={t("catchmentGeoHint")} error={errs.catchment}><Textarea rows={3} value={f.catchment} onChange={(e) => set("catchment", e.target.value)} className="font-mono text-xs" /></Field>
      <fieldset className="grid gap-4 sm:grid-cols-3">
        <legend className="mb-1.5 text-xs font-medium text-fg">{t("deposit")}</legend>
        <Field label={t("volumeM3")}><Input type="number" min={0} inputMode="numeric" value={f.volume} onChange={(e) => set("volume", e.target.value)} /></Field>
        <Field label={t("depositSource")}><Select value={f.source} onChange={(e) => set("source", e.target.value as typeof f.source)} options={DEPOSIT_SOURCES.map((s) => ({ value: s, label: t(`source_${s}`) }))} /></Field>
        <Field label={t("asOf")}><Input type="datetime-local" value={f.asOf} onChange={(e) => set("asOf", e.target.value)} /></Field>
      </fieldset>
      <Field label={t("notes")}><Input value={f.note} maxLength={500} onChange={(e) => set("note", e.target.value)} /></Field>
    </FormDialog>
  );
}

// Downstream points

function PointsTab({ d, river }: { d: LaharData; river: River }) {
  const t = useLT();
  const now = useNow(60_000);
  const del = useDeleter<DownstreamPoint>(useDeletePoint(), t("pointDeleted"));
  const [edit, setEdit] = useState<DownstreamPoint | "new" | null>(null);
  const points = d.points.filter((p) => p.river_id === river.id);
  return (
    <Container title={t("pointsTitle", { river: river.display_name })} description={t("pointsDescription")} actions={<Button variant="primary" onClick={() => setEdit("new")}><Plus className="size-4" />{t("addPoint")}</Button>}>
      <RiverSchematic river={river} detectors={d.detectors.filter((x) => x.river_id === river.id)} detectorStatus={d.overview.detectors} points={points} gauges={riverGauges(d, river.id)} event={null} now={now} />
      {points.length === 0 ? (
        <EmptyState title={t("noPoints")} description={t("noPointsBody")} />
      ) : (
        <Table caption={t("pointsTitle", { river: river.display_name })} head={[t("place"), t("kind"), t("distance"), t("populationCol"), ""]}>
          {points.map((p) => (
            <tr key={p.id} className="border-b border-line last:border-0">
              <td className="py-2 pe-3 font-medium text-fg">{p.display_name}</td>
              <td className="py-2 pe-3">{pointKindLabel(t, p.kind)}</td>
              <td className="py-2 pe-3 tabular-nums">{t("kmShort", { km: km(p.distance_km) })}</td>
              <td className="py-2 pe-3 tabular-nums">{p.population ?? "–"}</td>
              <td className="py-2"><RowActions name={p.display_name} onEdit={() => setEdit(p)} onDelete={() => del.ask(p)} /></td>
            </tr>
          ))}
        </Table>
      )}
      {edit && <PointDialog river={river} point={edit === "new" ? null : edit} onClose={() => setEdit(null)} />}
      <ConfirmDialog open={!!del.target} title={t("deleteNamedTitle", { name: del.target?.display_name ?? "" })} confirmLabel={t("delete")} busy={del.busy} error={del.error} onCancel={del.cancel} onConfirm={() => del.target && del.run(del.target.id)} />
    </Container>
  );
}

function PointDialog({ river, point, onClose }: { river: River; point: DownstreamPoint | null; onClose: () => void }) {
  const t = useLT();
  const notify = useNotify();
  const save = useSavePoint();
  const [f, setF] = useState({ name: point?.display_name ?? "", kind: point?.kind ?? "village", km: str(point?.distance_km), population: str(point?.population), note: point?.note ?? "" });
  const [tried, setTried] = useState(false);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF({ ...f, [k]: v });
  const kmv = num(f.km);
  const errs = { name: tried && !f.name.trim() ? t("errRequired") : null, km: tried && (kmv === null || kmv < 0 || kmv > 150) ? t("errKm") : null };
  const submit = () => {
    setTried(true);
    if (!f.name.trim() || kmv === null || kmv < 0 || kmv > 150) return;
    const body: PointInput = { river_id: river.id, display_name: f.name.trim(), kind: f.kind, distance_km: kmv, population: num(f.population), note: f.note };
    save.mutate({ id: point?.id, body }, { onSuccess: () => { notify({ type: "success", header: t("pointSaved") }); onClose(); } });
  };
  return (
    <FormDialog open title={point ? t("editPoint") : t("addPoint")} description={t("pointDialogHelp", { river: river.display_name })} submitLabel={t("save")} pending={save.isPending} error={save.error} onClose={onClose} onSubmit={submit}>
      <Field label={t("displayName")} error={errs.name}><Input value={f.name} maxLength={80} onChange={(e) => set("name", e.target.value)} /></Field>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={t("kind")}><Select value={f.kind} onChange={(e) => set("kind", e.target.value as typeof f.kind)} options={POINT_KINDS.map((k) => ({ value: k, label: pointKindLabel(t, k) }))} /></Field>
        <Field label={t("distanceKm")} error={errs.km}><Input type="number" min={0} max={150} step={0.1} inputMode="decimal" value={f.km} onChange={(e) => set("km", e.target.value)} /></Field>
        <Field label={t("populationCol")}><Input type="number" min={0} inputMode="numeric" value={f.population} onChange={(e) => set("population", e.target.value)} /></Field>
      </div>
      <Field label={t("notes")}><Input value={f.note} maxLength={500} onChange={(e) => set("note", e.target.value)} /></Field>
    </FormDialog>
  );
}

// Gauges

function useSiteOptions() {
  const net = useNetwork();
  const t = useLT();
  const sites = (net.data?.sites ?? []).filter((s) => hasGeo(s.placement));
  return { sites, options: [{ value: "", label: t("noSite") }, ...sites.map((s) => ({ value: s.id, label: s.display_name }))] };
}

function GaugesTab({ d }: { d: LaharData }) {
  const t = useLT();
  const del = useDeleter<Gauge>(useDeleteGauge(), t("gaugeDeleted"));
  const [edit, setEdit] = useState<Gauge | "new" | null>(null);
  const [query, setQuery] = useState("");
  return (
    <Container title={t("gaugesTitle")} description={t("gaugesDescription")} actions={<><ListFilter count={d.gauges.length} value={query} onChange={setQuery} /><Button variant="primary" onClick={() => setEdit("new")}><Plus className="size-4" />{t("addGauge")}</Button></>}>
      <Table caption={t("gaugesTitle")} head={[t("gauge"), t("registryLink"), t("telemetry"), t("rivers"), t("active"), ""]}>
        {d.gauges.filter((g) => textMatches(query, `${g.display_name} ${g.siteName ?? ""} ${g.station ?? ""}`)).map((g) => (
          <tr key={g.id} className="border-b border-line last:border-0">
            <td className="py-2 pe-3 font-medium text-fg">{g.display_name}</td>
            <td className="py-2 pe-3">{g.site_id ? (g.siteName ?? g.site_id) : t("notInRegistry")}</td>
            <td className="py-2 pe-3 font-mono text-xs">{g.station && g.channel ? `${g.station} · ${g.channel}` : t("telemetryNone")}</td>
            <td className="py-2 pe-3">{g.river_ids.map((id) => d.rivers.find((r) => r.id === id)?.display_name ?? id).join(", ") || t("unassigned")}</td>
            <td className="py-2 pe-3">{g.active ? t("yes") : t("no")}</td>
            <td className="py-2"><RowActions name={g.display_name} onEdit={() => setEdit(g)} onDelete={() => del.ask(g)} /></td>
          </tr>
        ))}
      </Table>
      {edit && <GaugeDialog d={d} gauge={edit === "new" ? null : edit} onClose={() => setEdit(null)} />}
      <ConfirmDialog open={!!del.target} title={t("deleteNamedTitle", { name: del.target?.display_name ?? "" })} description={t("deleteGaugeBody")} confirmLabel={t("delete")} busy={del.busy} error={del.error} onCancel={del.cancel} onConfirm={() => del.target && del.run(del.target.id)} />
    </Container>
  );
}

function GaugeDialog({ d, gauge, onClose }: { d: LaharData; gauge: Gauge | null; onClose: () => void }) {
  const t = useLT();
  const notify = useNotify();
  const save = useSaveGauge();
  const { sites, options } = useSiteOptions();
  const [f, setF] = useState({
    name: gauge?.display_name ?? "", site: gauge?.site_id ?? "", instrument: gauge?.instrument_id ?? "", station: gauge?.station ?? "", channel: gauge?.channel ?? "",
    lon: str(gauge?.lon), lat: str(gauge?.lat), elevation: str(gauge?.elevation_m), rivers: gauge?.river_ids ?? [], active: gauge?.active ?? true,
  });
  const [tried, setTried] = useState(false);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const pickSite = (id: string) => {
    const s = sites.find((x) => x.id === id);
    setF((x) => ({ ...x, site: id, ...(s && hasGeo(s.placement) ? { lon: String(s.placement.lon), lat: String(s.placement.lat) } : {}) }));
  };
  const lon = num(f.lon);
  const lat = num(f.lat);
  const errs = { name: tried && !f.name.trim() ? t("errRequired") : null, pos: tried && (lon === null || lat === null) ? t("errPosition") : null };
  const submit = () => {
    setTried(true);
    if (!f.name.trim() || lon === null || lat === null) return;
    const body: GaugeInput = { display_name: f.name.trim(), site_id: f.site || null, instrument_id: f.instrument || null, station: f.station || null, channel: f.channel || null, lon, lat, elevation_m: num(f.elevation), river_ids: f.rivers, active: f.active };
    save.mutate({ id: gauge?.id, body }, { onSuccess: () => { notify({ type: "success", header: t("gaugeSaved") }); onClose(); } });
  };
  return (
    <FormDialog open title={gauge ? t("editGauge") : t("addGauge")} description={t("gaugeDialogHelp")} submitLabel={t("save")} pending={save.isPending} error={save.error} onClose={onClose} onSubmit={submit}>
      <Field label={t("displayName")} error={errs.name}><Input value={f.name} maxLength={80} onChange={(e) => set("name", e.target.value)} /></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t("registrySite")} hint={t("registrySiteHint")}><Select value={f.site} onChange={(e) => pickSite(e.target.value)} options={options} /></Field>
        <Field label={t("registryInstrument")}><Input value={f.instrument} maxLength={80} onChange={(e) => set("instrument", e.target.value)} /></Field>
        <Field label={t("station")} hint={t("telemetryHint")}><Input value={f.station} maxLength={80} onChange={(e) => set("station", e.target.value)} /></Field>
        <Field label={t("channel")}><Input value={f.channel} maxLength={80} onChange={(e) => set("channel", e.target.value)} /></Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={t("lon")} error={errs.pos}><Input type="number" step="any" inputMode="decimal" value={f.lon} onChange={(e) => set("lon", e.target.value)} /></Field>
        <Field label={t("lat")}><Input type="number" step="any" inputMode="decimal" value={f.lat} onChange={(e) => set("lat", e.target.value)} /></Field>
        <Field label={t("elevation")}><Input type="number" inputMode="numeric" value={f.elevation} onChange={(e) => set("elevation", e.target.value)} /></Field>
      </div>
      <fieldset>
        <legend className="mb-1.5 text-xs font-medium text-fg">{t("riversServed")}</legend>
        <div className="grid grid-cols-2 gap-1 sm:grid-cols-3">
          {d.rivers.map((r) => (
            <Checkbox key={r.id} checked={f.rivers.includes(r.id)} onChange={(on) => set("rivers", on ? [...f.rivers, r.id] : f.rivers.filter((x) => x !== r.id))}>{r.display_name}</Checkbox>
          ))}
        </div>
      </fieldset>
      <Toggle checked={f.active} onChange={(v) => set("active", v)}>{t("activeHint")}</Toggle>
    </FormDialog>
  );
}

// Detectors

function DetectorsTab({ d, river }: { d: LaharData; river: River }) {
  const t = useLT();
  const now = useNow(60_000);
  const del = useDeleter<Detector>(useDeleteDetector(), t("detectorDeleted"));
  const [edit, setEdit] = useState<Detector | "new" | null>(null);
  const dets = d.detectors.filter((x) => x.river_id === river.id);
  return (
    <Container title={t("detectorsTitle", { river: river.display_name })} description={t("detectorsDescription")} actions={<Button variant="primary" onClick={() => setEdit("new")}><Plus className="size-4" />{t("addDetector")}</Button>}>
      <RiverSchematic river={river} detectors={dets} detectorStatus={d.overview.detectors} points={d.points.filter((p) => p.river_id === river.id)} gauges={riverGauges(d, river.id)} event={null} now={now} />
      {dets.length === 0 ? (
        <EmptyState title={t("noDetectors")} description={t("noDetectorsBody")} />
      ) : (
        <Table caption={t("detectorsTitle", { river: river.display_name })} head={[t("detector"), t("kind"), t("distance"), t("telemetry"), t("active"), ""]}>
          {dets.map((x) => (
            <tr key={x.id} className="border-b border-line last:border-0">
              <td className="py-2 pe-3 font-medium text-fg">{x.display_name}</td>
              <td className="py-2 pe-3">{t(`kind_${x.kind}`)}</td>
              <td className="py-2 pe-3 tabular-nums">{t("kmShort", { km: km(x.distance_km) })}</td>
              <td className="py-2 pe-3 font-mono text-xs">{x.station && x.channel ? `${x.station} · ${x.channel}` : t("telemetryNone")}</td>
              <td className="py-2 pe-3">{x.active ? t("yes") : t("no")}</td>
              <td className="py-2"><RowActions name={x.display_name} onEdit={() => setEdit(x)} onDelete={() => del.ask(x)} /></td>
            </tr>
          ))}
        </Table>
      )}
      {edit && <DetectorDialog river={river} detector={edit === "new" ? null : edit} onClose={() => setEdit(null)} />}
      <ConfirmDialog open={!!del.target} title={t("deleteNamedTitle", { name: del.target?.display_name ?? "" })} description={t("deleteDetectorBody")} confirmLabel={t("delete")} busy={del.busy} error={del.error} onCancel={del.cancel} onConfirm={() => del.target && del.run(del.target.id)} />
    </Container>
  );
}

function DetectorDialog({ river, detector, onClose }: { river: River; detector: Detector | null; onClose: () => void }) {
  const t = useLT();
  const notify = useNotify();
  const save = useSaveDetector();
  const { options } = useSiteOptions();
  const cams = useCameras();
  const [f, setF] = useState({
    name: detector?.display_name ?? "", kind: detector?.kind ?? "afm", km: str(detector?.distance_km), site: detector?.site_id ?? "", station: detector?.station ?? "", channel: detector?.channel ?? "",
    camera: detector?.camera ?? "", cctv: detector?.cctv_url ?? "", active: detector?.active ?? true,
  });
  const [tried, setTried] = useState(false);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF({ ...f, [k]: v });
  const kmv = num(f.km);
  const errs = { name: tried && !f.name.trim() ? t("errRequired") : null, km: tried && (kmv === null || kmv < 0 || kmv > 150) ? t("errKm") : null };
  const submit = () => {
    setTried(true);
    if (!f.name.trim() || kmv === null || kmv < 0 || kmv > 150) return;
    const body: DetectorInput = { river_id: river.id, display_name: f.name.trim(), kind: f.kind, distance_km: kmv, site_id: f.site || null, station: f.station || null, channel: f.channel || null, camera: f.camera || null, cctv_url: f.cctv || null, active: f.active };
    save.mutate({ id: detector?.id, body }, { onSuccess: () => { notify({ type: "success", header: t("detectorSaved") }); onClose(); } });
  };
  return (
    <FormDialog open title={detector ? t("editDetector") : t("addDetector")} description={t("detectorDialogHelp", { river: river.display_name })} submitLabel={t("save")} pending={save.isPending} error={save.error} onClose={onClose} onSubmit={submit}>
      <Field label={t("displayName")} error={errs.name}><Input value={f.name} maxLength={80} onChange={(e) => set("name", e.target.value)} /></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t("kind")}><Select value={f.kind} onChange={(e) => set("kind", e.target.value as typeof f.kind)} options={DETECTOR_KINDS.map((k) => ({ value: k, label: t(`kind_${k}`) }))} /></Field>
        <Field label={t("distanceKm")} error={errs.km}><Input type="number" min={0} max={150} step={0.1} inputMode="decimal" value={f.km} onChange={(e) => set("km", e.target.value)} /></Field>
        <Field label={t("registrySite")}><Select value={f.site} onChange={(e) => set("site", e.target.value)} options={options} /></Field>
        <Field label={t("camera")}><Select value={f.camera} onChange={(e) => set("camera", e.target.value)} options={[{ value: "", label: t("nearestAuto") }, ...cams.map((c) => ({ value: c.key, label: `${c.name} · ${c.place}` }))]} /></Field>
        <Field label={t("station")} hint={t("telemetryHint")}><Input value={f.station} maxLength={200} onChange={(e) => set("station", e.target.value)} /></Field>
        <Field label={t("channel")}><Input value={f.channel} maxLength={200} onChange={(e) => set("channel", e.target.value)} /></Field>
      </div>
      <Field label={t("cctvUrl")} hint={t("cctvHint")}><Input type="url" value={f.cctv} maxLength={500} onChange={(e) => set("cctv", e.target.value)} /></Field>
      <Toggle checked={f.active} onChange={(v) => set("active", v)}>{t("activeHint")}</Toggle>
    </FormDialog>
  );
}

// Thresholds

type PairKey = "rain_1h_mm" | "rain_3h_mm" | "rain_24h_mm" | "event_total_mm";
const PAIRS: PairKey[] = ["rain_1h_mm", "rain_3h_mm", "rain_24h_mm", "event_total_mm"];

function ThresholdsTab({ river }: { river: River }) {
  const t = useLT();
  const notify = useNotify();
  const save = useSaveThresholds();
  const th = river.thresholds;
  const [f, setF] = useState<Record<string, string>>(() => ({
    ...Object.fromEntries(PAIRS.flatMap((k) => [[`${k}.watch`, String(th[k].watch)], [`${k}.warning`, String(th[k].warning)]])),
    "id.watch.a": String(th.id_curve.watch.a), "id.watch.b": String(th.id_curve.watch.b), "id.warning.a": String(th.id_curve.warning.a), "id.warning.b": String(th.id_curve.warning.b),
    "flow.watch": String(th.flow.watch), "flow.detection": String(th.flow.detection), "flow.min": String(th.flow.min_duration_s),
  }));
  const v = (k: string) => Number(f[k]);
  const input = (k: string, label: string, step = "1") => (
    <Field label={label}><Input type="number" step={step} min={0} inputMode="decimal" value={f[k] ?? ""} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></Field>
  );
  const submit = () => {
    const body: Thresholds = {
      rain_1h_mm: { watch: v("rain_1h_mm.watch"), warning: v("rain_1h_mm.warning") },
      rain_3h_mm: { watch: v("rain_3h_mm.watch"), warning: v("rain_3h_mm.warning") },
      rain_24h_mm: { watch: v("rain_24h_mm.watch"), warning: v("rain_24h_mm.warning") },
      event_total_mm: { watch: v("event_total_mm.watch"), warning: v("event_total_mm.warning") },
      id_curve: { watch: { a: v("id.watch.a"), b: v("id.watch.b") }, warning: { a: v("id.warning.a"), b: v("id.warning.b") } },
      flow: { watch: v("flow.watch"), detection: v("flow.detection"), min_duration_s: v("flow.min") },
    };
    save.mutate({ id: river.id, body }, { onSuccess: () => notify({ type: "success", header: t("thresholdsSaved", { river: river.display_name }) }) });
  };
  return (
    <Container title={t("thresholdsOf", { river: river.display_name })} description={t("thresholdsHelp")}>
      <form onSubmit={(e) => { e.preventDefault(); submit(); }} className="flex flex-col gap-5" noValidate>
        <fieldset className="grid gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <legend className="type-subheading mb-2 text-fg">{t("rainThresholds")}</legend>
          {PAIRS.map((k) => (
            <div key={k} className="grid grid-cols-2 gap-2 rounded-lg border border-line p-3">
              <div className="col-span-2 text-sm font-medium text-fg">{t(`pair_${k}`)}</div>
              {input(`${k}.watch`, t("alarm_watch"))}
              {input(`${k}.warning`, t("alarm_warning"))}
            </div>
          ))}
        </fieldset>
        <fieldset className="grid gap-4 sm:grid-cols-2">
          <legend className="type-subheading mb-2 text-fg">{t("idCurveRow")}</legend>
          <div className="grid grid-cols-2 gap-2 rounded-lg border border-line p-3">
            <div className="col-span-2 text-sm font-medium text-fg">{t("alarm_watch")}</div>
            {input("id.watch.a", "a", "0.1")}
            {input("id.watch.b", "b", "0.01")}
          </div>
          <div className="grid grid-cols-2 gap-2 rounded-lg border border-line p-3">
            <div className="col-span-2 text-sm font-medium text-fg">{t("alarm_warning")}</div>
            {input("id.warning.a", "a", "0.1")}
            {input("id.warning.b", "b", "0.01")}
          </div>
          <p className="text-xs text-fg-muted sm:col-span-2">{t("idCurveHelp")}</p>
        </fieldset>
        <fieldset className="grid gap-4 sm:grid-cols-3">
          <legend className="type-subheading mb-2 text-fg">{t("flowAmplitude")}</legend>
          {input("flow.watch", t("flowWatch"))}
          {input("flow.detection", t("flowDetection"))}
          {input("flow.min", t("flowMinDuration"))}
        </fieldset>
        {save.error ? <p role="alert" className="rounded-md bg-bad-soft px-3 py-2 text-sm text-bad">{(save.error as Error).message}</p> : null}
        <div><Button type="submit" variant="primary" loading={save.isPending}>{t("saveThresholds")}</Button></div>
      </form>
    </Container>
  );
}

// Warning setup

function WarningsTab({ river }: { river: River }) {
  const t = useLT();
  const notify = useNotify();
  const perms = useLaharPermissions();
  const canBroadcast = perms.can("broadcast.templates.list");
  const templates = useBroadcastTemplates(canBroadcast);
  const groups = useBroadcastGroups(perms.can("broadcast.contacts.list"));
  const save = useSaveWarningSetup();
  const [f, setF] = useState({ template: river.warning.template_id ?? "", groups: river.warning.group_ids, area: river.warning.area });
  const submit = () =>
    save.mutate({ id: river.id, body: { template_id: f.template || null, group_ids: f.groups, area: f.area } }, { onSuccess: () => notify({ type: "success", header: t("warningSetupSaved", { river: river.display_name }) }) });
  return (
    <Container title={t("warningSetupTitle", { river: river.display_name })} description={t("warningSetupHelp")}>
      <form onSubmit={(e) => { e.preventDefault(); submit(); }} className="flex max-w-2xl flex-col gap-4" noValidate>
        <Field label={t("template")} hint={canBroadcast ? t("templateHint") : t("noBroadcastAccess")}>
          {canBroadcast ? (
            <Select value={f.template} onChange={(e) => setF({ ...f, template: e.target.value })} options={[{ value: "", label: t("templateAuto") }, ...(templates.data ?? []).filter((x) => x.status === "approved").map((x) => ({ value: x.id, label: x.display_name }))]} />
          ) : (
            <Input value={f.template} onChange={(e) => setF({ ...f, template: e.target.value })} />
          )}
        </Field>
        <fieldset>
          <legend className="mb-1.5 text-xs font-medium text-fg">{t("groups")}</legend>
          {groups.data ? (
            <div className="grid gap-1 sm:grid-cols-2">
              {groups.data.map((g) => (
                <Checkbox key={g.id} checked={f.groups.includes(g.id)} onChange={(on) => setF({ ...f, groups: on ? [...f.groups, g.id] : f.groups.filter((x) => x !== g.id) })}>
                  {g.display_name} <span className="text-xs text-fg-muted">· {t("members", { n: g.member_count })}</span>
                </Checkbox>
              ))}
            </div>
          ) : (
            <p className="text-sm text-fg-muted">{f.groups.join(", ") || t("noGroups")}</p>
          )}
        </fieldset>
        <Field label={t("warningArea")} hint={t("warningAreaHint")}><Textarea rows={2} maxLength={300} value={f.area} onChange={(e) => setF({ ...f, area: e.target.value })} /></Field>
        {save.error ? <p role="alert" className="rounded-md bg-bad-soft px-3 py-2 text-sm text-bad">{(save.error as Error).message}</p> : null}
        <div><Button type="submit" variant="primary" loading={save.isPending}>{t("save")}</Button></div>
      </form>
    </Container>
  );
}

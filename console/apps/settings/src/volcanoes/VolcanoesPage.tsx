/** Each volcano's settings, edited by reviewers: its stations on the map, the automatic applications' tuning, the
 * velocity model as a depth profile and the spectral bands on a frequency axis. */
import { useMemo, useState } from "react";
import { useLocation } from "react-router";
import clsx from "clsx";
import { Braces, Plus } from "lucide-react";
import { formatNumber, useNotify, useT } from "@openkaldera/app-sdk";
import { formatDateTime, SettingsHistoryButton, SettingsSaveBar, SettingsTransfer, usePlatformPermissions, useSaveSettingsDoc, useSettingsDocs, type SettingsEntry } from "@openkaldera/sdk";
import { Button, Container, Dialog, EmptyState, ErrorState, Field, GeoMap, Input, Loading, MultiSelect, PageHeader, Select, Textarea, Toggle, type MapPoint } from "@openkaldera/ui";
import { logBands, NEW_VOLCANO, SETTINGS_BASE, useFdsnStations, type Band, type Layer, type VolcanoDoc, type WoodAnderson } from "../api/volcanoSettings";
import { settingsMessages } from "../messages";
import { SearchVolume } from "./SearchVolume";
import { AlertRulesCard, rulesInvalid } from "./AlertRulesCard";
import { SimilarityCard, similarityInvalid } from "./SimilarityCard";
import { AslCard, aslInvalid, type Asl } from "./AslCard";
import { NoiseCard, noiseInvalid, type Noise } from "./NoiseCard";
import { MomentTensorCard, momentTensorInvalid, type MomentTensor } from "./MomentTensorCard";
import { PicksCard, picksInvalid } from "./PicksCard";
import { BandAxis, VelocityProfile } from "./visuals";

const UPDATE = "events.settings.update";
const ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** One channel code, or up to four in order of preference (HHZ,EHZ). */
const CHANNELS_RE = /^[A-Z0-9]{3}(,[A-Z0-9]{3}){0,3}$/;
const NEAR_KM = 60;

function countChanges(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a && b && typeof a === "object" && typeof b === "object") {
    let n = 0;
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) n += countChanges((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]);
    return n;
  }
  return a === undefined && b === undefined ? 0 : 1;
}

export function VolcanoesPage() {
  const t = useT(settingsMessages);
  const notify = useNotify();
  const docs = useSettingsDocs(SETTINGS_BASE);
  const perms = usePlatformPermissions([UPDATE]);
  const can = perms.can(UPDATE);
  const reason = perms.reason(UPDATE);
  const linked = new URLSearchParams(useLocation().search).get("volcano");
  const [picked, setPicked] = useState<string | null>(linked);
  const [adding, setAdding] = useState(false);
  const header = (
    <PageHeader
      title={t("volcanoesTitle")}
      description={t("volcanoesDescription")}
      actions={
        <>
          <Button onClick={() => setAdding(true)} disabled={!can} disabledReason={can ? undefined : reason}>
            <Plus aria-hidden className="size-4" />
            {t("addVolcano")}
          </Button>
          <SettingsTransfer base={SETTINGS_BASE} filename="volcanoes.json" canImport={can} importReason={reason} onNotice={notify} />
        </>
      }
    />
  );
  if (docs.isPending) return <Loading label={t("loading")} />;
  const scopes = docs.isError ? [] : [...docs.data.keys()].sort();
  const scope = picked && scopes.includes(picked) ? picked : (scopes[0] ?? null);
  const entry = scope && !docs.isError ? docs.data.get(scope) : undefined;
  return (
    <>
      {header}
      {docs.isError ? (
        <ErrorState error={docs.error} onRetry={() => docs.refetch()} />
      ) : !entry ? (
        <EmptyState title={t("noVolcanoes")} description={t("noVolcanoesBody")} />
      ) : (
        <>
          {scopes.length > 1 && (
            <nav aria-label={t("volcanoesTitle")} className="mb-4 flex flex-wrap gap-2">
              {scopes.map((s) => {
                const d = docs.data.get(s)!.doc as VolcanoDoc;
                return (
                  <button
                    key={s}
                    type="button"
                    aria-current={s === scope ? "page" : undefined}
                    onClick={() => setPicked(s)}
                    className={clsx("rounded-full border px-3 py-1 text-sm", s === scope ? "border-accent bg-accent-soft text-fg" : "border-line text-fg-muted hover:text-fg")}
                  >
                    {d.display_name || s}
                  </button>
                );
              })}
            </nav>
          )}
          <VolcanoEditor key={`${entry.scope}:${entry.version}`} entry={entry} can={can} reason={reason} />
        </>
      )}
      {adding && <AddVolcano existing={scopes} onClose={() => setAdding(false)} onAdded={(id) => setPicked(id)} />}
    </>
  );
}

function AddVolcano({ existing, onClose, onAdded }: { existing: string[]; onClose: () => void; onAdded: (id: string) => void }) {
  const t = useT(settingsMessages);
  const notify = useNotify();
  const save = useSaveSettingsDoc(SETTINGS_BASE);
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [tz, setTz] = useState("UTC");
  const bad = !ID_RE.test(id) ? t("volcanoIdInvalid") : existing.includes(id) ? t("volcanoIdTaken") : null;
  const submit = () =>
    save.mutate(
      { scope: id, version: 0, doc: { ...NEW_VOLCANO, display_name: name || id, timezone: tz }, note: t("addVolcano") },
      {
        onSuccess: () => {
          notify({ type: "success", header: t("volcanoSaved", { name: name || id, version: 1 }) });
          onAdded(id);
          onClose();
        },
        onError: (e) => notify({ type: "error", header: t("volcanoSaveFailed"), content: e.message }),
      },
    );
  return (
    <Dialog
      open
      title={t("addVolcano")}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t("cancel")}</Button>
          <Button variant="primary" onClick={submit} disabled={!!bad} disabledReason={bad ?? undefined} loading={save.isPending}>
            {t("addVolcano")}
          </Button>
        </>
      }
    >
      <div className="grid gap-3">
        <Field label={t("volcanoId")} hint={t("volcanoIdHint")} error={id && bad ? bad : null}>
          <Input value={id} onChange={(e) => setId(e.target.value.trim())} invalid={!!id && !!bad} />
        </Field>
        <Field label={t("displayName")}>
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={t("timeZoneOf")} hint={t("volcanoTimeZoneHint")}>
          <Input value={tz} onChange={(e) => setTz(e.target.value.trim())} />
        </Field>
      </div>
    </Dialog>
  );
}

type Edit = { d: VolcanoDoc; set: (f: (d: VolcanoDoc) => VolcanoDoc) => void; disabled: boolean };

function VolcanoEditor({ entry, can, reason }: { entry: SettingsEntry; can: boolean; reason?: string }) {
  const t = useT(settingsMessages);
  const notify = useNotify();
  const saved = useMemo(() => structuredClone(entry.doc) as VolcanoDoc, [entry]);
  const [d, setD] = useState<VolcanoDoc>(saved);
  const [json, setJson] = useState(false);
  const save = useSaveSettingsDoc(SETTINGS_BASE);
  const changes = countChanges(saved, d);
  const invalid = invalidFields(d);
  const name = d.display_name || entry.scope;
  const ed: Edit = { d, set: setD, disabled: !can };
  const onSave = (note: string) =>
    save.mutate(
      { scope: entry.scope, version: entry.version, doc: d, note },
      {
        onSuccess: (e) => notify({ type: "success", header: t("volcanoSaved", { name, version: e.version }) }),
        onError: (e) => notify({ type: "error", header: t("volcanoSaveFailed"), content: e.message }),
      },
    );
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-fg-muted">
        <h2 className="type-heading text-fg">{name}</h2>
        <span className="font-mono text-xs">{entry.scope}</span>
        <span>{t("versionLine", { version: entry.version, who: entry.updated_by, when: formatDateTime(entry.updated_at) })}</span>
        <SettingsHistoryButton base={SETTINGS_BASE} scope={entry.scope} label={name} current={entry.version} canRollback={can} onNotice={notify} />
        <Button size="sm" onClick={() => setJson(true)}>
          <Braces aria-hidden className="size-4" />
          {t("advancedJson")}
        </Button>
      </div>
      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-2">
        <div className="min-w-0 xl:col-span-2">
          <Identity {...ed} />
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          <StationsMap {...ed} />
          <Velocity {...ed} />
          <AlertRulesCard {...ed} volcano={entry.scope} />
          <NoiseCard {...ed} />
          <PicksCard {...ed} />
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          <Detection {...ed} />
          <Spectral {...ed} />
          <SimilarityCard {...ed} />
          <AslCard {...ed} />
          <MomentTensorCard {...ed} />
        </div>
      </div>
      <SettingsSaveBar
        changes={changes}
        saving={save.isPending}
        can={can && invalid.length === 0}
        reason={!can ? reason : invalid.length ? t("volcanoInvalid", { fields: invalid.join(", ") }) : undefined}
        onSave={onSave}
        onReset={() => setD(saved)}
      />
      {json && <JsonDialog d={d} disabled={!can} onClose={() => setJson(false)} onApply={(x) => setD(x)} />}
    </>
  );
}

function invalidFields(d: VolcanoDoc): string[] {
  const out: string[] = [];
  const ch = (k: string, v: string | undefined) => v !== undefined && v !== "" && !CHANNELS_RE.test(v) && out.push(k);
  ch("detector.channel", d.detector?.channel);
  ch("rsam.input_channel", d.rsam?.input_channel);
  ch("spectral.input_channel", d.spectral?.input_channel);
  const b = (k: string, v: Band | undefined) => v && !(v[0] > 0 && v[1] > v[0]) && out.push(k);
  b("detector.band_hz", d.detector?.band_hz);
  b("spectral.fi.lower", d.spectral?.fi?.lower);
  b("spectral.fi.upper", d.spectral?.fi?.upper);
  b("spectral.dsar.numerator", d.spectral?.dsar?.numerator);
  b("spectral.dsar.denominator", d.spectral?.dsar?.denominator);
  const s = d.spectral?.ssam;
  if (s && !(s.low_hz > 0 && s.high_hz > s.low_hz && s.bands >= 1 && s.bands <= 16)) out.push("spectral.ssam");
  const mains = d.waveforms?.mains_hz;
  if (mains !== undefined && mains !== 0 && !(mains >= 40 && mains <= 70)) out.push("waveforms.mains_hz");
  if (d.detector && d.detector.trigger_on !== undefined && d.detector.trigger_off !== undefined && d.detector.trigger_off >= d.detector.trigger_on) out.push("detector.trigger");
  const merge = d.detector?.merge_s;
  if (merge !== undefined && merge !== 0 && !(merge >= 0.5 && merge <= 60)) out.push("detector.merge_s");
  const split = d.detector?.split_ratio;
  if (split !== undefined && split !== 0 && !(split >= 2 && split <= 50)) out.push("detector.split_ratio");
  out.push(...similarityInvalid(d.similarity));
  out.push(...aslInvalid(d.asl as Asl | undefined));
  out.push(...noiseInvalid(d.noise as Noise | undefined, d.stations ?? []));
  out.push(...momentTensorInvalid(d.moment_tensor as MomentTensor | undefined, d));
  out.push(...picksInvalid(d));
  out.push(...rulesInvalid(d));
  return out;
}

/** A number field that keeps an empty value as unset. */
function Num({ label, value, onChange, disabled, step = "any", hint }: { label: string; value: number | undefined; onChange: (v: number | undefined) => void; disabled: boolean; step?: string; hint?: string }) {
  return (
    <Field label={label} hint={hint}>
      <Input type="number" inputMode="decimal" step={step} value={value ?? ""} disabled={disabled} onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))} />
    </Field>
  );
}

function BandInput({ label, value, onChange, disabled }: { label: string; value: Band | undefined; onChange: (v: Band) => void; disabled: boolean }) {
  const t = useT(settingsMessages);
  const v = value ?? [0, 0];
  const bad = value && !(v[0] > 0 && v[1] > v[0]);
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1.5 text-xs font-medium text-fg">{label}</legend>
      <div className="flex items-center gap-1">
        <Input aria-label={`${label} ${t("from")}`} type="number" step="any" value={value ? v[0] : ""} invalid={!!bad} disabled={disabled} onChange={(e) => onChange([Number(e.target.value), v[1]])} />
        <span aria-hidden className="text-fg-muted">
          –
        </span>
        <Input aria-label={`${label} ${t("to")}`} type="number" step="any" value={value ? v[1] : ""} invalid={!!bad} disabled={disabled} onChange={(e) => onChange([v[0], Number(e.target.value)])} />
        <span className="text-xs text-fg-muted">Hz</span>
      </div>
    </fieldset>
  );
}

/** Every station the inventory knows; the volcano's stations are drawn solid, the rest faint. A click adds or removes one. */
function StationsMap({ d, set, disabled }: Edit) {
  const t = useT(settingsMessages);
  const fdsn = useFdsnStations();
  const members = new Set(d.stations ?? []);
  const s = d.location?.summit;
  const known = new Set((fdsn.data ?? []).map((x) => x.code));
  // Stations far from the summit (another volcano's, a gateway's) would shrink the map to a dot: they are left out.
  const near = (x: { lat: number; lon: number }) => s?.lat === undefined || s.lon === undefined || Math.hypot((x.lat - s.lat) * 111, (x.lon - s.lon) * 111 * Math.cos((s.lat * Math.PI) / 180)) <= NEAR_KM;
  const points: MapPoint[] = (fdsn.data ?? [])
    .filter((x) => members.has(x.code) || near(x))
    .map((x) => ({
      id: x.code,
      name: x.code,
      lat: x.lat,
      lon: x.lon,
      kind: "station",
      status: members.has(x.code) ? "online" : "planned",
      faint: !members.has(x.code),
      detail: members.has(x.code) ? t("stationIn") : t("stationOut"),
    }));
  if (s?.lat !== undefined && s.lon !== undefined) points.push({ id: "summit", name: d.display_name || t("summit"), lat: s.lat, lon: s.lon, kind: "volcano", status: "facility" });
  const toggle = (code: string) => {
    if (disabled || code === "summit") return;
    set((v) => {
      const cur = v.stations ?? [];
      return { ...v, stations: cur.includes(code) ? cur.filter((x) => x !== code) : [...cur, code].sort() };
    });
  };
  const missing = [...members].filter((c) => fdsn.data && !known.has(c));
  return (
    <Container title={t("stationsTitle")} description={t("stationsDescription", { n: members.size })} flush>
      {fdsn.isError ? (
        <div className="p-5">
          <ErrorState error={fdsn.error} onRetry={() => fdsn.refetch()} />
        </div>
      ) : fdsn.isPending ? (
        <Loading label={t("loading")} />
      ) : points.length === 0 ? (
        <p className="p-5 text-sm text-fg-muted">{t("noStationsKnown")}</p>
      ) : (
        <GeoMap label={t("stationsTitle")} points={points} links={[]} hiddenCount={0} onSelect={toggle} />
      )}
      <div className="flex flex-col gap-1.5 border-t border-line px-5 py-3">
        <MultiSelect
          label={t("stationsTitle")}
          options={[...new Set([...known, ...members])].sort().map((c) => ({ value: c, label: c }))}
          value={[...members].sort()}
          onChange={(stations) => set((v) => ({ ...v, stations }))}
          disabled={disabled}
        />
        {members.size === 0 && <p className="text-sm text-fg-muted">{t("noStationsPicked")}</p>}
        {missing.length > 0 && <p className="text-xs text-warn">{t("stationsMissing", { count: missing.length, codes: missing.join(", ") })}</p>}
      </div>
    </Container>
  );
}

function Identity({ d, set, disabled }: Edit) {
  const t = useT(settingsMessages);
  const s = d.location?.summit ?? {};
  const summit = (k: "lat" | "lon" | "elevation_m", v: number | undefined) => set((x) => ({ ...x, location: { ...x.location, summit: { ...x.location?.summit, [k]: v } } }));
  return (
    <Container title={t("identityTitle")}>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-7">
        <div className="col-span-2 sm:col-span-2">
          <Field label={t("displayName")}>
            <Input value={d.display_name ?? ""} disabled={disabled} onChange={(e) => set((x) => ({ ...x, display_name: e.target.value }))} />
          </Field>
        </div>
        <Field label={t("timeZoneOf")}>
          <Input value={d.timezone ?? ""} disabled={disabled} onChange={(e) => set((x) => ({ ...x, timezone: e.target.value.trim() }))} />
        </Field>
        <Num label={t("summitLat")} value={s.lat} onChange={(v) => summit("lat", v)} disabled={disabled} />
        <Num label={t("summitLon")} value={s.lon} onChange={(v) => summit("lon", v)} disabled={disabled} />
        <Num label={t("summitElevation")} value={s.elevation_m} onChange={(v) => summit("elevation_m", v)} disabled={disabled} step="1" />
        <Num label={t("mainsHz")} hint={t("mainsHint")} value={d.waveforms?.mains_hz} onChange={(v) => set((x) => ({ ...x, waveforms: v === undefined ? undefined : { ...x.waveforms, mains_hz: v } }))} disabled={disabled} step="1" />
      </div>
    </Container>
  );
}

/** STA/LTA on a made-up event: the ratio rises past "on", the detector triggers, and it ends below "off". */
function TriggerSketch({ on, off, label }: { on: number; off: number; label: string }) {
  const t = useT(settingsMessages);
  const W = 240;
  const H = 72;
  const top = Math.max(on * 1.4, 2);
  const y = (r: number) => H - 6 - (r / top) * (H - 12);
  const curve = Array.from({ length: 61 }, (_, i) => {
    const x = i / 60;
    const r = 1 + (x > 0.25 ? (top * 0.95 - 1) * Math.exp(-((x - 0.25) * 9)) * Math.min(1, (x - 0.25) * 30) : 0) + 0.15 * Math.sin(i * 1.7);
    return `${i ? "L" : "M"}${(x * W).toFixed(1)},${y(r).toFixed(1)}`;
  }).join(" ");
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${W} ${H}`} className="h-[72px] w-full max-w-[320px]">
      <line x1={0} x2={W} y1={y(on)} y2={y(on)} stroke="var(--c-bad)" strokeDasharray="4 3" />
      <line x1={0} x2={W} y1={y(off)} y2={y(off)} stroke="var(--c-ok)" strokeDasharray="4 3" />
      <text x={W - 2} y={y(on) - 3} textAnchor="end" fontSize={12} fill="var(--c-bad)">
        {t("triggerOnAt", { v: on })}
      </text>
      <text x={2} y={y(off) - 3} fontSize={12} fill="var(--c-ok)">
        {t("triggerOffAt", { v: off })}
      </text>
      <path d={curve} fill="none" stroke="var(--c-accent)" strokeWidth={1.5} />
    </svg>
  );
}

function AppHead({ title, on, onChange, disabled, hint }: { title: string; on: boolean; onChange: (v: boolean) => void; disabled: boolean; hint: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Toggle checked={on} onChange={onChange} disabled={disabled}>
        <span className="font-medium">{title}</span>
      </Toggle>
      <span className="text-xs text-fg-muted">{hint}</span>
    </div>
  );
}

/** The applications that turn waveforms into events: detector, machine-learning picker, classifier, magnitude. */
function Detection({ d, set, disabled }: Edit) {
  const t = useT(settingsMessages);
  const det = d.detector;
  const ml = d.mlpicker;
  const setDet = (p: Partial<NonNullable<VolcanoDoc["detector"]>>) => set((x) => ({ ...x, detector: { enabled: false, ...x.detector, ...p } }));
  const setMl = (p: Partial<NonNullable<VolcanoDoc["mlpicker"]>>) => set((x) => ({ ...x, mlpicker: { enabled: false, ...x.mlpicker, ...p } }));
  const setWa = (p: Partial<WoodAnderson>) => set((x) => ({ ...x, magnitude: { ...x.magnitude, wa: { ...x.magnitude?.wa, ...p } } }));
  const setMlDistance = (p: { a?: number; b?: number }) =>
    set((x) => {
      const next = { ...x.magnitude?.ml_distance, ...p };
      return { ...x, magnitude: { ...x.magnitude, ml_distance: next.a === undefined && next.b === undefined ? undefined : next } };
    });
  const n = d.stations?.length ?? 0;
  return (
    <Container title={t("detectionTitle")} description={t("detectionDescription")}>
      <div className="flex flex-col gap-5">
        <section className="flex flex-col gap-3">
          <AppHead title={t("appDetector")} on={!!det?.enabled} onChange={(v) => setDet({ enabled: v })} disabled={disabled} hint={t("onStations", { n })} />
          {det?.enabled && (
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
              <div className="grid grid-cols-2 gap-3">
                <Field label={t("channel")} hint={t("channelListHint")}>
                  <Input
                    value={det.channel ?? ""}
                    placeholder={t("serverDefault")}
                    disabled={disabled}
                    invalid={!!det.channel && !CHANNELS_RE.test(det.channel)}
                    onChange={(e) => setDet({ channel: e.target.value.toUpperCase().replace(/\s/g, "") })}
                  />
                </Field>
                <Num label={t("minStations")} value={det.min_stations} onChange={(v) => setDet({ min_stations: v })} disabled={disabled} step="1" />
                <Num label={t("staS")} value={det.sta_s} onChange={(v) => setDet({ sta_s: v })} disabled={disabled} />
                <Num label={t("ltaS")} value={det.lta_s} onChange={(v) => setDet({ lta_s: v })} disabled={disabled} />
                <Num label={t("triggerOn")} value={det.trigger_on} onChange={(v) => setDet({ trigger_on: v })} disabled={disabled} />
                <Num label={t("triggerOff")} value={det.trigger_off} onChange={(v) => setDet({ trigger_off: v })} disabled={disabled} />
                <Num label={t("mergeS")} hint={t("mergeHint")} value={det.merge_s} onChange={(v) => setDet({ merge_s: v })} disabled={disabled} />
                <Num label={t("splitRatio")} hint={t("splitHint")} value={det.split_ratio} onChange={(v) => setDet({ split_ratio: v })} disabled={disabled} />
              </div>
              <div className="flex min-w-0 flex-col gap-3">
                {det.trigger_on !== undefined && det.trigger_off !== undefined && <TriggerSketch on={det.trigger_on} off={det.trigger_off} label={t("triggerSketch", { on: det.trigger_on, off: det.trigger_off })} />}
                <BandInput label={t("detectorBand")} value={det.band_hz} onChange={(v) => setDet({ band_hz: v })} disabled={disabled} />
              </div>
            </div>
          )}
        </section>
        <section className="flex flex-col gap-3 border-t border-line pt-4">
          <AppHead title={t("appMlpicker")} on={!!ml?.enabled} onChange={(v) => setMl({ enabled: v })} disabled={disabled} hint={t("onStations", { n })} />
          {ml?.enabled && (
            <div className="grid grid-cols-2 gap-3">
              <Field label={t("channels")} hint={t("channelsHint")}>
                <Input value={ml.channels ?? ""} placeholder={t("serverDefault")} disabled={disabled} onChange={(e) => setMl({ channels: e.target.value.toUpperCase() })} />
              </Field>
              <Num label={t("minStations")} value={ml.min_stations} onChange={(v) => setMl({ min_stations: v })} disabled={disabled} step="1" />
            </div>
          )}
        </section>
        <section className="grid grid-cols-2 gap-3 border-t border-line pt-4">
          <Num label={t("classifierLag")} hint={t("lagHint")} value={d.classification?.lag_s} onChange={(v) => set((x) => ({ ...x, classification: { ...x.classification, lag_s: v } }))} disabled={disabled} step="1" />
          <Field label={t("magnitudeTypes")} hint={t("commaList")}>
            <Input value={(d.magnitude?.types ?? []).join(", ")} disabled={disabled} onChange={(e) => set((x) => ({ ...x, magnitude: { ...x.magnitude, types: e.target.value.split(/[\s,]+/).filter(Boolean) } }))} />
          </Field>
          <div className="col-span-2">
            <Field label={t("magnitudeStreams")} hint={t("magnitudeStreamsHint")}>
              <Textarea
                rows={2}
                className="font-mono text-xs"
                value={(d.magnitude?.streams ?? []).join("\n")}
                disabled={disabled}
                onChange={(e) => set((x) => ({ ...x, magnitude: { ...x.magnitude, streams: e.target.value.split(/[\s,]+/).filter(Boolean) } }))}
              />
            </Field>
          </div>
          <div className="col-span-2 grid grid-cols-1 items-start gap-3 sm:grid-cols-3">
            <Num label={t("mlConstant")} hint={t("mlHint")} value={d.magnitude?.ml_constant} onChange={(v) => set((x) => ({ ...x, magnitude: { ...x.magnitude, ml_constant: v } }))} disabled={disabled} />
            <Num label={t("mlDistanceA")} hint={t("mlDistanceHint")} value={d.magnitude?.ml_distance?.a} onChange={(v) => setMlDistance({ a: v })} disabled={disabled} />
            <Num label={t("mlDistanceB")} value={d.magnitude?.ml_distance?.b} onChange={(v) => setMlDistance({ b: v })} disabled={disabled} />
          </div>
          <div className="col-span-2 grid grid-cols-2 items-start gap-3 sm:grid-cols-[minmax(0,1.5fr)_repeat(3,minmax(0,1fr))]">
            <Field label={t("waAmplitude")} hint={t("waHint")}>
              <Select
                value={d.magnitude?.wa?.amplitude ?? "zero-to-peak"}
                disabled={disabled}
                onChange={(e) => setWa({ amplitude: e.target.value as "zero-to-peak" | "peak-to-peak" })}
                options={[
                  { value: "zero-to-peak", label: t("waZeroToPeak") },
                  { value: "peak-to-peak", label: t("waPeakToPeak") },
                ]}
              />
            </Field>
            <Num label={t("waA")} value={d.magnitude?.wa?.a} onChange={(v) => setWa({ a: v })} disabled={disabled} />
            <Num label={t("waB")} value={d.magnitude?.wa?.b} onChange={(v) => setWa({ b: v })} disabled={disabled} />
            <Num label={t("waC")} value={d.magnitude?.wa?.c} onChange={(v) => setWa({ c: v })} disabled={disabled} />
          </div>
        </section>
      </div>
    </Container>
  );
}

/** The velocity model as layers against depth, beside the search volume around the summit. */
function Velocity({ d, set, disabled }: Edit) {
  const t = useT(settingsMessages);
  const loc = d.location ?? {};
  const layers = loc.model?.layers ?? [];
  const summitKm = (loc.summit?.elevation_m ?? 0) / 1000;
  const setLoc = (p: Partial<NonNullable<VolcanoDoc["location"]>>) => set((x) => ({ ...x, location: { ...x.location, ...p } }));
  const setLayers = (l: Layer[]) => setLoc({ model: { ...loc.model, layers: l } });
  const edit = (i: number, p: Partial<Layer>) => setLayers(layers.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const num = (v: string) => (v === "" ? 0 : Number(v));
  return (
    <Container title={t("velocityTitle")} description={loc.model?.name ? t("modelLine", { name: loc.model.name, version: loc.model.version ?? 1 }) : t("velocityDescription")}>
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_17rem]">
        {layers.length > 0 ? (
          <VelocityProfile layers={layers} summitKm={summitKm} maxDepthKm={loc.max_depth_km ?? 0} label={t("velocityTitle")} />
        ) : (
          <p className="text-sm text-fg-muted">{t("noLayers", { vp: formatNumber(loc.vp_km_s ?? 0, { maximumFractionDigits: 2 }) })}</p>
        )}
        <div className="flex min-w-0 flex-col gap-2">
          <table className="w-full text-sm">
            <caption className="sr-only">{t("layersTable")}</caption>
            <thead className="text-xs text-fg-muted">
              <tr>
                <th className="pb-1 text-start font-normal">{t("layerTop")}</th>
                <th className="pb-1 text-start font-normal">{t("layerVp")}</th>
                <th className="pb-1 text-start font-normal">{t("layerVpVs")}</th>
                <th className="pb-1">
                  <span className="sr-only">{t("layerActions")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {layers.map((l, i) => (
                <tr key={i}>
                  <td className="pe-1 pb-1">
                    <Input aria-label={`${t("layerTop")} ${i + 1}`} type="number" step="any" value={l.top_km} disabled={disabled} onChange={(e) => edit(i, { top_km: num(e.target.value) })} />
                  </td>
                  <td className="pe-1 pb-1">
                    <Input aria-label={`${t("layerVp")} ${i + 1}`} type="number" step="any" value={l.vp_km_s} invalid={!(l.vp_km_s > 0)} disabled={disabled} onChange={(e) => edit(i, { vp_km_s: num(e.target.value) })} />
                  </td>
                  <td className="pe-1 pb-1">
                    <Input
                      aria-label={`${t("layerVpVs")} ${i + 1}`}
                      type="number"
                      step="any"
                      value={l.vp_vs ?? ""}
                      disabled={disabled}
                      onChange={(e) => edit(i, { vp_vs: e.target.value === "" ? undefined : Number(e.target.value) })}
                    />
                  </td>
                  <td className="pb-1">
                    <Button size="sm" variant="ghost" disabled={disabled} onClick={() => setLayers(layers.filter((_, j) => j !== i))} aria-label={t("removeLayer", { n: i + 1 })}>
                      ×
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <Button
            size="sm"
            disabled={disabled}
            onClick={() => {
              const last = layers.at(-1);
              setLayers([...layers, { top_km: (last?.top_km ?? -summitKm) + 2, vp_km_s: (last?.vp_km_s ?? 3) + 0.5, vp_vs: last?.vp_vs ?? 1.73 }]);
            }}
          >
            <Plus aria-hidden className="size-4" />
            {t("addLayer")}
          </Button>
        </div>
      </div>
      <div className="mt-4 grid items-end gap-3 border-t border-line pt-4 sm:grid-cols-[minmax(0,1fr)_220px]">
        <div className="grid grid-cols-2 gap-3">
          <Num label={t("radiusKm")} value={loc.radius_km} onChange={(v) => setLoc({ radius_km: v })} disabled={disabled} />
          <Num label={t("maxDepthKm")} value={loc.max_depth_km} onChange={(v) => setLoc({ max_depth_km: v })} disabled={disabled} />
          <Num label={t("halfspaceVp")} value={loc.vp_km_s} onChange={(v) => setLoc({ vp_km_s: v })} disabled={disabled} />
          <Num label={t("halfspaceVpVs")} value={loc.vp_vs} onChange={(v) => setLoc({ vp_vs: v })} disabled={disabled} />
        </div>
        {loc.summit && (
          <SearchVolume
            radiusKm={loc.radius_km ?? 10}
            depthKm={loc.max_depth_km ?? 15}
            summitM={loc.summit.elevation_m ?? 0}
            label={t("searchVolumeValue", { radius: loc.radius_km ?? "–", depth: loc.max_depth_km ?? "–" })}
          />
        )}
      </div>
    </Container>
  );
}

const SSAM_TONE = "color-mix(in srgb, var(--c-accent) 55%, transparent)";

/** RSAM and the spectral products, with their bands on one logarithmic frequency axis. */
function Spectral({ d, set, disabled }: Edit) {
  const t = useT(settingsMessages);
  const sp = d.spectral;
  const rs = d.rsam;
  const setSp = (p: Partial<NonNullable<VolcanoDoc["spectral"]>>) => set((x) => ({ ...x, spectral: { enabled: false, ...x.spectral, ...p } }));
  const setRs = (p: Partial<NonNullable<VolcanoDoc["rsam"]>>) => set((x) => ({ ...x, rsam: { enabled: false, ...x.rsam, ...p } }));
  const ssam = sp?.ssam;
  const rows = [
    ssam && ssam.low_hz > 0 && ssam.high_hz > ssam.low_hz && ssam.bands >= 1 && ssam.bands <= 16
      ? { label: "SSAM", bands: logBands(ssam.low_hz, ssam.high_hz, ssam.bands).map((b, i) => ({ band: b, tone: i % 2 ? SSAM_TONE : "var(--c-accent)", name: `SSAM ${i + 1}` })) }
      : null,
    sp?.fi
      ? {
          label: t("frequencyIndex"),
          bands: [
            { band: sp.fi.lower, tone: "var(--c-info)", name: t("fiLower") },
            { band: sp.fi.upper, tone: "var(--c-warn)", name: t("fiUpper") },
          ],
        }
      : null,
    sp?.dsar
      ? {
          label: "DSAR",
          bands: [
            { band: sp.dsar.numerator, tone: "var(--c-warn)", name: t("dsarNumerator") },
            { band: sp.dsar.denominator, tone: "var(--c-info)", name: t("dsarDenominator") },
          ],
        }
      : null,
  ].filter((r): r is NonNullable<typeof r> => !!r && r.bands.every((b) => b.band[0] > 0 && b.band[1] > b.band[0]));
  const n = d.stations?.length ?? 0;
  return (
    <Container title={t("spectralTitle")} description={t("spectralDescription")}>
      <div className="flex flex-col gap-5">
        <section className="flex flex-col gap-3">
          <AppHead title={t("appRsam")} on={!!rs?.enabled} onChange={(v) => setRs({ enabled: v })} disabled={disabled} hint={t("onStations", { n })} />
          {rs?.enabled && (
            <div className="grid grid-cols-2 items-start gap-3 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-3 min-[112.5rem]:grid-cols-5">
              <Field label={t("inputChannel")} hint={t("channelListHint")}>
                <Input
                  value={rs.input_channel ?? ""}
                  placeholder={t("serverDefault")}
                  disabled={disabled}
                  invalid={!!rs.input_channel && !CHANNELS_RE.test(rs.input_channel)}
                  onChange={(e) => setRs({ input_channel: e.target.value.toUpperCase().replace(/\s/g, "") })}
                />
              </Field>
              <Num label={t("lagS")} hint={t("lagHint")} value={rs.lag_s} onChange={(v) => setRs({ lag_s: v })} disabled={disabled} step="1" />
            </div>
          )}
        </section>
        <section className="flex flex-col gap-3 border-t border-line pt-4">
          <AppHead title={t("appSpectral")} on={!!sp?.enabled} onChange={(v) => setSp({ enabled: v })} disabled={disabled} hint={t("onStations", { n })} />
          {sp?.enabled && (
            <>
              {rows.length > 0 ? <BandAxis rows={rows} label={t("bandsAxis")} /> : <p className="text-sm text-fg-muted">{t("bandsAfterSave")}</p>}
              <div className="grid grid-cols-2 items-start gap-3 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-3 min-[112.5rem]:grid-cols-5">
                <Field label={t("inputChannel")} hint={t("channelListHint")}>
                  <Input
                    value={sp.input_channel ?? ""}
                    placeholder={t("serverDefault")}
                    disabled={disabled}
                    invalid={!!sp.input_channel && !CHANNELS_RE.test(sp.input_channel)}
                    onChange={(e) => setSp({ input_channel: e.target.value.toUpperCase().replace(/\s/g, "") })}
                  />
                </Field>
                <Num label={t("lagS")} hint={t("lagHint")} value={sp.lag_s} onChange={(v) => setSp({ lag_s: v })} disabled={disabled} step="1" />
                {ssam && (
                  <>
                    <Num label={t("ssamLow")} value={ssam.low_hz} onChange={(v) => setSp({ ssam: { ...ssam, low_hz: v ?? 0 } })} disabled={disabled} />
                    <Num label={t("ssamHigh")} value={ssam.high_hz} onChange={(v) => setSp({ ssam: { ...ssam, high_hz: v ?? 0 } })} disabled={disabled} />
                    <Num label={t("ssamBands")} hint={t("ssamBandsHint")} value={ssam.bands} onChange={(v) => setSp({ ssam: { ...ssam, bands: v ?? 0 } })} disabled={disabled} step="1" />
                  </>
                )}
              </div>
              {sp.fi && sp.dsar && (
                <div className="grid gap-3 md:grid-cols-2">
                  <BandInput label={t("fiLower")} value={sp.fi.lower} onChange={(v) => setSp({ fi: { ...sp.fi!, lower: v } })} disabled={disabled} />
                  <BandInput label={t("fiUpper")} value={sp.fi.upper} onChange={(v) => setSp({ fi: { ...sp.fi!, upper: v } })} disabled={disabled} />
                  <BandInput label={t("dsarNumerator")} value={sp.dsar.numerator} onChange={(v) => setSp({ dsar: { ...sp.dsar!, numerator: v } })} disabled={disabled} />
                  <BandInput label={t("dsarDenominator")} value={sp.dsar.denominator} onChange={(v) => setSp({ dsar: { ...sp.dsar!, denominator: v } })} disabled={disabled} />
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </Container>
  );
}

/** The whole document as JSON, for what the page does not draw (Md coefficients, relocation). */
function JsonDialog({ d, disabled, onClose, onApply }: { d: VolcanoDoc; disabled: boolean; onClose: () => void; onApply: (d: VolcanoDoc) => void }) {
  const t = useT(settingsMessages);
  const [text, setText] = useState(() => JSON.stringify(d, null, 2));
  let error: string | null = null;
  let parsed: VolcanoDoc | null = null;
  try {
    const v: unknown = JSON.parse(text);
    if (!v || typeof v !== "object" || Array.isArray(v)) error = t("jsonNotObject");
    else parsed = v as VolcanoDoc;
  } catch (e) {
    error = (e as Error).message;
  }
  return (
    <Dialog
      open
      size="xl"
      title={t("editJson")}
      description={t("editJsonDescription")}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t("cancel")}</Button>
          <Button
            variant="primary"
            disabled={disabled || !parsed}
            disabledReason={error ?? undefined}
            onClick={() => {
              onApply(parsed!);
              onClose();
            }}
          >
            {t("applyJson")}
          </Button>
        </>
      }
    >
      <Field label={t("editJson")} error={error}>
        <Textarea rows={24} spellCheck={false} className="font-mono text-xs" value={text} readOnly={disabled} invalid={!!error} onChange={(e) => setText(e.target.value)} />
      </Field>
    </Dialog>
  );
}

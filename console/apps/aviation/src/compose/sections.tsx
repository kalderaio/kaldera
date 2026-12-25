/** The composer's form, one panel per group of ICAO elements. */
import { clsx } from "clsx";
import { Camera, Eye, Radar, Satellite, Plane, RotateCcw, Sparkles, X } from "lucide-react";
import { Button, Checkbox, Container, FormField, Input, Select, Textarea } from "@openkaldera/ui";
import type { RegistryVolcano } from "../api/platform";
import type { Observation } from "../api/schemas";
import {
  ACTIVITY,
  COLOUR_CODES,
  DURATION_KINDS,
  LIMITS,
  MOVEMENTS,
  fromUtcInput,
  reportsEruption,
  toFeet,
  toMetres,
  toUtcInput,
  type CodeOrNil,
  type NoticeFields,
  type Problem,
} from "../model/vona";
import { CODE_COLOR, onColor, useCodeName } from "../shared/codes";
import { fmt, useAT } from "../text";

export type SectionProps = { f: NoticeFields; set: (patch: Partial<NoticeFields>) => void; problem: (field: Problem["field"]) => string | null; disabled?: boolean };

const counter = (t: ReturnType<typeof useAT>, v: string, max: number) => t("charCount", { count: v.trim().length, max });
const numOrNull = (v: string) => (v.trim() === "" || Number.isNaN(Number(v)) ? null : Number(v));

export function VolcanoSection({ f, set, problem, disabled, volcanoes, onVolcano, onReset }: SectionProps & { volcanoes: RegistryVolcano[]; onVolcano: (id: string) => void; onReset: () => void }) {
  const t = useAT();
  return (
    <Container
      title={t("secVolcano")}
      description={t("secVolcanoHint")}
      actions={
        <Button size="sm" variant="ghost" onClick={onReset} disabled={disabled || !f.volcano}>
          <RotateCcw aria-hidden className="size-4" />
          {t("resetFromRegistry")}
        </Button>
      }
    >
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <FormField label={t("fVolcano")} errorText={problem("volcano")} stretch>
          <Select value={f.volcano} onChange={(e) => onVolcano(e.target.value)} disabled={disabled} placeholder={t("chooseVolcano")} options={volcanoes.map((v) => ({ value: v.id, label: v.display_name }))} />
        </FormField>
        <FormField label={t("fIndicator")} description={t("fIndicatorHint")} stretch>
          <Select
            value={f.status_indicator}
            onChange={(e) => set({ status_indicator: e.target.value as NoticeFields["status_indicator"] })}
            disabled={disabled}
            options={[
              { value: "", label: t("indicatorNone") },
              { value: "EXER", label: t("indicatorExer") },
              { value: "TEST", label: t("indicatorTest") },
            ]}
          />
        </FormField>
        <FormField label={t("fName")} constraintText={counter(t, f.volcano_name, LIMITS.volcano_name)} errorText={problem("volcano_name")} stretch>
          <Input value={f.volcano_name} onChange={(e) => set({ volcano_name: e.target.value.toUpperCase() })} disabled={disabled} className="uppercase" />
        </FormField>
        <FormField label={t("fNumber")} description={t("fNumberHint")} errorText={problem("volcano_number")} stretch>
          <Input value={f.volcano_number} inputMode="numeric" onChange={(e) => set({ volcano_number: e.target.value.trim() })} disabled={disabled} />
        </FormField>
        <FormField label={t("fLat")} description={t("fLatHint")} errorText={problem("lat")} stretch>
          <Input type="number" step="0.0001" value={f.lat ?? ""} onChange={(e) => set({ lat: numOrNull(e.target.value) })} disabled={disabled} />
        </FormField>
        <FormField label={t("fLon")} errorText={problem("lon")} stretch>
          <Input type="number" step="0.0001" value={f.lon ?? ""} onChange={(e) => set({ lon: numOrNull(e.target.value) })} disabled={disabled} />
        </FormField>
        <FormField label={t("fArea")} description={t("fAreaHint")} errorText={problem("area")} stretch>
          <Input value={f.area} onChange={(e) => set({ area: e.target.value.toUpperCase() })} disabled={disabled} className="uppercase" />
        </FormField>
        <FormField label={t("fElev")} description={f.source_elev_m !== null ? t("elevBoth", { m: fmt.num(Math.round(f.source_elev_m)), ft: fmt.num(Math.round(toFeet(f.source_elev_m))) }) : t("elevUnknown")} errorText={problem("source_elev_m")} stretch>
          <div className="flex gap-2">
            <Input type="number" value={f.source_elev_m ?? ""} onChange={(e) => set({ source_elev_m: numOrNull(e.target.value) })} disabled={disabled} aria-label={t("fElevM")} />
            <Select width="auto" aria-label={t("fElevUnit")} value={f.source_elev_unit} onChange={(e) => set({ source_elev_unit: e.target.value as "M" | "FT" })} disabled={disabled} options={[{ value: "M", label: t("unitM") }, { value: "FT", label: t("unitFT") }]} />
          </div>
        </FormField>
      </div>
    </Container>
  );
}

export function CodeSection({ f, set, problem, disabled, previous, publicLevel }: SectionProps & { previous: CodeOrNil; publicLevel: string | null }) {
  const t = useAT();
  const name = useCodeName();
  const changed = previous !== f.current_code;
  return (
    <Container title={t("secCode")} description={t("secCodeHint")}>
      <fieldset>
        <legend className="sr-only">{t("fCurrentCode")}</legend>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          {COLOUR_CODES.map((c) => {
            const on = f.current_code === c;
            return (
              <label key={c} className={clsx("relative flex cursor-pointer flex-col items-center justify-center rounded-lg border-2 px-2 py-3 text-sm font-bold uppercase tracking-wide", on ? "border-fg" : "border-transparent opacity-70 hover:opacity-100", disabled && "cursor-not-allowed")} style={{ background: CODE_COLOR[c], color: onColor(CODE_COLOR[c]) }}>
                <input type="radio" name="current_code" value={c} checked={on} disabled={disabled} onChange={() => set({ current_code: c })} className="peer sr-only" />
                <span className="peer-focus-visible:underline">{name(c)}</span>
                {on && <span className="text-xs font-semibold normal-case opacity-90">{t("selected")}</span>}
              </label>
            );
          })}
        </div>
      </fieldset>
      <p className={clsx("mt-3 text-sm", changed ? "font-medium text-fg" : "text-fg-muted")}>
        {changed ? t("codeChange", { from: name(previous), to: name(f.current_code) }) : t("codeSame", { code: name(previous) })}
        {publicLevel && <span className="block text-xs font-normal text-fg-muted">{t("codePublicRef", { level: publicLevel })}</span>}
      </p>
      {problem("current_code") && <p className="mt-2 text-sm text-warn">{problem("current_code")}</p>}
    </Container>
  );
}

export function ActivitySection({ f, set, problem, disabled, eruptionHint, onUseEvent }: SectionProps & { eruptionHint: { type: string; time: string } | null; onUseEvent: () => void }) {
  const t = useAT();
  const eruption = reportsEruption(f.activity);
  return (
    <Container title={t("secActivity")} description={t("secActivityHint")}>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <FormField label={t("fActivity")} errorText={problem("activity")} stretch>
          <Select value={f.activity} onChange={(e) => set({ activity: e.target.value as NoticeFields["activity"] })} disabled={disabled} options={ACTIVITY.map((a) => ({ value: a, label: t(`act_${a}`) }))} />
        </FormField>
        {f.activity === "last_va_emission" && (
          <FormField label={t("fLastEmission")} description={t("utcHint")} errorText={problem("last_emission_at")} stretch>
            <Input type="datetime-local" value={toUtcInput(f.last_emission_at)} onChange={(e) => set({ last_emission_at: fromUtcInput(e.target.value) })} disabled={disabled} />
          </FormField>
        )}
      </div>
      {eruptionHint && (
        <div className="mt-4 flex flex-wrap items-center gap-3 rounded-lg border border-dashed border-line px-3 py-2 text-sm">
          <Sparkles aria-hidden className="size-4 text-accent" />
          <span className="min-w-0 flex-1 text-fg">{t("hintEvent", { type: eruptionHint.type, time: fmt.utc(eruptionHint.time), ago: fmt.ago(eruptionHint.time) })}</span>
          <Button size="sm" onClick={onUseEvent} disabled={disabled}>
            {t("useAsOnset")}
          </Button>
        </div>
      )}
      <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
        <FormField label={t("fOnset")} description={eruption ? t("utcHint") : t("onsetNilHint")} errorText={problem("onset_kind") ?? problem("onset_at")} stretch>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Select
              width="auto"
              aria-label={t("fOnsetKind")}
              value={f.onset_kind}
              onChange={(e) => set({ onset_kind: e.target.value as NoticeFields["onset_kind"] })}
              disabled={disabled}
              options={[
                { value: "time", label: t("onsetTime") },
                { value: "unknown", label: t("valUnknown") },
                { value: "nil", label: t("valNil") },
              ]}
            />
            {f.onset_kind === "time" && <Input type="datetime-local" aria-label={t("fOnsetAt")} value={toUtcInput(f.onset_at)} onChange={(e) => set({ onset_at: fromUtcInput(e.target.value) })} disabled={disabled} />}
          </div>
        </FormField>
        <FormField label={t("fDuration")} errorText={problem("duration_kind") ?? problem("duration_value")} stretch>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Select width="auto" aria-label={t("fDurationKind")} value={f.duration_kind} onChange={(e) => set({ duration_kind: e.target.value as NoticeFields["duration_kind"] })} disabled={disabled} options={DURATION_KINDS.map((d) => ({ value: d, label: t(`dur_${d}`) }))} />
            {["min", "hr", "day"].includes(f.duration_kind) && <Input type="number" min={1} aria-label={t("fDurationValue")} value={f.duration_value ?? ""} onChange={(e) => set({ duration_value: numOrNull(e.target.value) })} disabled={disabled} />}
          </div>
        </FormField>
      </div>
    </Container>
  );
}

const SOURCE_ICON = { visual: Eye, camera: Camera, pilot: Plane, satellite: Satellite, radar: Radar, other: Eye } as const;
const HEIGHT_SOURCES = ["GND OBSERVER", "WEBCAM", "AIREP", "SATELLITE", "RADAR", "LIDAR"];

export function CloudSection({ f, set, problem, disabled, observations, attached, onUseObservation }: SectionProps & { observations: Observation[]; attached: string[]; onUseObservation: (o: Observation) => void }) {
  const t = useAT();
  const eruption = reportsEruption(f.activity);
  const ft = f.cloud_height_m !== null ? Math.round(toFeet(f.cloud_height_m)) : null;
  return (
    <Container title={t("secCloud")} description={eruption ? t("secCloudHint") : t("secCloudNoEruption")}>
      <fieldset>
        <legend className="mb-2 text-sm font-semibold text-fg">{t("fCloudKind")}</legend>
        <div className="flex flex-wrap gap-2">
          {(["height", "unknown", "none"] as const).map((k) => (
            <label key={k} className={clsx("inline-flex cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-sm", f.cloud_kind === k ? "border-accent bg-accent/10 text-fg" : "border-line text-fg-muted", (disabled || (k === "height" && !eruption)) && "cursor-not-allowed opacity-60")}>
              <input type="radio" name="cloud_kind" className="accent-accent" checked={f.cloud_kind === k} disabled={disabled || (k === "height" && !eruption)} onChange={() => set(k === "none" ? { cloud_kind: k, movement: "no_cloud", cloud_height_m: null, cloud_above: false } : { cloud_kind: k, movement: f.movement === "no_cloud" ? "unknown" : f.movement })} />
              {t(`cloud_${k}`)}
            </label>
          ))}
        </div>
        {problem("cloud_kind") && <p className="mt-2 text-sm text-bad">{problem("cloud_kind")}</p>}
      </fieldset>

      {eruption && observations.length > 0 && (
        <div className="mt-4">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-muted">{t("recentObservations")}</h3>
          <ul className="flex flex-col gap-2">
            {observations.slice(0, 4).map((o) => {
              const Icon = SOURCE_ICON[o.source];
              return (
                <li key={o.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-line px-3 py-2 text-sm">
                  <Icon aria-hidden className="size-4 text-fg-muted" />
                  <span className="min-w-0 flex-1">
                    <span className="font-medium text-fg">{o.height_m !== null ? t("obsHeight", { m: fmt.num(o.height_m), ref: t(`ref_${o.height_ref}`) }) : t("obsNoHeight")}</span>
                    <span className="block text-xs text-fg-muted">
                      {t(`src_${o.source}`)} · {t(`dir_${o.direction}`)} · {fmt.ago(o.observed_at)}
                    </span>
                  </span>
                  <Button size="sm" onClick={() => onUseObservation(o)} disabled={disabled || o.height_m === null}>
                    {attached.includes(o.id) ? t("usedObservation") : t("useObservation")}
                  </Button>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {f.cloud_kind === "height" && (
        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          <FormField label={t("fCloudHeightM")} description={ft !== null ? t("heightBoth", { m: fmt.num(f.cloud_height_m!), ft: fmt.num(ft) }) : t("heightEither")} errorText={problem("cloud_height_m")} stretch>
            <div className="grid grid-cols-2 gap-2">
              <Input type="number" min={0} aria-label={t("heightInM")} value={f.cloud_height_m ?? ""} onChange={(e) => set({ cloud_height_m: numOrNull(e.target.value) })} disabled={disabled} />
              <Input type="number" min={0} aria-label={t("heightInFt")} value={ft ?? ""} onChange={(e) => { const v = numOrNull(e.target.value); set({ cloud_height_m: v === null ? null : Math.round(toMetres(v)) }); }} disabled={disabled} />
            </div>
          </FormField>
          <FormField label={t("fCloudRef")} stretch>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Select aria-label={t("fCloudRef")} value={f.cloud_ref} onChange={(e) => set({ cloud_ref: e.target.value as NoticeFields["cloud_ref"] })} disabled={disabled} options={[{ value: "amsl", label: t("ref_amsl") }, { value: "abv_source", label: t("ref_abv_source") }]} />
              <Select width="auto" aria-label={t("fCloudUnit")} value={f.cloud_unit} onChange={(e) => set({ cloud_unit: e.target.value as NoticeFields["cloud_unit"] })} disabled={disabled} options={[{ value: "M", label: t("unitM") }, { value: "KM", label: t("unitKM") }, { value: "FT", label: t("unitFT") }]} />
            </div>
          </FormField>
          <div className="md:col-span-2">
            <Checkbox checked={f.cloud_above} onChange={(v) => set({ cloud_above: v })} disabled={disabled}>
              {t("fCloudAbove")}
            </Checkbox>
          </div>
        </div>
      )}

      {f.cloud_kind !== "none" && (
        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          <FormField label={t("fHeightSource")} constraintText={counter(t, f.height_source, LIMITS.height_source)} errorText={problem("height_source")} stretch>
            <div className="flex flex-col gap-2">
              <Input value={f.height_source} onChange={(e) => set({ height_source: e.target.value.toUpperCase() })} disabled={disabled} className="uppercase" list="aviation-height-sources" aria-label={t("fHeightSource")} />
              <datalist id="aviation-height-sources">
                {HEIGHT_SOURCES.map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </div>
          </FormField>
          <FormField label={t("fMovement")} errorText={problem("movement")} stretch>
            <Select aria-label={t("fMovement")} value={f.movement} onChange={(e) => set({ movement: e.target.value as NoticeFields["movement"] })} disabled={disabled} options={MOVEMENTS.filter((m) => m !== "no_cloud").map((m) => ({ value: m, label: t(`mov_${m}`) }))} />
          </FormField>
        </div>
      )}
    </Container>
  );
}

export function MessageSection({ f, set, problem, disabled, assessmentHint, onUseAssessment }: SectionProps & { assessmentHint: string | null; onUseAssessment: () => void }) {
  const t = useAT();
  return (
    <Container title={t("secMessage")} description={t("secMessageHint")}>
      <div className="grid grid-cols-1 gap-4">
        <FormField label={t("fRemarks")} description={t("fRemarksHint")} constraintText={counter(t, f.remarks, LIMITS.remarks)} errorText={problem("remarks")} stretch>
          <Textarea rows={4} value={f.remarks} onChange={(e) => set({ remarks: e.target.value.toUpperCase() })} disabled={disabled} className="uppercase" />
        </FormField>
        {assessmentHint && (
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed border-line px-3 py-2 text-sm">
            <Sparkles aria-hidden className="size-4 text-accent" />
            <span className="min-w-0 flex-1 text-fg-muted">{t("hintAssessment")}</span>
            <Button size="sm" onClick={onUseAssessment} disabled={disabled}>
              {t("useAssessment")}
            </Button>
          </div>
        )}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <FormField label={t("fSvo")} errorText={problem("svo")} stretch>
            <Input value={f.svo} onChange={(e) => set({ svo: e.target.value.toUpperCase() })} disabled={disabled} className="uppercase" />
          </FormField>
          <FormField label={t("fNext")} errorText={problem("next_at")} stretch>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Select width="auto" aria-label={t("fNextKind")} value={f.next_kind} onChange={(e) => set({ next_kind: e.target.value as NoticeFields["next_kind"] })} disabled={disabled} options={[{ value: "conditional", label: t("nextConditional") }, { value: "by", label: t("nextBy") }]} />
              {f.next_kind === "by" && <Input type="datetime-local" aria-label={t("fNextAt")} value={toUtcInput(f.next_at)} onChange={(e) => set({ next_at: fromUtcInput(e.target.value) })} disabled={disabled} />}
            </div>
          </FormField>
        </div>
        <FormField label={t("fContacts")} description={t("fContactsHint")} constraintText={counter(t, f.contacts, LIMITS.contacts)} errorText={problem("contacts")} stretch>
          <Textarea rows={2} value={f.contacts} onChange={(e) => set({ contacts: e.target.value.toUpperCase() })} disabled={disabled} className="uppercase" />
        </FormField>
      </div>
    </Container>
  );
}

export function EvidenceList({ observations, ids, onRemove, disabled }: { observations: Observation[]; ids: string[]; onRemove: (id: string) => void; disabled?: boolean }) {
  const t = useAT();
  if (ids.length === 0) return null;
  return (
    <Container title={t("secEvidence")} description={t("secEvidenceHint")}>
      <ul className="flex flex-wrap gap-2">
        {ids.map((id) => {
          const o = observations.find((x) => x.id === id);
          return (
            <li key={id} className="inline-flex items-center gap-2 rounded-full border border-line py-1 pe-1 ps-3 text-sm">
              {o ? `${t(`src_${o.source}`)} · ${o.height_m !== null ? `${fmt.num(o.height_m)} m` : t("obsNoHeight")} · ${fmt.ago(o.observed_at)}` : id}
              <button type="button" onClick={() => onRemove(id)} disabled={disabled} aria-label={t("removeEvidence")} className="rounded-full p-1 text-fg-muted hover:bg-surface-2 hover:text-fg focus-visible:outline-2 focus-visible:outline-accent">
                <X aria-hidden className="size-3.5" />
              </button>
            </li>
          );
        })}
      </ul>
    </Container>
  );
}

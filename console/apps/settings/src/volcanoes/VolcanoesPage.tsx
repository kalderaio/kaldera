/** Each volcano's settings, edited by reviewers, one topic at a time. The topics share one draft and one save. */
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import clsx from "clsx";
import { Braces, Plus } from "lucide-react";
import { useNotify, useT } from "@openkaldera/app-sdk";
import { formatDateTime, SettingsHistoryButton, SettingsSaveBar, SettingsTransfer, usePlatformPermissions, usePlatformSettings, useSaveSettingsDoc, useSettingsDocs, type SettingsEntry } from "@openkaldera/sdk";
import { Button, Dialog, EmptyState, ErrorState, Field, Loading, PageHeader, SectionNav, Select, Textarea, type SectionMark } from "@openkaldera/ui";
import { SETTINGS_BASE, type Band, type VolcanoDoc } from "../api/volcanoSettings";
import { useNetwork, type HazardMap } from "@openkaldera/registry";
import { settingsMessages } from "../messages";
import { VolcanoForm } from "../setup/VolcanoStep";
import { AlertRulesCard, rulesInvalid } from "./AlertRulesCard";
import { SimilarityCard, similarityInvalid } from "./SimilarityCard";
import { AslCard, aslInvalid, type Asl } from "./AslCard";
import { NoiseCard, noiseInvalid, type Noise } from "./NoiseCard";
import { MomentTensorCard, momentTensorInvalid, type MomentTensor } from "./MomentTensorCard";
import { PicksCard, picksInvalid } from "./PicksCard";
import { Detection } from "./DetectionCard";
import { CHANNELS_RE, type Edit } from "./fields";
import { HazardCard } from "./HazardCard";
import { Magnitude } from "./MagnitudeCard";
import { Identity, StationsMap } from "./PlaceCards";
import { Spectral } from "./SpectralCard";
import { Velocity } from "./VelocityCard";
import { broken, changed, countChanges, GROUPS, off, SECTIONS, type SectionId } from "./sections";

const UPDATE = "events.settings.update";
export function VolcanoesPage() {
  const t = useT(settingsMessages);
  const notify = useNotify();
  const docs = useSettingsDocs(SETTINGS_BASE);
  const perms = usePlatformPermissions([UPDATE]);
  const can = perms.can(UPDATE);
  const reason = perms.reason(UPDATE);
  const linked = useSearchParams()[0].get("volcano");
  const [picked, setPicked] = useState<string | null>(linked);
  const [adding, setAdding] = useState(false);
  const [hazards, setHazards] = useState<Record<string, HazardMap | undefined>>({});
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
          <VolcanoEditor key={`${entry.scope}:${entry.version}`} entry={entry} can={can} reason={reason} hazards={hazards[entry.scope]} onHazards={(d) => setHazards((h) => ({ ...h, [entry.scope]: d }))} />
        </>
      )}
      {adding && <AddVolcano existing={scopes} onClose={() => setAdding(false)} onAdded={(id) => setPicked(id)} />}
    </>
  );
}

/** A new volcano, or one the registry has and these settings do not. */
function AddVolcano({ existing, onClose, onAdded }: { existing: string[]; onClose: () => void; onAdded: (id: string) => void }) {
  const t = useT(settingsMessages);
  const notify = useNotify();
  const network = useNetwork();
  const platform = usePlatformSettings();
  const perms = usePlatformPermissions(["registry.volcanoes.create"]);
  const known = (network.data?.volcanoes ?? []).filter((v) => !existing.includes(v.id));
  const [id, setId] = useState("");
  const volcano = known.find((v) => v.id === id) ?? null;
  return (
    <Dialog open size="xl" title={t("addVolcano")} onClose={onClose}>
      {network.isPending || platform.isPending || perms.pending ? (
        <Loading label={t("loading")} />
      ) : !perms.can("registry.volcanoes.create") ? (
        <EmptyState title={t("setupNotAllowed")} description={perms.reason("registry.volcanoes.create") ?? ""} />
      ) : (
        <div className="flex flex-col gap-4">
          {known.length > 0 && (
            <Field label={t("setupVolcanoWhich")}>
              <Select value={id} onChange={(e) => setId(e.target.value)} options={[{ value: "", label: t("setupVolcanoNew") }, ...known.map((v) => ({ value: v.id, label: v.display_name }))]} />
            </Field>
          )}
          <VolcanoForm
            key={id}
            existing={{ volcano, entry: undefined, doc: undefined }}
            zone={platform.data?.settings.defaults.time_zone}
            onDone={(added) => {
              notify({ type: "success", header: t("volcanoSaved", { name: volcano?.display_name ?? added, version: 1 }) });
              onAdded(added);
              onClose();
            }}
          />
        </div>
      )}
    </Dialog>
  );
}

function VolcanoEditor({ entry, can, reason, hazards, onHazards }: { entry: SettingsEntry; can: boolean; reason?: string; hazards: HazardMap | undefined; onHazards: (d: HazardMap | undefined) => void }) {
  const t = useT(settingsMessages);
  const notify = useNotify();
  const saved = useMemo(() => structuredClone(entry.doc) as VolcanoDoc, [entry]);
  const [d, setD] = useState<VolcanoDoc>(saved);
  const [json, setJson] = useState(false);
  const save = useSaveSettingsDoc(SETTINGS_BASE);
  const changes = countChanges(saved, d);
  const invalid = invalidFields(d);
  const name = d.display_name || entry.scope;
  const [params, setParams] = useSearchParams();
  const asked = params.get("section");
  const section: SectionId = asked && Object.hasOwn(SECTIONS, asked) ? (asked as SectionId) : "place";
  const setSection = (id: SectionId) => setParams((p) => { p.set("section", id); return p; });
  const groups = GROUPS.map((g) => ({
    label: t(g.label),
    items: g.items.map((id) => {
      const marks: SectionMark[] = [];
      if (broken(id, invalid)) marks.push({ text: t("markFix"), tone: "bad" });
      else if (id === "hazards" ? hazards : changed(id, saved, d)) marks.push({ text: t("markChanged"), tone: "accent" });
      if (off(id, d)) marks.push({ text: t("markOff"), tone: "muted" });
      return { id, label: t(SECTIONS[id].label), marks };
    }),
  }));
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
      <SectionNav label={t("sectionsLabel")} groups={groups} value={section} onChange={setSection}>
        {section === "place" && (
          <div className="grid items-start gap-4 xl:grid-cols-[20rem_minmax(0,1fr)]">
            <Identity {...ed} />
            <StationsMap {...ed} />
          </div>
        )}
        {section === "hazards" && <HazardCard volcano={entry.scope} name={name} summit={d.location?.summit} can={can} reason={reason} draft={hazards} onDraft={onHazards} />}
        {section === "velocity" && <Velocity {...ed} />}
        {section === "detection" && <Detection {...ed} />}
        {section === "picks" && <PicksCard {...ed} />}
        {section === "magnitude" && <Magnitude {...ed} />}
        {section === "repeating" && <SimilarityCard {...ed} />}
        {section === "moment" && <MomentTensorCard {...ed} />}
        {section === "spectra" && <Spectral {...ed} />}
        {section === "tremor" && <AslCard {...ed} />}
        {section === "noise" && <NoiseCard {...ed} />}
        {section === "alerts" && <AlertRulesCard {...ed} volcano={entry.scope} />}
      </SectionNav>
      <SettingsSaveBar
        changes={section === "hazards" ? 0 : changes}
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

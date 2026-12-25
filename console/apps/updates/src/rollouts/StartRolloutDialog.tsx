import { useMemo, useState, type FormEvent } from "react";
import { STANDARD_FLAVOR, useFleetStations, usePrograms, useReleases, useStartRollout } from "@openkaldera/sdk";
import { FormDialog } from "@openkaldera/registry";
import { Checkbox, Field, Flashbar, Loading, Select, inputClass } from "@openkaldera/ui";
import { WAVE_PRESETS, missingBuilds, parseWaves, programVersions, ringSizes } from "../model";
import { useUpdatesT } from "../text";

type Preset = (typeof WAVE_PRESETS)[number]["id"] | "custom";

export function StartRolloutDialog({ onClose }: { onClose: () => void }) {
  const t = useUpdatesT();
  const releases = useReleases();
  const stations = useFleetStations();
  const programs = usePrograms();
  const start = useStartRollout();
  // "" is the standard agent, "flavor:<name>" a custom agent, anything else a program.
  const [subject, setSubject] = useState("");
  const flavor = subject.startsWith("flavor:") ? subject.slice("flavor:".length) : STANDARD_FLAVOR;
  const program = subject.startsWith("flavor:") ? "" : subject;
  const [version, setVersion] = useState("");
  const [canary, setCanary] = useState<string[]>([]);
  const [preset, setPreset] = useState<Preset>("p25_100");
  const [custom, setCustom] = useState("");
  const [soak, setSoak] = useState(30);
  const [timeout, setTimeoutMinutes] = useState(60);

  const chosen = program ? programs.data?.find((p) => p.id === program) : undefined;
  const agentReleases = useMemo(() => (releases.data ?? []).filter((r) => r.flavor === flavor), [releases.data, flavor]);
  const versions = useMemo(() => {
    if (chosen) return programVersions(chosen).map((g) => ({ version: g.version, platforms: g.platforms }));
    const by = new Map<string, string[]>();
    for (const r of agentReleases) by.set(r.version, [...(by.get(r.version) ?? []), r.platform]);
    return [...by].map(([v, platforms]) => ({ version: v, platforms: platforms.sort() }));
  }, [agentReleases, chosen]);
  const known = useMemo(() => {
    const all = [...(stations.data ?? [])].sort((a, b) => a.station_id.localeCompare(b.station_id));
    return chosen ? all.filter((s) => chosen.stations.includes(s.station_id)) : all.filter((s) => s.flavor === flavor);
  }, [stations.data, chosen, flavor]);
  const flavors = useMemo(
    () => [...new Set([...(releases.data ?? []).map((r) => r.flavor), ...(stations.data ?? []).map((s) => s.flavor)])].filter((f) => f !== STANDARD_FLAVOR).sort(),
    [releases.data, stations.data],
  );

  const waves = preset === "custom" ? parseWaves(custom) : [...WAVE_PRESETS.find((p) => p.id === preset)!.waves];
  const preview = waves ? ringSizes(known.length, canary.length, waves) : [];
  const largest = Math.max(1, ...preview.map((r) => r.size));
  const missing = version ? missingBuilds(known, chosen ? chosen.releases : agentReleases, version) : [];

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!waves) return;
    start.mutate({ ...(program ? { program } : { flavor }), version, canary, waves, soak_minutes: soak, timeout_minutes: timeout }, { onSuccess: onClose });
  };

  return (
    <FormDialog
      open
      panel
      title={t("startTitle")}
      description={program ? t("startDescriptionProgram", { program }) : t("startDescription")}
      onClose={onClose}
      onSubmit={submit}
      pending={start.isPending}
      error={start.error}
      submitLabel={t("startSubmit")}
    >
      {releases.isPending || stations.isPending || programs.isPending ? (
        <Loading />
      ) : (
        <>
          <Field label={t("fieldSubject")} hint={program ? t("fieldSubjectProgramHint") : t("fieldSubjectHint")}>
            <Select
              value={subject}
              onChange={(e) => {
                setSubject(e.target.value);
                setVersion("");
                setCanary([]);
              }}
              options={[
                { value: "", label: t("subjectAgent") },
                ...flavors.map((f) => ({ value: `flavor:${f}`, label: t("subjectFlavor", { flavor: f }) })),
                ...(programs.data ?? []).map((p) => ({ value: p.id, label: t("subjectProgram", { program: p.id }) })),
              ]}
            />
          </Field>
          <Field label={t("fieldVersion")} hint={versions.length ? (program ? t("fieldVersionProgramHint") : t("fieldVersionHint")) : program ? t("noProgramReleases") : t("noReleasesYet")}>
            <Select
              value={version}
              required
              placeholder={t("chooseVersion")}
              onChange={(e) => setVersion(e.target.value)}
              options={versions.map((v) => ({ value: v.version, label: t("versionPlatforms", { version: v.version, platforms: v.platforms.join(", ") }) }))}
            />
          </Field>
          {missing.map((m) => (
            <Flashbar key={m.platform} tone="warn" title={t("missingBuilds", { version, platform: m.platform, stations: m.stations.join(", ") })} />
          ))}

          <fieldset className="flex flex-col gap-1.5">
            <legend className="text-xs font-medium text-fg">{t("fieldCanary")}</legend>
            {known.length === 0 ? (
              <p className="text-xs text-fg-muted">{program ? t("canaryNoneProgram", { program }) : t("canaryNone")}</p>
            ) : (
              <div className="grid max-h-48 grid-cols-2 gap-x-4 gap-y-1.5 overflow-y-auto rounded-lg border border-line p-3 sm:grid-cols-3">
                {known.map((s) => (
                  <Checkbox
                    key={s.station_id}
                    checked={canary.includes(s.station_id)}
                    onChange={(on) => setCanary((c) => (on ? [...c, s.station_id] : c.filter((x) => x !== s.station_id)))}
                  >
                    <span className="font-mono">{s.station_id}</span>
                  </Checkbox>
                ))}
              </div>
            )}
            <span className="text-xs text-fg-muted">
              {t("canaryChosen", { count: canary.length })} · {t("fieldCanaryHint")}
            </span>
          </fieldset>

          <Field label={t("fieldWaves")} hint={t("fieldWavesHint")}>
            <Select
              value={preset}
              onChange={(e) => setPreset(e.target.value as Preset)}
              options={[...WAVE_PRESETS.map((p) => ({ value: p.id, label: t(`wavePreset_${p.id}`) })), { value: "custom", label: t("wavesCustom") }]}
            />
          </Field>
          {preset === "custom" && (
            <Field label={t("wavesCustomLabel")} hint={t("wavesCustomHint")} error={custom && !waves ? t("wavesInvalid") : null}>
              <input className={`${inputClass} font-mono`} value={custom} required placeholder={t("wavesCustomPlaceholder")} onChange={(e) => setCustom(e.target.value)} />
            </Field>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("fieldSoak")} hint={t("fieldSoakHint")}>
              <input className={inputClass} type="number" min={0} step={1} required value={soak} onChange={(e) => setSoak(Number(e.target.value))} />
            </Field>
            <Field label={t("fieldTimeout")} hint={t("fieldTimeoutHint")}>
              <input className={inputClass} type="number" min={5} step={1} required value={timeout} onChange={(e) => setTimeoutMinutes(Number(e.target.value))} />
            </Field>
          </div>

          {preview.length > 0 && (
            <section className="flex flex-col gap-2 rounded-lg bg-surface-2 p-3">
              <h3 className="text-xs font-medium text-fg">{t("previewTitle")}</h3>
              <ol className="flex flex-col gap-1.5">
                {preview.map((r) => {
                  const name = r.name === "canary" ? t("ringCanary") : t("ringWave", { n: r.n });
                  return (
                    <li key={`${r.name}${r.n}`} className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] items-center gap-3 text-xs">
                      <span className="truncate text-fg">{t("previewRing", { name, count: r.size })}</span>
                      <span aria-hidden className="h-2.5 rounded-sm bg-accent/80" style={{ width: `${(100 * r.size) / largest}%`, minWidth: r.size ? 4 : 0 }} />
                    </li>
                  );
                })}
              </ol>
              <p className="text-xs text-fg-muted">
                {t("previewTotal", { count: known.length })} · {t("previewHint")}
              </p>
            </section>
          )}
        </>
      )}
    </FormDialog>
  );
}

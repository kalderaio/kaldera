import { useMemo, useState, type ReactNode } from "react";
import { clsx } from "clsx";
import { useSearchParams } from "react-router";
import { useNotify, useT } from "@openkaldera/app-sdk";
import { formatDateTime, SettingsHistoryButton, SettingsSaveBar, SettingsTransfer, usePlatformPermissions, useQc, useSaveSettingsDoc, useSettingsDocs, type QcReport, type SettingsEntry } from "@openkaldera/sdk";
import { Container, ErrorState, Field, Input, Loading, PageHeader, tabId, Tabs, Textarea } from "@openkaldera/ui";
import { streamHealthMessages } from "../messages";
import { BandEditor, bandProblems, NoiseBackfill, type Band } from "./NoiseTuning";
import { countChanges, parseDuration } from "./rules";

const BASE = "/api/qc/v1/settings";
const SCOPE = "default";
const UPDATE = "qc.settings.update";
const TABS = ["waveforms", "soh", "noise"] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL = { waveforms: "qcTabWaveforms", soh: "qcSohTitle", noise: "qcTabNoise" } as const;
/** The tab that holds a field; the waiting times sit with the waveforms. */
const tabOf = (field: string): Tab => (field.startsWith("noise.") ? "noise" : field === "soh.temperature" ? "soh" : "waveforms");

type Gps = {
  locked_re?: string;
  unlocked_re?: string;
  unlocked_after?: string;
};
type Soh = {
  battery_re?: string;
  temperature_re?: string;
  mass_re?: string;
  battery_warn_v?: number;
  battery_fault_v?: number;
  temp_low_c?: number;
  temp_high_c?: number;
  mass_warn_pct?: number;
  stale?: string;
};
type Noise = {
  flag_hours?: number;
  dead_below_nlnm_pct?: number;
  noisy_above_nhnm_pct?: number;
  min_coverage?: number;
  bands?: Band[];
};
type Tuning = {
  grace?: string;
  min_rate_hz?: number;
  clip_level?: number;
  baseline_minutes?: number;
  history_minutes?: number;
  dead_factor?: number;
  dead_minutes?: number;
  high_factor?: number;
  latency_warn_s?: number;
  incomplete_below?: number;
  gps?: Gps;
  soh?: Soh;
  noise?: Noise;
};
type NumKey = {
  [K in keyof Tuning]-?: Tuning[K] extends number | undefined ? K : never;
}[keyof Tuning];

/** Drops empty fields so a cleared field takes the service's default. */
function clean(t: Tuning): Tuning {
  const drop = <T extends object>(o: T | undefined) => {
    if (!o) return undefined;
    const out = Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== "" && !(typeof v === "number" && Number.isNaN(v))));
    return Object.keys(out).length ? (out as T) : undefined;
  };
  const top = drop({ ...t, gps: undefined, soh: undefined, noise: undefined }) ?? {};
  return { ...top, gps: drop(t.gps), soh: drop(t.soh), noise: drop(t.noise) };
}

/** A Go (RE2) pattern as a browser RegExp, for the preview; RE2's leading (?i) becomes the i flag. */
function browserRe(s: string | undefined): RegExp | null {
  if (!s) return null;
  try {
    return s.startsWith("(?i)") ? new RegExp(s.slice(4), "i") : new RegExp(s);
  } catch {
    return null;
  }
}

/** QC's tuning: what raises each flag, drawn as zones on the scale of what is measured, with today's readings on them. */
export function QcTuningPage() {
  const t = useT(streamHealthMessages);
  const notify = useNotify();
  const docs = useSettingsDocs(BASE);
  const qc = useQc();
  const perms = usePlatformPermissions([UPDATE]);
  const can = perms.can(UPDATE);
  const reason = perms.reason(UPDATE);
  const header = <PageHeader title={t("qcTitle")} description={t("qcDescription")} actions={<SettingsTransfer base={BASE} filename="qc-tuning.json" canImport={can} importReason={reason} onNotice={notify} />} />;
  if (docs.isPending) return <Loading label={t("loading")} />;
  if (docs.isError)
    return (
      <>
        {header}
        <ErrorState error={docs.error} onRetry={() => docs.refetch()} />
      </>
    );
  const entry = docs.data.get(SCOPE);
  return (
    <>
      {header}
      <TuningEditor key={entry?.version ?? 0} entry={entry} report={qc.data ?? null} can={can} reason={reason} />
    </>
  );
}

type Edit = {
  d: Tuning;
  eff: Tuning;
  set: (f: (d: Tuning) => Tuning) => void;
  disabled: boolean;
  report: QcReport | null;
};

function TuningEditor({ entry, report, can, reason }: { entry: SettingsEntry | undefined; report: QcReport | null; can: boolean; reason?: string }) {
  const t = useT(streamHealthMessages);
  const notify = useNotify();
  const saved = useMemo(() => (entry?.doc ?? {}) as Tuning, [entry]);
  const [d, setD] = useState<Tuning>(saved);
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.find((x) => x === params.get("tab")) ?? "waveforms";
  const setTab = (x: Tab) => setParams((p) => { p.set("tab", x); return p; }, { replace: true });
  const save = useSaveSettingsDoc(BASE);
  const defaults = (report?.tuning ?? {}) as Tuning;
  const eff: Tuning = {
    ...defaults,
    ...clean(d),
    gps: { ...defaults.gps, ...clean(d).gps },
    soh: { ...defaults.soh, ...clean(d).soh },
    noise: { ...defaults.noise, ...clean(d).noise },
  };
  const changes = countChanges(clean(saved), clean(d));
  const invalid = invalidFields(d);
  const ed: Edit = { d, eff, set: setD, disabled: !can, report };
  const onSave = (note: string) =>
    save.mutate(
      { scope: SCOPE, version: entry?.version ?? 0, doc: clean(d), note },
      {
        onSuccess: (e) =>
          notify({
            type: "success",
            header: t("rulesSaved", { version: e.version }),
          }),
        onError: (e) =>
          notify({
            type: "error",
            header: t("rulesSaveFailed"),
            content: e.message,
          }),
      },
    );
  return (
    <>
      <p className="mb-4 text-sm text-fg-muted">
        {entry
          ? t("rulesVersionLine", {
              version: entry.version,
              who: entry.updated_by,
              when: formatDateTime(entry.updated_at),
            })
          : t("qcNone")}
        {entry && (
          <span className="ml-2 inline-block align-middle">
            <SettingsHistoryButton base={BASE} scope={SCOPE} label={t("qcTitle")} current={entry.version} canRollback={can} onNotice={notify} />
          </span>
        )}
      </p>
      <Tabs label={t("qcTitle")} panelId="qc-tuning" value={tab} onChange={setTab} tabs={TABS.map((id) => ({ id, label: t(TAB_LABEL[id]), mark: invalid.some((k) => tabOf(k) === id) ? t("qcTabFix") : undefined }))} />
      <div role="tabpanel" id="qc-tuning" aria-labelledby={tabId("qc-tuning", tab)} className={clsx("mt-5 grid grid-cols-1 items-start gap-6", tab !== "noise" && "xl:grid-cols-2")}>
        {tab === "waveforms" && (
          <>
            <Waveform {...ed} />
            <Timing {...ed} />
          </>
        )}
        {tab === "soh" && (
          <>
            <StateOfHealth {...ed} />
            <Patterns {...ed} />
          </>
        )}
        {tab === "noise" && (
          <>
            <NoisePsd {...ed} />
            <NoiseBackfill />
          </>
        )}
      </div>
      <SettingsSaveBar
        changes={changes}
        saving={save.isPending}
        can={can && invalid.length === 0}
        reason={!can ? reason : invalid.length ? t("rulesInvalid", { fields: invalid.join(", ") }) : undefined}
        onSave={onSave}
        onReset={() => setD(saved)}
      />
    </>
  );
}

function invalidFields(d: Tuning): string[] {
  const out: string[] = [];
  const dur = (k: string, v: string | undefined) => v && parseDuration(v) === null && out.push(k);
  dur("grace", d.grace);
  dur("gps.unlocked_after", d.gps?.unlocked_after);
  dur("soh.stale", d.soh?.stale);
  if (d.dead_factor !== undefined && !(d.dead_factor > 0 && d.dead_factor < 1)) out.push("dead_factor");
  if (d.high_factor !== undefined && !(d.high_factor > 1)) out.push("high_factor");
  if (d.incomplete_below !== undefined && !(d.incomplete_below > 0 && d.incomplete_below <= 1)) out.push("incomplete_below");
  if ((d.soh?.temp_low_c === undefined) !== (d.soh?.temp_high_c === undefined)) out.push("soh.temperature");
  const pct = (k: string, v: number | undefined) => v !== undefined && !(v > 0 && v <= 100) && out.push(k);
  pct("noise.dead_below_nlnm_pct", d.noise?.dead_below_nlnm_pct);
  pct("noise.noisy_above_nhnm_pct", d.noise?.noisy_above_nhnm_pct);
  if (d.noise?.flag_hours !== undefined && !(Number.isInteger(d.noise.flag_hours) && d.noise.flag_hours >= 1 && d.noise.flag_hours <= 168)) out.push("noise.flag_hours");
  if (d.noise?.min_coverage !== undefined && !(d.noise.min_coverage > 0 && d.noise.min_coverage <= 1)) out.push("noise.min_coverage");
  out.push(...bandProblems(d.noise?.bands));
  return out;
}

function Num({
  label,
  value,
  placeholder,
  onChange,
  disabled,
  hint,
  step = "any",
}: {
  label: string;
  value: number | undefined;
  placeholder: number | undefined;
  onChange: (v: number | undefined) => void;
  disabled: boolean;
  hint?: string;
  step?: string;
}) {
  return (
    <Field label={label} hint={hint}>
      <Input
        type="number"
        step={step}
        inputMode="decimal"
        value={value ?? ""}
        placeholder={placeholder === undefined ? "" : String(placeholder)}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))}
      />
    </Field>
  );
}

function Dur({
  label,
  value,
  placeholder,
  onChange,
  disabled,
  hint,
}: {
  label: string;
  value: string | undefined;
  placeholder: string | undefined;
  onChange: (v: string | undefined) => void;
  disabled: boolean;
  hint?: string;
}) {
  const t = useT(streamHealthMessages);
  const bad = !!value && parseDuration(value) === null;
  return (
    <Field label={label} hint={hint} error={bad ? t("rulesDurationInvalid") : null}>
      <Input value={value ?? ""} placeholder={placeholder ?? ""} invalid={bad} disabled={disabled} onChange={(e) => onChange(e.target.value.trim() || undefined)} />
    </Field>
  );
}

type Zone = { from: number; to: number; tone: string };

/** One measured quantity's scale: coloured zones, threshold ticks and today's readings as dots. */
function ZoneScale({ min, max, log, zones, marks, dots, unit, label }: { min: number; max: number; log?: boolean; zones: Zone[]; marks: number[]; dots: number[]; unit: string; label: string }) {
  const f = (v: number) => {
    const c = Math.min(max, Math.max(min, v));
    const r = log ? (Math.log10(c) - Math.log10(min)) / (Math.log10(max) - Math.log10(min)) : (c - min) / (max - min);
    return `${(r * 100).toFixed(2)}%`;
  };
  const fmt = (v: number) => `${Number(v.toPrecision(3))}${unit}`;
  return (
    <div role="img" aria-label={label} className="pb-5">
      <div className="relative h-4 overflow-hidden rounded bg-surface-2">
        {zones.map((z, i) => (
          <div
            key={i}
            className="absolute inset-y-0"
            style={{
              left: f(z.from),
              width: `calc(${f(z.to)} - ${f(z.from)})`,
              background: z.tone,
            }}
          />
        ))}
        {dots.map((v, i) => (
          <span key={i} aria-hidden className="absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full border border-surface bg-fg" style={{ left: f(v) }} />
        ))}
      </div>
      <div className="relative">
        {[min, ...marks, max].map((v, i) => (
          <span key={i} className="absolute top-0.5 -translate-x-1/2 text-xs whitespace-nowrap text-fg-muted tabular-nums first:translate-x-0 last:-translate-x-full" style={{ left: f(v) }}>
            {fmt(v)}
          </span>
        ))}
      </div>
    </div>
  );
}

const BAD = "color-mix(in srgb, var(--c-bad) 45%, transparent)";
const WARN = "color-mix(in srgb, var(--c-warn) 45%, transparent)";
const OK = "color-mix(in srgb, var(--c-ok) 30%, transparent)";

function Row({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2 border-t border-line pt-4 first:border-t-0 first:pt-0">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-medium text-fg">{title}</h3>
        {hint && <span className="text-xs text-fg-muted">{hint}</span>}
      </div>
      {children}
    </section>
  );
}

/** Waveform flags: dead and noisy against the stream's own baseline, incomplete minutes, latency. */
function Waveform({ d, eff, set, disabled, report }: Edit) {
  const t = useT(streamHealthMessages);
  const num = (k: NumKey) => (v: number | undefined) => set((x) => ({ ...x, [k]: v }));
  const df = eff.dead_factor ?? 0.1;
  const hf = eff.high_factor ?? 5;
  const inc = (eff.incomplete_below ?? 0.95) * 100;
  const lat = eff.latency_warn_s ?? 15;
  const streams = report?.streams ?? [];
  const ratios = streams.flatMap((s) => (s.last && s.baseline_rms ? [s.last.rms / s.baseline_rms] : [])).filter((v) => v > 0);
  const avail = streams.flatMap((s) => (s.last && s.last.expected > 0 ? [Math.min(100, (100 * s.last.samples) / s.last.expected)] : []));
  const p95 = streams.flatMap((s) => (s.latency_p95 != null ? [s.latency_p95] : []));
  const latMax = Math.max(60, lat * 2);
  return (
    <Container title={t("qcWaveformTitle")} description={t("qcWaveformHint", { n: streams.length })}>
      <div className="flex flex-col gap-4">
        <Row title={t("qcRmsTitle")} hint={t("qcRmsHint")}>
          <ZoneScale
            min={0.01}
            max={100}
            log
            unit="×"
            label={t("qcRmsAria", { dead: df, high: hf })}
            zones={[
              { from: 0.01, to: df, tone: BAD },
              { from: df, to: hf, tone: OK },
              { from: hf, to: 100, tone: WARN },
            ]}
            marks={[df, 1, hf]}
            dots={ratios}
          />
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Num label={t("qcDeadFactor")} value={d.dead_factor} placeholder={eff.dead_factor} onChange={num("dead_factor")} disabled={disabled} />
            <Num label={t("qcDeadMinutes")} value={d.dead_minutes} placeholder={eff.dead_minutes} onChange={num("dead_minutes")} disabled={disabled} step="1" />
            <Num label={t("qcHighFactor")} value={d.high_factor} placeholder={eff.high_factor} onChange={num("high_factor")} disabled={disabled} />
            <Num label={t("qcBaselineMinutes")} value={d.baseline_minutes} placeholder={eff.baseline_minutes} onChange={num("baseline_minutes")} disabled={disabled} step="1" />
          </div>
        </Row>
        <Row title={t("qcAvailTitle")} hint={t("qcAvailHint")}>
          <ZoneScale
            min={80}
            max={100}
            unit="%"
            label={t("qcAvailAria", { pct: inc })}
            zones={[
              { from: 80, to: inc, tone: WARN },
              { from: inc, to: 100, tone: OK },
            ]}
            marks={[inc]}
            dots={avail}
          />
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Num
              label={t("qcIncompleteBelow")}
              value={d.incomplete_below === undefined ? undefined : Math.round(d.incomplete_below * 1000) / 10}
              placeholder={inc}
              onChange={(v) =>
                set((x) => ({
                  ...x,
                  incomplete_below: v === undefined ? undefined : v / 100,
                }))
              }
              disabled={disabled}
            />
          </div>
        </Row>
        <Row title={t("qcLatencyTitle")} hint={t("qcLatencyHint")}>
          <ZoneScale
            min={0}
            max={latMax}
            unit=" s"
            label={t("qcLatencyAria", { s: lat })}
            zones={[
              { from: 0, to: lat, tone: OK },
              { from: lat, to: latMax, tone: WARN },
            ]}
            marks={[lat]}
            dots={p95}
          />
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Num label={t("qcLatencyWarn")} value={d.latency_warn_s} placeholder={eff.latency_warn_s} onChange={num("latency_warn_s")} disabled={disabled} />
            <Num label={t("qcClipLevel")} hint={t("qcClipHint")} value={d.clip_level} placeholder={eff.clip_level} onChange={num("clip_level")} disabled={disabled} step="1" />
            <Num label={t("qcMinRate")} hint={t("qcMinRateHint")} value={d.min_rate_hz} placeholder={eff.min_rate_hz} onChange={num("min_rate_hz")} disabled={disabled} />
          </div>
        </Row>
      </div>
    </Container>
  );
}

/** The noise PSD's flags: the share of periods whose median sits outside the noise models, with today's channels on the scales. */
function NoisePsd({ d, eff, set, disabled, report }: Edit) {
  const t = useT(streamHealthMessages);
  const n = (k: keyof Noise) => (v: number | undefined) => set((x) => ({ ...x, noise: { ...x.noise, [k]: v } }));
  const dead = eff.noise?.dead_below_nlnm_pct ?? 50;
  const noisy = eff.noise?.noisy_above_nhnm_pct ?? 50;
  const states = (report?.streams ?? []).flatMap((s) => (s.noise ? [s.noise] : []));
  const below = states.flatMap((s) => (s.below_nlnm_pct === null ? [] : [s.below_nlnm_pct]));
  const above = states.flatMap((s) => (s.above_nhnm_pct === null ? [] : [s.above_nhnm_pct]));
  return (
    <Container title={t("qcNoiseTitle")} description={t("qcNoiseHint", { n: states.length, hours: eff.noise?.flag_hours ?? 6 })}>
      <div className="@container">
        <div className="grid items-start gap-4 @3xl:grid-cols-2 @3xl:gap-8">
          <div className="flex flex-col gap-2">
            <Row title={t("qcNoiseBelowTitle")}>
              <ZoneScale min={0} max={100} unit="%" label={t("qcNoiseBelowAria", { pct: dead })} zones={[{ from: 0, to: dead, tone: OK }, { from: dead, to: 100, tone: BAD }]} marks={[dead]} dots={below} />
            </Row>
            <Row title={t("qcNoiseAboveTitle")}>
              <ZoneScale min={0} max={100} unit="%" label={t("qcNoiseAboveAria", { pct: noisy })} zones={[{ from: 0, to: noisy, tone: OK }, { from: noisy, to: 100, tone: WARN }]} marks={[noisy]} dots={above} />
            </Row>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Num label={t("qcNoiseDeadPct")} value={d.noise?.dead_below_nlnm_pct} placeholder={eff.noise?.dead_below_nlnm_pct} onChange={n("dead_below_nlnm_pct")} disabled={disabled} />
            <Num label={t("qcNoiseNoisyPct")} value={d.noise?.noisy_above_nhnm_pct} placeholder={eff.noise?.noisy_above_nhnm_pct} onChange={n("noisy_above_nhnm_pct")} disabled={disabled} />
            <Num label={t("qcNoiseHours")} value={d.noise?.flag_hours} placeholder={eff.noise?.flag_hours} onChange={n("flag_hours")} disabled={disabled} step="1" />
            <Num label={t("qcNoiseCoverage")} hint={t("qcNoiseCoverageHint")} value={d.noise?.min_coverage} placeholder={eff.noise?.min_coverage} onChange={n("min_coverage")} disabled={disabled} />
          </div>
        </div>
        <div className="mt-4">
          <Row title={t("qcBandsTitle")} hint={t("qcBandsHint")}>
            <BandEditor
              bands={d.noise?.bands}
              effective={eff.noise?.bands ?? []}
              disabled={disabled}
              onChange={(bands) => set((x) => ({ ...x, noise: { ...x.noise, bands } }))}
            />
          </Row>
        </div>
      </div>
    </Container>
  );
}

/** How long QC waits: the grace before a minute is final, GPS unlock and stale state of health. */
function Timing({ d, eff, set, disabled }: Edit) {
  const t = useT(streamHealthMessages);
  const grace = parseDuration(eff.grace ?? "2m") ?? 120_000;
  const gps = parseDuration(eff.gps?.unlocked_after ?? "10m") ?? 600_000;
  const stale = parseDuration(eff.soh?.stale ?? "15m") ?? 900_000;
  const span = Math.max(grace, gps, stale) * 1.15;
  const bars: [string, number, string][] = [
    [t("qcGrace"), grace, "var(--c-info)"],
    [t("qcGpsAfter"), gps, "var(--c-warn)"],
    [t("qcSohStale"), stale, "var(--c-fg-muted)"],
  ];
  return (
    <Container title={t("qcTimingTitle")} description={t("qcTimingHint")}>
      <div className="@container">
        <div className="grid items-center gap-4 @3xl:grid-cols-2 @3xl:gap-8">
          <div role="img" aria-label={bars.map(([l, v]) => `${l} ${Math.round(v / 1000)} s`).join(", ")} className="flex flex-col gap-1.5">
            {bars.map(([l, v, tone]) => (
              <div key={l} className="grid grid-cols-[8rem_minmax(0,1fr)] items-center gap-2 text-xs text-fg-muted">
                <span className="truncate">{l}</span>
                <div className="h-3 rounded-sm bg-surface-2">
                  <div className="h-3 rounded-sm" style={{ width: `${(100 * v) / span}%`, background: tone }} />
                </div>
              </div>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Dur label={t("qcGrace")} value={d.grace} placeholder={eff.grace} onChange={(v) => set((x) => ({ ...x, grace: v }))} disabled={disabled} />
            <Dur label={t("qcGpsAfter")} value={d.gps?.unlocked_after} placeholder={eff.gps?.unlocked_after} onChange={(v) => set((x) => ({ ...x, gps: { ...x.gps, unlocked_after: v } }))} disabled={disabled} />
            <Dur label={t("qcSohStale")} value={d.soh?.stale} placeholder={eff.soh?.stale} onChange={(v) => set((x) => ({ ...x, soh: { ...x.soh, stale: v } }))} disabled={disabled} />
            <Num label={t("qcHistoryMinutes")} value={d.history_minutes} placeholder={eff.history_minutes} onChange={(v) => set((x) => ({ ...x, history_minutes: v }))} disabled={disabled} step="1" />
          </div>
        </div>
      </div>
    </Container>
  );
}

/** State-of-health limits on the volt, degree and percent scales, with every station's latest reading. */
function StateOfHealth({ d, eff, set, disabled, report }: Edit) {
  const t = useT(streamHealthMessages);
  const s = eff.soh ?? {};
  const setSoh = (k: keyof Soh) => (v: number | undefined) => set((x) => ({ ...x, soh: { ...x.soh, [k]: v } }));
  const soh = report?.soh ?? [];
  const bf = s.battery_fault_v ?? 11.5;
  const bw = s.battery_warn_v ?? 12;
  const lo = s.temp_low_c ?? -5;
  const hi = s.temp_high_c ?? 55;
  const mw = s.mass_warn_pct ?? 50;
  const volts = soh.flatMap((x) => (x.battery_v != null ? [x.battery_v] : []));
  const temps = soh.flatMap((x) => (x.temperature_c != null ? [x.temperature_c] : []));
  const mass = soh.flatMap((x) => Object.values(x.mass_position_pct));
  const vmin = Math.min(10, bf - 1, ...volts);
  const vmax = Math.max(15, bw + 1, ...volts);
  const tmin = Math.min(-20, lo - 5, ...temps);
  const tmax = Math.max(70, hi + 5, ...temps);
  return (
    <Container title={t("qcSohTitle")} description={t("qcSohHint", { n: soh.length })}>
      <div className="flex flex-col gap-4">
        <Row title={t("qcBattery")}>
          <ZoneScale
            min={vmin}
            max={vmax}
            unit=" V"
            label={t("qcBatteryAria", { fault: bf, warn: bw })}
            zones={[
              { from: vmin, to: bf, tone: BAD },
              { from: bf, to: bw, tone: WARN },
              { from: bw, to: vmax, tone: OK },
            ]}
            marks={[bf, bw]}
            dots={volts}
          />
          <div className="grid grid-cols-2 gap-3">
            <Num label={t("qcBatteryFault")} value={d.soh?.battery_fault_v} placeholder={s.battery_fault_v} onChange={setSoh("battery_fault_v")} disabled={disabled} />
            <Num label={t("qcBatteryWarn")} value={d.soh?.battery_warn_v} placeholder={s.battery_warn_v} onChange={setSoh("battery_warn_v")} disabled={disabled} />
          </div>
        </Row>
        <Row title={t("qcTemperature")}>
          <ZoneScale
            min={tmin}
            max={tmax}
            unit=" °C"
            label={t("qcTemperatureAria", { lo, hi })}
            zones={[
              { from: tmin, to: lo, tone: BAD },
              { from: lo, to: hi, tone: OK },
              { from: hi, to: tmax, tone: BAD },
            ]}
            marks={[lo, hi]}
            dots={temps}
          />
          <div className="grid grid-cols-2 gap-3">
            <Num label={t("qcTempLow")} value={d.soh?.temp_low_c} placeholder={s.temp_low_c} onChange={setSoh("temp_low_c")} disabled={disabled} />
            <Num label={t("qcTempHigh")} value={d.soh?.temp_high_c} placeholder={s.temp_high_c} onChange={setSoh("temp_high_c")} disabled={disabled} />
          </div>
        </Row>
        <Row title={t("qcMass")}>
          <ZoneScale
            min={-100}
            max={100}
            unit="%"
            label={t("qcMassAria", { pct: mw })}
            zones={[
              { from: -100, to: -mw, tone: WARN },
              { from: -mw, to: mw, tone: OK },
              { from: mw, to: 100, tone: WARN },
            ]}
            marks={[-mw, 0, mw]}
            dots={mass}
          />
          <div className="grid grid-cols-2 gap-3">
            <Num label={t("qcMassWarn")} value={d.soh?.mass_warn_pct} placeholder={s.mass_warn_pct} onChange={setSoh("mass_warn_pct")} disabled={disabled} />
          </div>
        </Row>
      </div>
    </Container>
  );
}

/** The patterns that read status text, tried live on what the stations report now and on a sample line. */
function Patterns({ d, eff, set, disabled, report }: Edit) {
  const t = useT(streamHealthMessages);
  const [sample, setSample] = useState("");
  const gps = (report?.gps ?? []).filter((g) => g.text);
  const locked = browserRe(eff.gps?.locked_re);
  const unlocked = browserRe(eff.gps?.unlocked_re);
  const verdict = (text: string) => (unlocked?.test(text) ? "unlocked" : locked?.test(text) ? "locked" : "none");
  const pat = (group: "gps" | "soh", k: string, label: string, hint?: string) => {
    const v = (d[group] as Record<string, string | undefined> | undefined)?.[k];
    const ph = (eff[group] as Record<string, string | undefined> | undefined)?.[k];
    const shown = v ?? ph;
    const bad = !!v && !browserRe(v);
    return (
      <Field label={label} hint={bad ? t("qcPatternNoPreview") : hint}>
        <Input
          className="font-mono text-xs"
          value={v ?? ""}
          placeholder={ph ?? ""}
          disabled={disabled}
          spellCheck={false}
          onChange={(e) =>
            set((x) => ({
              ...x,
              [group]: { ...x[group], [k]: e.target.value || undefined },
            }))
          }
        />
        {sample && shown && <SampleMatch re={browserRe(shown)} text={sample} />}
      </Field>
    );
  };
  return (
    <Container title={t("qcPatternsTitle")} description={t("qcPatternsHint")}>
      <div className="@container">
        <div className="grid gap-x-6 gap-y-3 @3xl:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-3">
          {pat("gps", "locked_re", t("qcGpsLocked"))}
          {pat("gps", "unlocked_re", t("qcGpsUnlocked"), t("qcGpsUnlockedHint"))}
          {gps.length > 0 && (
            <ul aria-label={t("qcGpsLive")} className="flex flex-col gap-1 rounded-lg border border-line p-2 text-xs">
              {gps.slice(0, 8).map((g) => {
                const v = verdict(g.text);
                return (
                  <li key={g.station} className="grid grid-cols-[6rem_6rem_minmax(0,1fr)] items-baseline gap-2">
                    <span className="font-mono">{g.station.replace("_", ".")}</span>
                    <span className={v === "unlocked" ? "text-bad" : v === "locked" ? "text-ok" : "text-fg-muted"}>
                      {t(v === "unlocked" ? "qcGpsVerdictUnlocked" : v === "locked" ? "qcGpsVerdictLocked" : "qcGpsVerdictNone")}
                    </span>
                    <span className="truncate font-mono text-fg-muted" title={g.text}>
                      {g.text}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-3">
          {pat("soh", "battery_re", t("qcBatteryRe"), t("qcNumberGroupHint"))}
          {pat("soh", "temperature_re", t("qcTemperatureRe"), t("qcNumberGroupHint"))}
          {pat("soh", "mass_re", t("qcMassRe"), t("qcMassGroupHint"))}
          <Field label={t("qcSample")} hint={t("qcSampleHint")}>
            <Textarea rows={2} className="font-mono text-xs" value={sample} spellCheck={false} onChange={(e) => setSample(e.target.value)} />
          </Field>
        </div>
        </div>
      </div>
    </Container>
  );
}

function SampleMatch({ re, text }: { re: RegExp | null; text: string }) {
  const t = useT(streamHealthMessages);
  const m = re ? text.match(re) : null;
  return <span className={m ? "mt-1 block text-xs text-ok" : "mt-1 block text-xs text-fg-muted"}>{m ? t("qcSampleMatch", { groups: m.slice(1).join(" · ") || m[0] }) : t("qcSampleNoMatch")}</span>;
}

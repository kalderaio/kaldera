/**
 * The analysis workbench: one channel over a time range, its instrument response removed in the worker, with the
 * spectrum and PSD of a signal and a noise window, particle motion of the station's three components, and the
 * response itself. Hosts give it a client, channels and a range; it is the same panel in every app.
 */
import { useEffect, useId, useMemo, useState } from "react";
import { formatNumber, useT } from "@openkaldera/i18n";
import { Badge, Button, fieldClassXs, FigureButton, IconButton, Select, Tabs } from "@openkaldera/ui";
import { Pin, X } from "lucide-react";
import type { WaveClient } from "../client";
import { defaultPreFilter, OUTPUT_UNIT, responseCurve, type Output, type PreFilter } from "../dsp/deconvolve";
import { responseKind, type ChannelResponse } from "../dsp/response";
import type { FiBands } from "../dsp/spectrum";
import type { Correction, SpectrumCurve } from "../engine/workbench";
import { formatInstant } from "../time";
import { channelCode, componentsOf, stationOf } from "./components";
import { LogPlot, type LogBand, type LogSeries } from "./LogPlot";
import { workbenchMessages } from "./messages";
import { MAX_PINS, seriesColor, useDarkTheme } from "./palette";
import { BazMap, Hodograms, type Place } from "./Particle";
import { TraceStrip, type Win } from "./TraceStrip";
import { formatHz, formatValue, scientific, siUnit } from "./units";
import { ProcessingRow, StackView, StaLtaView, type NotchState, type WorkbenchPick } from "./SignalTabs";
import { NOTCH_Q } from "../dsp/notch";
import { STALTA_DEFAULTS, type StaLtaTuning } from "../dsp/stalta";
import type { Processing } from "../engine/workbench";
import { MAX_RANGE_MS, rangeOf, useLatest, useLoaded } from "./useWorkbench";
import { useWidth } from "./useWidth";

export type WorkbenchChannel = { sid: string; label: string };

/** Where the FI bands come from: a volcano's spectral settings, a volcano without them, or no volcano at all. */
export type FiSource = { kind: "bands"; bands: FiBands; volcano: string } | { kind: "unset"; volcano: string } | { kind: "none" };

export type WorkbenchProps = {
  client: WaveClient;
  timeZone: string;
  /** Channels to choose from. */
  channels: WorkbenchChannel[];
  /** Every SID the other two components may be found among; the channels by default. */
  available?: string[];
  sid: string;
  onSid: (sid: string) => void;
  range: { start: number; end: number };
  /** A suggested signal window (an event's), adopted whenever it changes. */
  signal?: Win | null;
  fi: FiSource;
  /** Stations and the summit, for the back-azimuth map. */
  places?: Place[];
  /** The volcano's mains frequency, the notch's default. */
  mainsHz?: number | null;
  /** The volcano's detector settings, for the STA/LTA view (the detector's defaults when absent). */
  detector?: StaLtaTuning | null;
  /** Phase picks to align stacks on. */
  picks?: WorkbenchPick[];
};

type OutputChoice = "counts" | Output;
type Tab = "spectrum" | "particle" | "response" | "detector" | "stack";
type PinItem = { id: string; label: string; slot: number; unit: string; curve: SpectrumCurve };

const OUTPUTS: { id: OutputChoice; key: "outCounts" | "outVelocity" | "outDisplacement" | "outAcceleration" | "outWoodAnderson" }[] = [
  { id: "velocity", key: "outVelocity" },
  { id: "displacement", key: "outDisplacement" },
  { id: "acceleration", key: "outAcceleration" },
  { id: "wood-anderson", key: "outWoodAnderson" },
  { id: "counts", key: "outCounts" },
];

/** Windows for a hinted signal, else around the trace's peak once known, else the middle of the range; noise before the signal, or after it when there is no room. */
function defaultWindows(t0: number, t1: number, hint?: Win | null, peakMs?: number): { signal: Win; noise: Win | null } {
  const span = t1 - t0;
  let signal: Win = [t0 + span * 0.4, t0 + span * 0.7];
  if (hint && hint[1] > t0 && hint[0] < t1) signal = [Math.max(t0, hint[0]), Math.min(t1, hint[1])];
  else if (peakMs !== undefined && peakMs > t0 && peakMs < t1) {
    const len = span * 0.2;
    const a = Math.min(Math.max(t0, peakMs - len * 0.3), t1 - len);
    signal = [a, a + len];
  }
  const want = signal[1] - signal[0];
  const before = Math.min(want, (signal[0] - t0) * 0.9);
  if (before >= 1000) {
    const pad = (signal[0] - t0 - before) / 2;
    return { signal, noise: [signal[0] - before - pad, signal[0] - pad] };
  }
  const after = Math.min(want, (t1 - signal[1]) * 0.9);
  if (after >= 1000) {
    const pad = (t1 - signal[1] - after) / 2;
    return { signal, noise: [signal[1] + pad, signal[1] + pad + after] };
  }
  return { signal, noise: null };
}

export function Workbench({ client, timeZone, channels, available, sid, onSid, range, signal: hint, fi, places = [], mainsHz = null, detector = null, picks = [] }: WorkbenchProps) {
  const t = useT(workbenchMessages);
  const dark = useDarkTheme();
  const panelId = useId();
  const [root, width] = useWidth<HTMLDivElement>(360);
  const wide = width >= 760;
  const t1 = range.end;
  const t0 = Math.max(range.start, t1 - MAX_RANGE_MS);
  const sids = useMemo(() => available ?? channels.map((c) => c.sid), [available, channels]);
  const label = channels.find((c) => c.sid === sid)?.label ?? channelCode(sid);

  const [choice, setChoice] = useState<OutputChoice>("velocity");
  const [customPre, setCustomPre] = useState<PreFilter | null>(null);
  const [waterLevel, setWaterLevel] = useState(60);
  const [notch, setNotch] = useState<NotchState>({ on: false, hz: mainsHz ?? 50, harmonics: true });
  useEffect(() => setNotch((n) => ({ ...n, hz: mainsHz ?? n.hz })), [mainsHz]);
  const [resampleHz, setResampleHz] = useState<number | null>(null);
  const [tab, setTab] = useState<Tab>("spectrum");
  const [pins, setPins] = useState<PinItem[]>([]);
  const [win, setWin] = useState(() => defaultWindows(t0, t1, hint));
  const hintKey = hint ? `${hint[0]}|${hint[1]}` : "";
  // Without a hint the windows follow the trace's peak until someone moves one.
  const [moved, setMoved] = useState(false);
  useEffect(() => {
    setWin(defaultWindows(t0, t1, hint));
    setMoved(false);
  }, [hintKey, t0, t1]); // eslint-disable-line react-hooks/exhaustive-deps

  const loaded = useLoaded(client, [sid], t0, t1);
  const resp: ChannelResponse | null = loaded.responses.get(sid) ?? null;
  const kind = loaded.status === "ready" ? responseKind(resp) : null;
  const output: OutputChoice = kind === "none" ? "counts" : choice;
  const rate = resp?.sample_rate ?? 100;
  const pre = customPre ?? defaultPreFilter(rate, (t1 - t0) / 1000);
  const correction: Correction = output === "counts" ? null : { output, preFilter: pre, waterLevel };
  const unit = output === "counts" ? "counts" : OUTPUT_UNIT[output];
  const processing: Processing | undefined = notch.on || resampleHz ? { notch: notch.on && notch.hz > 0 && notch.hz < rate / 2 ? { f: notch.hz, q: NOTCH_Q, harmonics: notch.harmonics ? 3 : 1 } : null, resampleHz } : undefined;
  const corrKey = JSON.stringify([correction, processing]);
  const ready = loaded.status === "ready";
  const range0 = rangeOf(sid, t0, t1, correction, processing);

  const trace = useLatest(ready ? () => client.workbenchTrace(range0, Math.max(200, width - 60)) : null, [ready, loaded.version, sid, t0, t1, corrKey, Math.round(width / 40)]);
  const autoPeak = !hint && !moved && trace.data?.status === "ok" ? trace.data.peakMs : undefined;
  useEffect(() => {
    if (autoPeak !== undefined) setWin(defaultWindows(t0, t1, null, autoPeak));
  }, [autoPeak, t0, t1]);
  const bands = fi.kind === "bands" ? fi.bands : null;
  const spec = useLatest(
    ready ? () => client.workbenchSpectrum(range0, win.signal, win.noise, bands) : null,
    [ready, loaded.version, sid, t0, t1, corrKey, win.signal[0], win.signal[1], win.noise?.[0], win.noise?.[1], JSON.stringify(bands)],
    60,
  );

  const comps = componentsOf(sid, sids);
  const three = comps.length === 3;
  const particleLoaded = useLoaded(client, tab === "particle" && three ? comps : [], t0, t1);
  const particle = useLatest(
    tab === "particle" && three && particleLoaded.status === "ready"
      ? () => client.workbenchParticle(comps.map((s) => rangeOf(s, t0, t1, correction, processing)) as [ReturnType<typeof rangeOf>, ReturnType<typeof rangeOf>, ReturnType<typeof rangeOf>], win.signal)
      : null,
    [tab, three, particleLoaded.version, comps.join(), t0, t1, corrKey, win.signal[0], win.signal[1]],
    60,
  );

  // Pinned spectra share a unit; a different output clears them only when asked.
  const pinUnit = pins[0]?.unit ?? null;
  const unitMismatch = pinUnit !== null && pinUnit !== unit;
  const s = spec.data?.status === "ok" ? spec.data : null;
  const fmt = (v: number) => formatValue(v, unit, t("counts"));
  const fmtPsd = (v: number) => `${formatNumber(v, { maximumSignificantDigits: 3, notation: "scientific" })}`;
  const windowText = (w: Win) =>
    t("windowValue", {
      from: formatInstant(w[0], timeZone, false).slice(11),
      to: formatInstant(w[1], timeZone, false).slice(11),
      seconds: formatNumber((w[1] - w[0]) / 1000, { maximumFractionDigits: 1 }),
    });
  const outputName = t(OUTPUTS.find((o) => o.id === output)!.key);
  const station = stationOf(sid);

  const addPin = () => {
    if (!s?.signal || pins.length >= MAX_PINS || unitMismatch) return;
    const used = new Set(pins.map((p) => p.slot));
    const slot = [1, 2, 3, 4].find((k) => !used.has(k)) ?? 1;
    setPins([
      ...pins,
      { id: `${sid}|${win.signal[0]}|${Date.now()}`, label: t("pinnedLabel", { channel: label, from: formatInstant(win.signal[0], timeZone, false).slice(11) }), slot, unit, curve: s.signal },
    ]);
  };

  const fminX = s ? Math.max(s.fmin, 0.001) : 0.1;
  const x: [number, number] = [fminX, s?.nyquist || rate / 2];
  const current = seriesColor(0, dark);
  const ampSeries: LogSeries[] = [
    ...pins.map((p) => ({ id: p.id, label: p.label, color: seriesColor(p.slot, dark), f: p.curve.f, v: p.curve.amp })),
    ...(s?.noise ? [{ id: "noise", label: t("noise"), color: "var(--c-fg-subtle)", dashed: true, f: s.noise.f, v: s.noise.amp }] : []),
    ...(s?.signal ? [{ id: "signal", label: pins.length ? t("current") : t("signal"), color: current, f: s.signal.f, v: s.signal.amp }] : []),
  ];
  const psdSeries: LogSeries[] = [
    ...pins.map((p) => ({ id: p.id, label: p.label, color: seriesColor(p.slot, dark), f: p.curve.psdF, v: p.curve.psd })),
    ...(s?.noise ? [{ id: "noise", label: t("noise"), color: "var(--c-fg-subtle)", dashed: true, f: s.noise.psdF, v: s.noise.psd }] : []),
    ...(s?.signal ? [{ id: "signal", label: pins.length ? t("current") : t("signal"), color: current, f: s.signal.psdF, v: s.signal.psd }] : []),
  ];
  const fiBands: LogBand[] = bands
    ? [
        { lo: bands.lower[0], hi: bands.lower[1], label: t("fiLower"), fill: "color-mix(in srgb, var(--c-teal) 12%, transparent)" },
        { lo: bands.upper[0], hi: bands.upper[1], label: t("fiUpper"), fill: "color-mix(in srgb, var(--c-warn) 12%, transparent)" },
      ]
    : [];
  const markers = [...(s?.peak ? [{ f: s.peak.f, label: t("peak"), color: "var(--c-bad)" }] : []), ...(s?.centroid ? [{ f: s.centroid, label: t("centroid"), color: "var(--c-teal)" }] : [])];
  const plotH = wide ? 230 : 190;
  const specUnit = unit === "counts" ? t("counts") : unit;

  return (
    <div ref={root} className="flex min-w-0 flex-col gap-[var(--d-gap)] p-[var(--d-pad)] text-sm" data-workbench="">
      {/* Controls in one row: channel, output, correction. */}
      <div className="flex flex-wrap items-end gap-[var(--d-gap-s)]">
        <label className="flex min-w-[9rem] flex-1 flex-col gap-[var(--d-label-gap)] text-xs font-medium text-fg-muted">
          {t("channel")}
          <Select fieldSize="xs" value={sid} onChange={(e) => onSid(e.target.value)} options={channels.map((c) => ({ value: c.sid, label: c.label }))} />
        </label>
        <label className="flex min-w-[9rem] flex-1 flex-col gap-[var(--d-label-gap)] text-xs font-medium text-fg-muted">
          {t("output")}
          <Select
            fieldSize="xs"
            value={output}
            onChange={(e) => setChoice(e.target.value as OutputChoice)}
            options={OUTPUTS.map((o) => ({ value: o.id, label: t(o.key), disabled: kind === "none" && o.id !== "counts" }))}
          />
        </label>
      </div>

      <ResponseNote kind={kind} resp={resp} label={label} pending={loaded.status === "loading"} />

      {output !== "counts" && (
        <details className="rounded-md border border-line bg-surface-2/40 px-2 py-1">
          <summary className="cursor-pointer text-xs font-semibold text-fg-muted">{t("correctionSummary", { corners: pre.map((v) => formatHz(v)).join(" / "), level: waterLevel })}</summary>
          <CorrectionForm pre={pre} custom={!!customPre} nyquist={rate / 2} onPre={setCustomPre} waterLevel={waterLevel} onWaterLevel={setWaterLevel} />
        </details>
      )}

      <ProcessingRow notch={notch} onNotch={setNotch} mainsHz={mainsHz} resampleHz={resampleHz} onResample={setResampleHz} rate={resp?.sample_rate ?? 100} />

      {loaded.status === "error" ? (
        <p role="alert" className="rounded-md border border-bad/30 bg-bad-soft px-2 py-1 text-bad">
          {t("loadError", { error: loaded.error ?? "" })}
        </p>
      ) : (
        <section aria-busy={!trace.data || trace.pending} className="min-w-0">
          <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-3 text-xs">
            <h3 className="font-semibold text-fg">{t("trace", { channel: label, output: outputName })}</h3>
            <span className="ms-auto tabular-nums text-fg-muted">
              {trace.data?.status === "ok" && t("peakValue", { value: fmt(trace.data.peak) })}
              {trace.data?.status === "ok" && trace.data.elapsedMs > 0 && ` · ${t("removed", { ms: Math.round(trace.data.elapsedMs) })}`}
            </span>
            <FigureButton target={root} title={t("trace", { channel: label, output: outputName })} size="xs" />
          </div>
          {trace.data?.status === "no-data" ? (
            <p className="rounded-md border border-line px-3 py-6 text-center text-fg-muted">{t("noData", { channel: label })}</p>
          ) : (
            <TraceStrip
              trace={trace.data}
              t0={t0}
              t1={t1}
              signal={win.signal}
              noise={win.noise}
              onSignal={(w) => {
                setMoved(true);
                setWin((v) => ({ ...v, signal: w }));
              }}
              onNoise={(w) => {
                setMoved(true);
                setWin((v) => ({ ...v, noise: w }));
              }}
              timeZone={timeZone}
              height={wide ? 150 : 120}
              label={t("traceLabel", {
                channel: label,
                output: outputName,
                from: formatInstant(t0, timeZone, false),
                to: formatInstant(t1, timeZone, false),
                peak: trace.data?.status === "ok" ? fmt(trace.data.peak) : t("none"),
              })}
              signalLabel={t("signalWindow")}
              noiseLabel={t("noiseWindow")}
              signalShort={t("signal")}
              noiseShort={t("noise")}
              windowText={windowText}
              countsLabel={t("counts")}
            />
          )}
          <div className="mt-0.5 flex flex-wrap items-center justify-between gap-[var(--d-gap-s)] text-xs text-fg-muted">
            <span>{t("windowHint")}</span>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                setMoved(true);
                setWin((v) => (v.noise ? { ...v, noise: null } : { ...v, noise: defaultWindows(t0, t1, v.signal).noise ?? [t0, t0 + Math.min(10_000, (t1 - t0) / 5)] }));
              }}
            >
              {win.noise ? t("removeNoise") : t("addNoise")}
            </Button>
          </div>
        </section>
      )}

      <div>
        <Tabs
          label={t("tabs")}
          panelId={panelId}
          value={tab}
          onChange={setTab}
          tabs={[
            { id: "spectrum", label: t("tabSpectrum") },
            { id: "particle", label: t("tabParticle") },
            { id: "response", label: t("tabResponse") },
            { id: "detector", label: t("tabDetector") },
            { id: "stack", label: t("tabStack") },
          ]}
        />
        <div role="tabpanel" id={panelId} aria-labelledby={`${panelId}-tab-${tab}`} aria-busy={tab === "spectrum" ? spec.pending : tab === "particle" ? particle.pending : false} className="pt-[var(--d-gap-s)]">
          {tab === "spectrum" && (
            <div className="flex flex-col gap-[var(--d-gap-s)]">
              <dl className="grid gap-[var(--d-gap-s)]" style={{ gridTemplateColumns: `repeat(${width >= 520 ? 4 : 2}, minmax(0, 1fr))` }}>
                <Stat label={t("peak")} value={s?.peak ? `${formatHz(s.peak.f)} Hz` : t("none")} sub={s?.peak ? fmt(s.peak.value) : undefined} swatch="var(--c-bad)" />
                <Stat label={t("centroid")} value={s?.centroid ? `${formatHz(s.centroid)} Hz` : t("none")} swatch="var(--c-teal)" />
                <Stat label={t("fi")} value={s?.fi !== null && s?.fi !== undefined ? formatNumber(s.fi, { maximumFractionDigits: 2, signDisplay: "exceptZero" }) : t("none")} />
                <Stat label={t("snr")} value={s?.snrDb !== null && s?.snrDb !== undefined ? t("snrValue", { db: formatNumber(s.snrDb, { maximumFractionDigits: 1 }) }) : t("none")} />
              </dl>
              <p className="text-xs text-fg-muted">
                {fi.kind === "bands"
                  ? t("fiBands", { lo1: formatHz(fi.bands.lower[0]), lo2: formatHz(fi.bands.lower[1]), hi1: formatHz(fi.bands.upper[0]), hi2: formatHz(fi.bands.upper[1]), volcano: fi.volcano })
                  : fi.kind === "unset"
                    ? t("fiNotSet")
                    : t("fiNoVolcano")}
              </p>
              {spec.data?.status === "too-short" && <p className="text-fg-muted">{t("tooShort")}</p>}
              <div className="flex flex-wrap items-center gap-1.5">
                <Legend
                  items={ampSeries.map((x) => ({ id: x.id, label: x.label, color: x.color, dashed: x.dashed }))}
                  onRemove={(id) => setPins(pins.filter((p) => p.id !== id))}
                  removable={new Set(pins.map((p) => p.id))}
                  unpinLabel={(l) => t("unpin", { label: l })}
                />
                <span className="ms-auto flex gap-1">
                  {pins.length > 0 && (
                    <Button size="xs" variant="ghost" onClick={() => setPins([])}>
                      {t("clearPins")}
                    </Button>
                  )}
                  <Button
                    size="xs"
                    variant="secondary"
                    onClick={addPin}
                    disabled={!s?.signal || pins.length >= MAX_PINS || unitMismatch}
                    disabledReason={unitMismatch ? t("pinUnits", { unit: pinUnit ?? "" }) : pins.length >= MAX_PINS ? t("pinFull", { count: MAX_PINS }) : undefined}
                    title={t("pinHint")}
                  >
                    <Pin aria-hidden className="size-3.5" />
                    {t("pin")}
                  </Button>
                </span>
              </div>
              <div className={wide ? "grid grid-cols-2 gap-3" : "flex flex-col gap-3"}>
                <figure className="m-0 min-w-0">
                  <figcaption className="mb-1 text-xs font-semibold text-fg">{t("amplitude")}</figcaption>
                  <LogPlot
                    label={t("spectrumLabel", { channel: label, peak: s?.peak ? formatHz(s.peak.f) : t("none"), centroid: s?.centroid ? formatHz(s.centroid) : t("none") })}
                    height={plotH}
                    x={x}
                    series={unitMismatch ? ampSeries.filter((a) => a.id === "signal" || a.id === "noise") : ampSeries}
                    bands={fiBands}
                    markers={markers}
                    xLabel={t("frequency")}
                    yLabel={specUnit}
                    format={fmt}
                  />
                </figure>
                <figure className="m-0 min-w-0">
                  <figcaption className="mb-1 text-xs font-semibold text-fg">{t("psd")}</figcaption>
                  <LogPlot
                    label={t("psdLabel", { channel: label })}
                    height={plotH}
                    x={x}
                    series={unitMismatch ? psdSeries.filter((a) => a.id === "signal" || a.id === "noise") : psdSeries}
                    markers={markers}
                    xLabel={t("frequency")}
                    yLabel={t("psdUnit", { unit: specUnit })}
                    format={fmtPsd}
                  />
                </figure>
              </div>
            </div>
          )}
          {tab === "particle" &&
            (!three ? (
              <p className="text-fg-muted">{t("needsThree", { station, found: comps.length })}</p>
            ) : (
              <ParticleView data={particle.data} width={width - 24} station={station} resp={resp} places={places} color={current} />
            ))}
          {tab === "detector" && <StaLtaView client={client} sid={sid} label={label} t0={t0} t1={t1} tuning={detector ?? STALTA_DEFAULTS} fromSettings={!!detector} width={Math.max(200, width - 24)} height={plotH - 40} timeZone={timeZone} />}
          {tab === "stack" && <StackView client={client} channels={channels} picks={picks} fallback={win.signal[0]} t0={t0} t1={t1} band={(detector ?? STALTA_DEFAULTS).band} width={Math.max(200, width - 24)} />}
          {tab === "response" && <ResponseView resp={resp} label={label} pre={output === "counts" ? null : pre} waterLevel={output === "counts" ? null : waterLevel} rate={rate} height={plotH} />}
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value, sub, swatch, inline }: { label: string; value: string; sub?: string; swatch?: string; inline?: boolean }) {
  return (
    <div className={`min-w-0 rounded-md border border-line bg-surface px-2 py-1 ${inline ? "flex items-baseline justify-between gap-2" : ""}`}>
      <dt className="flex items-center gap-1.5 truncate text-xs text-fg-muted">
        {swatch && <span aria-hidden className="inline-block size-2 shrink-0 rounded-full" style={{ background: swatch }} />}
        {label}
      </dt>
      <dd className="m-0 truncate text-base font-semibold tabular-nums text-fg">{value}</dd>
      {sub && <dd className="m-0 truncate text-xs tabular-nums text-fg-muted">{sub}</dd>}
    </div>
  );
}

function Legend({
  items,
  removable,
  onRemove,
  unpinLabel,
}: {
  items: { id: string; label: string; color: string; dashed?: boolean }[];
  removable: Set<string>;
  onRemove: (id: string) => void;
  unpinLabel: (l: string) => string;
}) {
  return (
    <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
      {items.map((i) => (
        <li key={i.id} className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface py-0.5 ps-2 pe-1 text-xs text-fg">
          <svg aria-hidden width="14" height="4">
            <line x1="0" x2="14" y1="2" y2="2" stroke={i.color} strokeWidth={2.5} strokeDasharray={i.dashed ? "4 2" : undefined} />
          </svg>
          <span className={removable.has(i.id) ? "" : "pe-1"}>{i.label}</span>
          {removable.has(i.id) && <IconButton label={unpinLabel(i.label)} icon={X} size="xs" onClick={() => onRemove(i.id)} />}
        </li>
      ))}
    </ul>
  );
}

function ResponseNote({ kind, resp, label, pending }: { kind: ReturnType<typeof responseKind> | null; resp: ChannelResponse | null; label: string; pending: boolean }) {
  const t = useT(workbenchMessages);
  if (pending || kind === null) return <p className="text-xs text-fg-muted">{t("respLoading")}</p>;
  const sens = (v: number) => scientific(v);
  if (kind === "full" && resp?.response) {
    const r = resp.response;
    return (
      <p className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
        <Badge tone="ok">{t("respFullTitle")}</Badge>
        <span className="tabular-nums">{t("respFull", { stages: r.stages.length, sensitivity: sens(r.sensitivity), unit: siUnit(r.input_units), freq: formatHz(r.frequency) })}</span>
      </p>
    );
  }
  if (kind === "sensitivity") {
    const sv = resp?.sensitivity ?? (resp?.response ? { value: resp.response.sensitivity, input_units: resp.response.input_units } : { value: 0, input_units: "" });
    return (
      <div role="status" className="rounded-md border border-warn/30 bg-warn-soft px-2 py-1 text-xs text-warn">
        <strong className="font-semibold">{t("respSensitivityTitle")}.</strong> {t("respSensitivity", { sensitivity: sens(sv.value), unit: siUnit(sv.input_units) })}
      </div>
    );
  }
  return (
    <div role="alert" className="rounded-md border border-bad/30 bg-bad-soft px-2 py-1 text-xs text-bad">
      <strong className="font-semibold">{t("respNoneTitle")}.</strong> {t("respNone", { channel: label })}
    </div>
  );
}

function CorrectionForm({
  pre,
  custom,
  nyquist,
  onPre,
  waterLevel,
  onWaterLevel,
}: {
  pre: PreFilter;
  custom: boolean;
  nyquist: number;
  onPre: (p: PreFilter | null) => void;
  waterLevel: number;
  onWaterLevel: (v: number) => void;
}) {
  const t = useT(workbenchMessages);
  const [draft, setDraft] = useState(pre.map(String));
  useEffect(() => setDraft(pre.map(String)), [pre.join()]); // eslint-disable-line react-hooks/exhaustive-deps
  const nums = draft.map(Number);
  const valid = nums.every((v) => v > 0) && nums[0]! < nums[1]! && nums[1]! < nums[2]! && nums[2]! < nums[3]! && nums[3]! <= nyquist;
  const hintId = useId();
  return (
    <div className="flex flex-col gap-1.5 pt-1.5">
      <fieldset className="m-0 border-0 p-0">
        <legend className="mb-1 text-xs font-medium text-fg-muted">{t("preFilter")}</legend>
        <div className="flex flex-wrap items-center gap-1.5">
          {draft.map((v, i) => (
            <input
              key={i}
              aria-label={t("corner", { n: i + 1 })}
              aria-describedby={hintId}
              aria-invalid={!valid || undefined}
              inputMode="decimal"
              value={v}
              onChange={(e) => {
                const next = [...draft];
                next[i] = e.target.value;
                setDraft(next);
                const n = next.map(Number);
                if (n.every((x) => x > 0) && n[0]! < n[1]! && n[1]! < n[2]! && n[2]! < n[3]! && n[3]! <= nyquist) onPre(n as PreFilter);
              }}
              className={`${fieldClassXs} w-16`}
            />
          ))}
          <Button size="xs" variant="ghost" disabled={!custom} onClick={() => onPre(null)}>
            {t("auto")}
          </Button>
        </div>
        <p id={hintId} className={valid ? "mt-1 text-xs text-fg-muted" : "mt-1 text-xs text-bad"}>
          {valid ? t("preFilterHint") : t("preFilterInvalid", { nyquist: formatHz(nyquist) })}
        </p>
      </fieldset>
      <label className="flex flex-col gap-1 text-xs font-medium text-fg-muted">
        <span>
          {t("waterLevel")}: <span className="tabular-nums text-fg">{waterLevel}</span>
        </span>
        <input type="range" min={0} max={120} step={5} value={waterLevel} onChange={(e) => onWaterLevel(Number(e.target.value))} className="w-full accent-[var(--c-accent)]" />
        <span className="font-normal">{t("waterLevelHint")}</span>
      </label>
    </div>
  );
}

function ParticleView({
  data,
  width,
  station,
  resp,
  places,
  color,
}: {
  data: import("../engine/workbench").WorkbenchParticle | null;
  width: number;
  station: string;
  resp: ChannelResponse | null;
  places: Place[];
  color: string;
}) {
  const t = useT(workbenchMessages);
  const p = data?.status === "ok" ? data : null;
  const pol = p?.polarization ?? null;
  const side = width >= 640;
  const hodoW = side ? width * 0.66 : width;
  const size = Math.max(90, Math.floor((hodoW - 16) / 3));
  const mapSize = side ? Math.min(340, Math.floor(width - hodoW - 12)) : Math.min(200, Math.floor(width * 0.5));
  const deg = (v: number) => t("degrees", { value: formatNumber(v, { maximumFractionDigits: 0 }) });
  if (data?.status === "orientation") return <p className="text-bad">{t("orientationBad")}</p>;
  if (data?.status === "no-data") return <p className="text-fg-muted">{t("noData", { channel: station })}</p>;
  const hodograms = <Hodograms z={p?.z ?? new Float32Array(0)} n={p?.n ?? new Float32Array(0)} e={p?.e ?? new Float32Array(0)} pol={pol} size={size} color={color} label={(a, b) => t("hodogramLabel", { a, b })} />;
  const stats = (
    <dl className={`grid min-w-0 flex-1 content-start gap-2 ${side ? "grid-cols-4" : "grid-cols-1"}`}>
      <Stat inline={!side} label={t("rectilinearity")} value={pol ? formatNumber(pol.rectilinearity, { maximumFractionDigits: 2 }) : t("none")} />
      <Stat inline={!side} label={t("planarity")} value={pol ? formatNumber(pol.planarity, { maximumFractionDigits: 2 }) : t("none")} />
      <Stat inline={!side} label={t("backAzimuth")} value={pol ? deg(pol.backAzimuth) : t("none")} swatch="var(--c-accent)" />
      <Stat inline={!side} label={t("incidence")} value={pol ? deg(pol.incidence) : t("none")} />
    </dl>
  );
  const note = (
    <p className="text-xs text-fg-muted">
      {t("pWave")}
      {p?.assumedOrientation && ` ${t("orientationAssumed")}`}
    </p>
  );
  const map = resp && (
    <div className="shrink-0">
      <BazMap
        station={station}
        latitude={resp.latitude}
        longitude={resp.longitude}
        baz={pol ? pol.backAzimuth : null}
        places={places}
        size={mapSize}
        north={t("north")}
        summitLabel={t("summit")}
        label={t("mapLabel", { station, baz: pol ? formatNumber(pol.backAzimuth, { maximumFractionDigits: 0 }) : t("none") })}
      />
    </div>
  );
  if (!side)
    return (
      <div className="flex flex-col gap-2">
        {hodograms}
        <div className="flex gap-2">
          {stats}
          {map}
        </div>
        {note}
      </div>
    );
  return (
    <div className="flex gap-3">
      <div className="flex min-w-0 flex-col gap-2">
        {hodograms}
        {stats}
        {note}
      </div>
      {map}
    </div>
  );
}

function ResponseView({ resp, label, pre, waterLevel, rate, height }: { resp: ChannelResponse | null; label: string; pre: PreFilter | null; waterLevel: number | null; rate: number; height: number }) {
  const t = useT(workbenchMessages);
  const kind = responseKind(resp);
  if (!resp || kind === "none") return <p className="text-fg-muted">{t("noResponseCurve")}</p>;
  const nyq = rate / 2;
  const curve = responseCurve(resp, 0.001, nyq);
  const unit = siUnit(resp.response?.input_units ?? resp.sensitivity?.input_units ?? "");
  let peak = 0;
  for (let i = 0; i < curve.amp.length; i++) peak = Math.max(peak, curve.amp[i]!);
  return (
    <div className="flex flex-col gap-3">
      <LogPlot
        label={t("responseLabel", { channel: label, unit })}
        height={height}
        x={[0.001, nyq]}
        series={[{ id: "resp", label: t("tabResponse"), color: "var(--c-accent)", f: curve.f, v: curve.amp }]}
        bands={pre ? [{ lo: pre[1], hi: pre[2], label: t("passBand"), fill: "color-mix(in srgb, var(--c-accent) 10%, transparent)" }] : []}
        hline={waterLevel !== null ? { v: peak * 10 ** (-waterLevel / 20), label: t("waterLine") } : undefined}
        xLabel={t("frequency")}
        yLabel={t("responseUnit", { unit })}
        format={(v) => formatNumber(v, { maximumSignificantDigits: 3, notation: "scientific" })}
      />
      {resp.response && (
        <ol className="m-0 flex list-none flex-col gap-1 p-0 text-xs">
          {resp.response.stages.map((st, i) => (
            <li key={i} className="flex flex-wrap items-baseline justify-between gap-x-3 rounded-md border border-line px-2.5 py-1.5">
              <span className="font-medium text-fg">{t("stage", { n: i + 1, name: st.name || st.kind.toUpperCase() })}</span>
              <span className="tabular-nums text-fg-muted">{`${siUnit(st.input_units)} → ${siUnit(st.output_units)} · ×${scientific(st.gain)}${st.kind === "paz" ? ` · ${st.poles?.length ?? 0}p ${st.zeros?.length ?? 0}z` : ""}`}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

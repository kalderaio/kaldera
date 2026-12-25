/**
 * Amplitude and magnitude tools: per station, the Wood-Anderson trace of the event with its peak and the coda end
 * (measured, or set by the analyst on the trace), the station ML and Md with their residuals against the event's,
 * stations kept or left out, and saving the analyst's magnitude to the catalogue.
 */
import { useEffect, useMemo, useState, type KeyboardEvent, type MouseEvent } from "react";
import clsx from "clsx";
import { RotateCcw, Save, Trash2 } from "lucide-react";
import { formatNumber, useT } from "@openkaldera/app-sdk";
import { Button, IconButton, PanelSection } from "@openkaldera/ui";
import { dataKey, defaultPreFilter, type Correction, type PreFilter, type WorkbenchTrace } from "@openkaldera/wavecharts";
import { reviewMagnitude, useStationPositions, type Volcano } from "../../../api";
import { pickerMessages } from "../../../messages";
import { magnitudeBasis, originHistory, originNames, preferredOriginId } from "../../../events/eventModel";
import { geometry, positionOf, sourceOf } from "../../tools/geometry";
import { automaticMagnitude, mdSettings, reviewBody, savedReview, summarise, waSettings, type Peak, type StationRow } from "../../tools/magnitude";
import type { DockContext } from "../context";
import { columnsPath, Figure, PANEL_TOP, PanelNote, ROW, SEGMENT, segmentItem, signed, useLoaded } from "./toolkit";

type Measured = { trace: WorkbenchTrace | null; t0: number; t1: number; peak: Peak | null; coda: number | null; status: "ok" | "no-data" | "no-response" };
type Mark = "peak" | "coda";

const PIN_MS = 750;

/** The volcano's response removal settings for magnitudes. */
function correction(v: Volcano | null, seconds: number): Correction {
  const m = (v?.magnitude ?? {}) as { pre_filter?: unknown; water_level?: unknown };
  const pf = Array.isArray(m.pre_filter) && m.pre_filter.length === 4 && m.pre_filter.every((x) => typeof x === "number" && x > 0) ? (m.pre_filter as PreFilter) : defaultPreFilter(100, seconds);
  return { output: "wood-anderson", preFilter: pf, waterLevel: typeof m.water_level === "number" ? m.water_level : 60 };
}

/** The stream's P pick, else the event's first P, else its start (as the magnitude application times the coda). */
function onsetOf(sid: string, ctx: DockContext, start: number): number {
  const ps = ctx.picks.filter((p) => p.phase === "P");
  return ps.find((p) => p.sid === sid)?.time ?? (ps.length ? Math.min(...ps.map((p) => p.time)) : start);
}

export function MagnitudePanel({ ctx }: { ctx: DockContext }) {
  const t = useT(pickerMessages);
  const positions = useStationPositions().data ?? [];
  const wa = waSettings(ctx.volcano);
  const md = mdSettings(ctx.volcano);
  const w = ctx.window;
  const sids = useMemo(() => {
    const set = (ctx.volcano?.magnitude?.streams ?? []).filter((s) => ctx.available.includes(s));
    return set.length ? set : ctx.tracks.map((tr) => tr.sid);
  }, [ctx.volcano, ctx.available, ctx.tracks]);
  const labelOf = (sid: string) => ctx.tracks.find((x) => x.sid === sid)?.label ?? sid.replace(/^FDSN:/, "").replace(/_+/g, " ");

  const loadWindows = useMemo(
    () => (w ? sids.map((sid) => ({ sid, t0: Math.min(w.start, onsetOf(sid, ctx, w.start)) - (md.noise_s + 10) * 1000, t1: Math.max(w.end, onsetOf(sid, ctx, w.start) + Math.min(md.max_s, 180) * 1000) + 10_000 })) : []),
    [w?.start, w?.end, sids, ctx.picks, md.noise_s, md.max_s], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const failed = useLoaded(ctx.client, loadWindows);

  const [measured, setMeasured] = useState<Map<string, Measured>>(new Map());
  const [pins, setPins] = useState<Map<string, [number, number]>>(new Map());
  const [pinned, setPinned] = useState<Map<string, Peak>>(new Map());
  const [codaSet, setCodaSet] = useState<Map<string, number>>(new Map());
  const [offMl, setOffMl] = useState<Set<string>>(new Set());
  const [offMd, setOffMd] = useState<Set<string>>(new Set());
  const [mark, setMark] = useState<Mark>("peak");
  const [preferred, setPreferred] = useState<"ML" | "Md">("ML");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  // The analyst's saved values are where an event starts.
  const eventId = ctx.event?.id ?? null;
  useEffect(() => {
    const s = savedReview(ctx.event);
    setPinned(s.peak);
    setCodaSet(s.coda);
    setOffMl(s.excludedMl);
    setOffMd(s.excludedMd);
    setPins(new Map());
    setPreferred(ctx.event?.magnitude_type === "Md" ? "Md" : "ML");
    setSaved(false);
  }, [eventId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!w || failed === null) return;
    let live = true;
    const corr = correction(ctx.volcano, (w.end - w.start) / 1000 + 20);
    void Promise.all(
      sids.map(async (sid): Promise<[string, Measured]> => {
        const onset = onsetOf(sid, ctx, w.start);
        await ctx.client.response(sid, w.start).catch(() => null);
        const [coda] = await ctx.client.coda([{ key: dataKey(sid), onset, eventStart: w.start, eventEnd: w.end, settings: md }]).catch(() => [null]);
        const t0 = w.start - 5000;
        const t1 = Math.max(w.end, codaSet.get(sid) ?? coda?.end ?? w.end) + 8000;
        const range = { key: dataKey(sid), sid, t0, t1, correction: corr };
        const trace = await ctx.client.workbenchTrace(range, 320).catch(() => null);
        const amp = await ctx.client.amplitude(range, [w.start, w.end], wa.amplitude).catch(() => null);
        const status = trace?.status ?? "no-data";
        return [sid, { trace, t0, t1, coda: coda?.end ?? null, status, peak: amp && amp.status === "ok" ? { value: amp.value, at: amp.at, at2: amp.at2, periodS: amp.periodS } : null }];
      }),
    ).then((rows) => live && setMeasured(new Map(rows)));
    return () => {
      live = false;
    };
  }, [failed, w?.start, w?.end, sids, wa.amplitude]); // eslint-disable-line react-hooks/exhaustive-deps

  // A pinned window measures again around the analyst's click.
  useEffect(() => {
    if (!w || pins.size === 0) return;
    let live = true;
    const corr = correction(ctx.volcano, (w.end - w.start) / 1000 + 20);
    void Promise.all(
      [...pins].map(async ([sid, win]): Promise<[string, Peak | null]> => {
        const m = measured.get(sid);
        if (!m) return [sid, null];
        const a = await ctx.client.amplitude({ key: dataKey(sid), sid, t0: m.t0, t1: m.t1, correction: corr }, win, wa.amplitude).catch(() => null);
        return [sid, a && a.status === "ok" ? { value: a.value, at: a.at, at2: a.at2, periodS: a.periodS } : null];
      }),
    ).then((rs) => {
      if (!live) return;
      setPinned((old) => {
        const next = new Map(old);
        for (const [sid, p] of rs) if (p) next.set(sid, p);
        return next;
      });
    });
    return () => {
      live = false;
    };
  }, [pins, measured]); // eslint-disable-line react-hooks/exhaustive-deps

  const source = sourceOf(ctx.event, ctx.volcano, positions);
  const rows: StationRow[] = sids.map((sid) => {
    const st = positionOf(sid, positions);
    const g = source && st ? geometry(source, st) : null;
    const m = measured.get(sid);
    return {
      sid,
      label: labelOf(sid),
      hypocentralKm: g?.hypocentralKm ?? null,
      epicentralKm: source?.fromOrigin ? (g?.epicentralKm ?? null) : 0,
      peak: pinned.get(sid) ?? m?.peak ?? null,
      onset: onsetOf(sid, ctx, w?.start ?? 0),
      codaEnd: codaSet.get(sid) ?? m?.coda ?? null,
      useMl: !offMl.has(sid),
      useMd: !offMd.has(sid),
    };
  });
  const sum = summarise(rows, wa, md);

  if (!w) return <PanelNote title={t("mgNoEvent")} body={t("mgNoEventBody")} />;
  if (sids.length === 0) return <PanelNote title={t("mgNoStations")} body={t("mgNoStationsBody")} />;

  const fmt = (v: number | null | undefined, d = 1) => (v == null ? "–" : formatNumber(v, { minimumFractionDigits: d, maximumFractionDigits: d }));
  const ev = ctx.event;
  const stale = !!ev && (Math.abs(Date.parse(ev.time) - w.start) > 5 || Math.abs(ev.duration_s * 1000 - (w.end - w.start)) > 15);
  const hasSaved = !!ev?.amplitudes.some((a) => a.evaluation_mode === "manual");
  const basis = ev ? magnitudeBasis(ev) : null;
  const names = ev ? originNames(originHistory(ev)) : new Map<string, string>();
  const canSave = !!ev && !ctx.readOnly && !stale && !busy && (!!sum.ml || !!sum.md);

  const save = async (clear: boolean) => {
    if (!ev) return;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const originId = ev.origin?.id ?? "";
      const body = clear ? { based_on_version: ev.version, origin_id: originId, amplitudes: [], magnitudes: [], preferred: "" } : reviewBody(ev.version, sum, wa, preferred, originId);
      ctx.onEventChanged(await reviewMagnitude(ev.id, body));
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const toggle = (set: Set<string>, sid: string) => {
    const next = new Set(set);
    if (next.has(sid)) next.delete(sid);
    else next.add(sid);
    return next;
  };

  const ampText = (r: (typeof sum.rows)[number]) => (r.peak ? t("mgAmp", { mm: formatNumber(r.peak.value, { maximumSignificantDigits: 3 }) }) : "–");
  const tauText = (r: (typeof sum.rows)[number]) => (r.codaEnd !== null ? t("mgTau", { s: fmt((r.codaEnd - r.onset) / 1000, 1) }) : "–");
  const key = (part: string) => `picker.dock.magnitude.${part}`;

  return (
    <div className="flex flex-col text-sm">
      <div className={PANEL_TOP}>
        {ev && basis?.analystStale && (
          <p role="status" className="rounded-md bg-warn-soft px-2 py-1 text-xs text-warn">
            <strong className="font-semibold">{t("mbOlderOrigin")}</strong> {t("mbPanelBody", { on: names.get(basis.analystOrigin) ?? "–", preferred: names.get(preferredOriginId(ev)) ?? "–" })}
          </p>
        )}
        <div className="grid grid-cols-2 gap-[var(--d-gap-s)]">
          <Figure label={t("mgMl")} value={fmt(sum.ml?.value, 2)} sub={sum.ml ? t("mgSpread", { unc: fmt(sum.ml.uncertainty, 2), count: sum.ml.count }) : t("mgNoValue")} tone={preferred === "ML" ? "accent" : undefined} />
          <Figure label={t("mgMd")} value={fmt(sum.md?.value, 2)} sub={sum.md ? t("mgSpread", { unc: fmt(sum.md.uncertainty, 2), count: sum.md.count }) : t("mgNoValue")} tone={preferred === "Md" ? "accent" : undefined} />
        </div>
        {source && !source.fromOrigin && <p className="text-xs text-warn">{t("mgFromSummit")}</p>}
        {!ev && <p className="text-xs text-warn">{t("mgSaveEventFirst")}</p>}
        {stale && <p className="text-xs text-warn">{t("mgStale")}</p>}
        {error && <p role="alert" className="text-xs text-bad">{error}</p>}
        {saved && !busy && <p role="status" className="text-xs text-ok">{t("mgSaved")}</p>}
        <div className="flex flex-wrap items-center gap-[var(--d-gap-s)]">
          <Button size="xs" variant="primary" loading={busy} disabled={!canSave} onClick={() => void save(false)}>
            <Save aria-hidden className="size-3.5" />
            {t("mgSave")}
          </Button>
          <IconButton
            size="xs"
            label={t("mgRemeasure")}
            icon={RotateCcw}
            onClick={() => {
              setPins(new Map());
              setPinned(new Map());
              setCodaSet(new Map());
            }}
          />
          {hasSaved && <IconButton size="xs" label={t("mgClear")} icon={Trash2} disabled={ctx.readOnly || busy} onClick={() => void save(true)} />}
          <div role="radiogroup" aria-label={t("mgPreferred")} className={clsx(SEGMENT, "ms-auto")}>
            {(["ML", "Md"] as const).map((m) => (
              <button key={m} type="button" role="radio" aria-checked={preferred === m} onClick={() => setPreferred(m)} className={segmentItem(preferred === m)}>
                {m}
              </button>
            ))}
          </div>
        </div>
      </div>

      <PanelSection title={t("secStations")} summary={t("secCount", { count: sum.rows.length })} storageKey={key("stations")}>
        {failed === null && <p role="status" className="text-xs text-fg-muted">{t("mgLoading")}</p>}
        <div aria-hidden className={clsx(ROW, "font-semibold text-fg-muted")}>
          <span className="min-w-0 flex-1" />
          <span className="w-14" />
          <span className="w-[5.5rem] ps-5">{t("mgMl")}</span>
          <span className="w-[5.5rem] ps-5">{t("mgMd")}</span>
        </div>
        <ul className="flex flex-col">
          {sum.rows.map((r) => (
            <li key={r.sid} className={ROW}>
              <span className="min-w-0 flex-1 truncate font-semibold text-fg" title={r.sid}>{r.label}</span>
              <span className="w-14 text-end text-fg-muted" title={r.hypocentralKm === null ? t("mgNoPosition") : undefined}>{r.hypocentralKm === null ? "–" : t("mgKm", { km: fmt(r.hypocentralKm, 1) })}</span>
              <label className={clsx("flex w-[5.5rem] items-center gap-1", !r.useMl && "opacity-60")} title={ampText(r)}>
                <input type="checkbox" className="size-3.5 accent-accent" checked={r.useMl} disabled={r.ml === null} onChange={() => setOffMl((s) => toggle(s, r.sid))} aria-label={t("mgUseMl", { station: r.label })} />
                <span className="font-semibold text-fg">{fmt(r.ml, 2)}</span>
                {r.mlResidual !== null && <span className={residualTone(r.mlResidual)}>{signed(r.mlResidual, 2)}</span>}
              </label>
              <label className={clsx("flex w-[5.5rem] items-center gap-1", !r.useMd && "opacity-60")} title={tauText(r)}>
                <input type="checkbox" className="size-3.5 accent-accent" checked={r.useMd} disabled={r.md === null} onChange={() => setOffMd((s) => toggle(s, r.sid))} aria-label={t("mgUseMd", { station: r.label })} />
                <span className="font-semibold text-fg">{fmt(r.md, 2)}</span>
                {r.mdResidual !== null && <span className={residualTone(r.mdResidual)}>{signed(r.mdResidual, 2)}</span>}
              </label>
            </li>
          ))}
        </ul>
      </PanelSection>

      <PanelSection
        title={t("secTraces")}
        storageKey={key("traces")}
        actions={
          <div role="radiogroup" aria-label={t("mgMark")} className={SEGMENT}>
            {(["peak", "coda"] as const).map((m) => (
              <button key={m} type="button" role="radio" aria-checked={mark === m} onClick={() => setMark(m)} className={segmentItem(mark === m)}>
                {m === "peak" ? t("mgMarkPeak") : t("mgMarkCoda")}
              </button>
            ))}
          </div>
        }
      >
        <p className="mb-1 text-xs text-fg-muted">{mark === "peak" ? t("mgMarkPeakHint") : t("mgMarkCodaHint")}</p>
        <ul className="flex flex-col gap-1">
          {sum.rows.map((r) => {
            const m = measured.get(r.sid);
            const value = mark === "peak" ? ampText(r) : tauText(r);
            return (
              <li key={r.sid} className="relative">
                <span aria-hidden className="pointer-events-none absolute start-1 top-0.5 z-10 rounded bg-surface/80 px-1 text-xs tabular-nums text-fg">
                  <span className="font-semibold">{r.label}</span> {value}
                </span>
                {m && m.status !== "ok" ? (
                  <p className="flex h-10 items-end rounded bg-surface-2 px-1 pb-0.5 text-xs text-warn">{m.status === "no-response" ? t("mgNoResponse") : t("mgNoData")}</p>
                ) : (
                  <WaStrip
                    m={m ?? null}
                    row={r}
                    window={w}
                    mark={mark}
                    label={t("mgStrip", { station: r.label })}
                    valueText={value}
                    onPin={(at) => setPins((p) => new Map(p).set(r.sid, [at - PIN_MS, at + PIN_MS]))}
                    onCoda={(at) => setCodaSet((c) => new Map(c).set(r.sid, Math.max(r.onset + 1000, at)))}
                  />
                )}
              </li>
            );
          })}
        </ul>
      </PanelSection>

      <PanelSection title={t("secResiduals")} storageKey={key("residuals")} defaultOpen={false}>
        <Residuals rows={sum.rows} label={t("mgResiduals")} mlLabel={t("mgMl")} mdLabel={t("mgMd")} />
      </PanelSection>

      <PanelSection title={t("secMethod")} storageKey={key("method")} defaultOpen={false}>
        <p className="text-xs text-fg-muted">{t("mgAutomatic", { ml: fmt(automaticMagnitude(ev, "ML"), 2), md: fmt(automaticMagnitude(ev, "Md"), 2) })}</p>
        <p className="mt-1 text-xs text-fg-muted">
          {t("mgFormulaMl", { a: wa.a, b: wa.b, c: wa.c, kind: wa.amplitude === "peak-to-peak" ? t("mgPeakToPeak") : t("mgZeroToPeak") })}{" "}
          {t("mgFormulaMd", { a: md.a, b: md.b, c: md.c })} {wa.calibrated && md.calibrated ? "" : t("mgUncalibrated")}
        </p>
      </PanelSection>
    </div>
  );
}

const residualTone = (r: number) => (Math.abs(r) > 0.5 ? "text-bad" : Math.abs(r) > 0.25 ? "text-warn" : "text-fg-muted");

/** Station residuals on one axis, ML above and Md below: outliers stand out before reading any number. */
function Residuals({ rows, label, mlLabel, mdLabel }: { rows: { label: string; mlResidual: number | null; mdResidual: number | null; useMl: boolean; useMd: boolean }[]; label: string; mlLabel: string; mdLabel: string }) {
  const W = 300;
  const H = 46;
  const L = 28;
  const lim = Math.max(1, ...rows.flatMap((r) => [Math.abs(r.mlResidual ?? 0), Math.abs(r.mdResidual ?? 0)]));
  const x = (v: number) => L + ((v + lim) / (2 * lim)) * (W - L - 6);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-[46px] w-full" role="img" aria-label={label}>
      <line x1={x(0)} x2={x(0)} y1={2} y2={H - 12} stroke="var(--c-fg-subtle)" />
      {[-lim, lim].map((v) => (
        <text key={v} x={x(v)} y={H - 1} fontSize={12} textAnchor={v < 0 ? "start" : "end"} fill="var(--c-fg-muted)">{v > 0 ? `+${v.toFixed(1)}` : v.toFixed(1)}</text>
      ))}
      {[["ML", 10, mlLabel], ["Md", 26, mdLabel]].map(([k, y, name]) => (
        <g key={k as string}>
          <text x={0} y={(y as number) + 4} fontSize={12} fill="var(--c-fg-muted)">{name}</text>
          {rows.map((r, i) => {
            const v = k === "ML" ? r.mlResidual : r.mdResidual;
            const on = k === "ML" ? r.useMl : r.useMd;
            return v === null ? null : (
              <circle key={i} cx={x(v)} cy={y as number} r={4} fill={on ? "var(--c-accent)" : "var(--c-surface)"} stroke="var(--c-accent)" strokeWidth={1.5} fillOpacity={on ? 0.8 : 1}>
                <title>{`${r.label} ${v > 0 ? "+" : ""}${v.toFixed(2)}`}</title>
              </circle>
            );
          })}
        </g>
      ))}
    </svg>
  );
}

/** The station's Wood-Anderson trace: the event window, the peak and the coda end; click or arrow keys move the mark. */
function WaStrip({ m, row, window: w, mark, label, valueText, onPin, onCoda }: { m: Measured | null; row: StationRow; window: { start: number; end: number }; mark: Mark; label: string; valueText: string; onPin: (at: number) => void; onCoda: (at: number) => void }) {
  const W = 320;
  const H = 40;
  if (!m?.trace || m.trace.status !== "ok") return <div aria-hidden className="h-10 animate-pulse rounded bg-surface-2 motion-reduce:animate-none" />;
  const span = m.t1 - m.t0;
  const x = (tm: number) => ((tm - m.t0) / span) * W;
  const at = (e: MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return m.t0 + ((e.clientX - r.left) / r.width) * span;
  };
  const peakAt = row.peak ? (row.peak.at2 !== null ? (row.peak.at + row.peak.at2) / 2 : row.peak.at) : (w.start + w.end) / 2;
  const key = (e: KeyboardEvent<SVGSVGElement>) => {
    const dir = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!dir) return;
    e.preventDefault();
    if (mark === "peak") onPin(peakAt + dir * (e.shiftKey ? 1000 : 250));
    else onCoda((row.codaEnd ?? w.end) + dir * (e.shiftKey ? 5000 : 500));
  };
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      className="block h-10 w-full cursor-crosshair rounded bg-surface-2 outline-none focus-visible:ring-2 focus-visible:ring-accent"
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={Math.round(span / 1000)}
      aria-valuenow={Math.round(((mark === "peak" ? peakAt : (row.codaEnd ?? w.end)) - m.t0) / 1000)}
      aria-valuetext={valueText}
      onClick={(e) => (mark === "peak" ? onPin(at(e)) : onCoda(at(e)))}
      onKeyDown={key}
    >
      <rect x={x(w.start)} y={0} width={Math.max(1, x(w.end) - x(w.start))} height={H} fill="var(--c-accent)" fillOpacity={0.08} />
      <line x1={x(row.onset)} x2={x(row.onset)} y1={0} y2={H} stroke="var(--c-accent)" strokeDasharray="3 2" />
      <path d={columnsPath(m.trace.min, m.trace.max, m.trace.peak, W, H)} stroke="var(--c-fg-muted)" strokeWidth={1} fill="none" vectorEffect="non-scaling-stroke" />
      {row.peak && [row.peak.at, row.peak.at2].filter((v): v is number => v !== null).map((tm) => <circle key={tm} cx={x(tm)} cy={H / 2} r={3.5} fill="var(--c-bad)" />)}
      {row.codaEnd !== null && <line x1={x(row.codaEnd)} x2={x(row.codaEnd)} y1={0} y2={H} stroke="var(--c-teal)" strokeWidth={2} vectorEffect="non-scaling-stroke" />}
    </svg>
  );
}

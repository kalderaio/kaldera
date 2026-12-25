/**
 * Interactive location of the open event: each P and S pick on or off and weighted, the model and a free or fixed
 * depth; a trial from the locator (nothing stored) compared with the current and the automatic solutions, and saved
 * as the analyst's origin.
 */
import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import clsx from "clsx";
import { formatDateTime, formatNumber, useT } from "@openkaldera/app-sdk";
import { ApiError, resourceName, usePermissions } from "@openkaldera/sdk";
import { Button, fieldClassXs, PanelSection, SegmentedControl, shortcutTip } from "@openkaldera/ui";
import { locateEvent, locationModels, preferenceOf, saveAnalystOrigin, useStationPositions, type LocateResult, type Origin } from "../../../api";
import { pickerMessages } from "../../../messages";
import { geometry, positionOf } from "../../tools/geometry";
import { automaticOrigin, layersOf, picksDirty, residualsOf, stepWeight, takeoffTo, trialRequest, trialRows, WEIGHTS } from "../../tools/locate";
import type { DockContext } from "../context";
import { LocateCompare, SOLUTION_COLOR, type Solution } from "./LocateCompare";
import { OriginHistory } from "../../../events/OriginHistory";
import { PANEL_TOP, PanelNote, signed } from "./toolkit";

type Shown = { id: Solution["id"]; label: string; o: Origin | LocateResult["origin"] };

export function LocatePanel({ ctx }: { ctx: DockContext }) {
  const t = useT(pickerMessages);
  const positions = useStationPositions().data ?? [];
  const event = ctx.event;
  const current = event?.origin ?? null;
  const auto = useMemo(() => automaticOrigin(event, preferenceOf(ctx.volcano)), [event, ctx.volcano]);
  const models = useMemo(() => locationModels(ctx.volcano), [ctx.volcano]);
  const rows = useMemo(() => trialRows(ctx.picks, event), [ctx.picks, event]);

  const saved = current?.evaluation_mode === "manual" ? current.options : null;
  const [weights, setWeights] = useState<Record<string, number>>(() => Object.fromEntries((saved?.weights ?? []).map((w) => [`${w.sid}|${w.phase}`, w.weight])));
  const [model, setModel] = useState<string>(() => (saved?.model && models.some((m) => m.name === saved.model) ? saved.model : (models[0]?.name ?? "")));
  const [fixed, setFixed] = useState(saved?.depth_km !== null && saved?.depth_km !== undefined);
  const [depth, setDepth] = useState(() => String(saved?.depth_km ?? current?.depth_km ?? 0));
  const [result, setResult] = useState<LocateResult | null>(null);
  const [busy, setBusy] = useState<"locate" | "save" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState(0);
  const depthRef = useRef<HTMLInputElement>(null);
  const perms = usePermissions(event ? event.name || resourceName("event", event.catalogue || "main", event.id) : undefined, ["events.events.review"]);

  if (!event) return <PanelNote title={t("lcNoEvent")} body={t("lcNoEventBody")} />;
  if (rows.length === 0) return <PanelNote title={t("lcNoPicks")} body={t("lcNoPicksBody")} />;

  const depthKm = fixed ? Number(depth) : null;
  const depthBad = fixed && !Number.isFinite(depthKm);
  const used = rows.filter((r) => (weights[r.key] ?? 1) > 0).length;
  const dirty = picksDirty(ctx.picks, event);
  const stale = !!result && result.based_on_version !== event.version;
  const saveBlock = ctx.readOnly ? t("lcSaveReadOnly") : dirty ? t("lcSaveDirty") : stale ? t("lcSaveStale") : !result ? t("lcSaveNone") : null;

  const fail = (e: unknown) => setError(e instanceof ApiError && e.status === 403 ? t("lcDenied") : e instanceof ApiError && e.status === 503 ? t("lcBusy") : e instanceof Error ? e.message : String(e));

  const locate = () => {
    if (busy || depthBad || used < 3) return;
    setBusy("locate");
    setError(null);
    locateEvent(event.id, trialRequest(rows, weights, model || null, depthKm))
      .then(setResult)
      .catch(fail)
      .finally(() => setBusy(null));
  };
  const save = () => {
    if (busy || saveBlock || !result) return;
    setBusy("save");
    setError(null);
    saveAnalystOrigin(result)
      .then((ev) => {
        ctx.onEventChanged(ev);
        setResult(null);
      })
      .catch(fail)
      .finally(() => setBusy(null));
  };
  const setWeight = (key: string, w: number) => setWeights((m) => ({ ...m, [key]: w }));

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("input, select, button")) return;
    const row = rows[Math.min(sel, rows.length - 1)];
    const w = row ? (weights[row.key] ?? 1) : 1;
    const act: Record<string, () => void> = {
      ArrowDown: () => setSel((i) => Math.min(rows.length - 1, i + 1)),
      ArrowUp: () => setSel((i) => Math.max(0, i - 1)),
      " ": () => row && setWeight(row.key, w > 0 ? 0 : 1),
      "+": () => row && setWeight(row.key, stepWeight(w, 1)),
      "=": () => row && setWeight(row.key, stepWeight(w, 1)),
      "-": () => row && setWeight(row.key, stepWeight(w, -1)),
      "0": () => row && setWeight(row.key, 0),
      "1": () => row && setWeight(row.key, 1),
      Enter: locate,
      s: save,
      d: () => {
        setFixed(true);
        requestAnimationFrame(() => depthRef.current?.select());
      },
      f: () => setFixed(false),
    };
    const f = act[e.key];
    if (!f || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    f();
  };

  const shown: Shown[] = [
    ...(current ? [{ id: "current" as const, label: t("lcCurrent"), o: current }] : []),
    ...(auto && auto.id !== current?.id ? [{ id: "automatic" as const, label: t("lcAutomatic"), o: auto }] : []),
    ...(result ? [{ id: "trial" as const, label: t("lcTrial"), o: result.origin }] : []),
  ];
  const solutions: Solution[] = shown.map(({ id, label, o }) => ({
    id,
    label,
    latitude: o.latitude,
    longitude: o.longitude,
    depthKm: o.depth_km,
    major: o.semi_major_km,
    minor: o.semi_minor_km,
    azimuth: o.azimuth_deg,
    depthUnc: o.depth_uncertainty_km,
  }));
  const res = {
    current: residualsOf(current),
    automatic: auto && auto.id !== current?.id ? residualsOf(auto) : new Map(),
    trial: residualsOf(result ? { arrivals: result.arrivals } : null),
  };
  const peak = Math.max(0.2, ...[...res.current.values(), ...res.automatic.values(), ...res.trial.values()].map((r) => Math.abs(r.residual)));
  const geoFrom = result?.origin ?? current;
  const arrivalsFrom = new Map((result?.arrivals ?? current?.arrivals ?? []).map((a) => [`${a.sid}|${a.phase}`, a]));
  const usedStations = new Set(rows.map((r) => r.station));
  const stations = positions.filter((p) => usedStations.has(`${p.network}.${p.code}`));

  const fmt = (v: number | null | undefined, d = 1) => (v === null || v === undefined ? "—" : formatNumber(v, { maximumFractionDigits: d, minimumFractionDigits: d }));
  const time = (iso: string) => formatDateTime(iso, { hour: "2-digit", minute: "2-digit", second: "2-digit", fractionalSecondDigits: 2, hourCycle: "h23", timeZone: ctx.timeZone });
  const SUMMARY: { label: string; v: (o: Shown["o"]) => string }[] = [
    { label: t("lcTime"), v: (o) => time(o.time) },
    { label: t("lcDepth"), v: (o) => `${fmt(o.depth_km, 2)}${o.depth_type === "operator assigned" ? " *" : ""}` },
    { label: t("lcRms"), v: (o) => fmt(o.rms_s, 3) },
    { label: t("lcGap"), v: (o) => (o.azimuthal_gap_deg === null ? "—" : `${formatNumber(Math.round(o.azimuthal_gap_deg))}°`) },
    { label: t("lcPhases"), v: (o) => (o.used_phase_count === null ? "—" : formatNumber(o.used_phase_count)) },
    { label: t("lcEllipse"), v: (o) => (o.semi_major_km === null ? "—" : `${fmt(o.semi_major_km, 2)} × ${fmt(o.semi_minor_km, 2)} · ${formatNumber(Math.round(o.azimuth_deg ?? 0))}°`) },
    { label: t("lcDepthUnc"), v: (o) => (o.depth_uncertainty_km === null ? "—" : `±${fmt(o.depth_uncertainty_km, 2)}`) },
  ];

  return (
    <div className="flex flex-col text-sm" onKeyDown={onKey}>
      <div className={PANEL_TOP}>
        <div className="flex flex-wrap items-end gap-[var(--d-gap-s)]">
          <label className="flex min-w-0 flex-1 flex-col gap-0.5 text-xs text-fg-muted">
            {t("lcModel")}
            <select value={model} onChange={(e) => setModel(e.target.value)} className={fieldClassXs}>
              {models.map((m) => (
                <option key={m.name} value={m.name}>
                  {m.layered ? m.name : t("lcHomogeneous")}
                </option>
              ))}
            </select>
          </label>
          <fieldset className="flex flex-col gap-0.5 text-xs text-fg-muted">
            <legend className="mb-0.5">{t("lcDepthMode")}</legend>
            <div className="flex items-center gap-1">
              <SegmentedControl
                size="xs"
                label={t("lcDepthMode")}
                value={fixed ? "fixed" : "free"}
                onChange={(v) => setFixed(v === "fixed")}
                options={[
                  { value: "free", label: t("lcFree") },
                  { value: "fixed", label: t("lcFixed") },
                ]}
              />
              <input
                ref={depthRef}
                aria-label={t("lcDepthKm")}
                inputMode="decimal"
                disabled={!fixed}
                value={depth}
                onChange={(e) => setDepth(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && locate()}
                aria-invalid={depthBad || undefined}
                className={clsx(fieldClassXs, "w-16")}
              />
              <span>{t("lcKm")}</span>
            </div>
          </fieldset>
          <Button size="xs" variant="primary" onClick={locate} disabled={!!busy || depthBad || used < 3} title={shortcutTip(t("lcLocate"), "Enter")}>
            {busy === "locate" ? t("lcLocating") : t("lcLocate")}
          </Button>
          <Button size="xs" variant="secondary" onClick={save} disabled={!!busy || !!saveBlock} title={saveBlock ?? t("lcSaveHint")}>
            {busy === "save" ? t("lcSaving") : t("lcSave")}
          </Button>
        </div>
        {used < 3 && <p className="text-xs text-warn">{t("lcNeedThree", { count: used })}</p>}
        {error && (
          <p role="alert" className="rounded-md bg-bad-soft px-2 py-1 text-xs text-bad">
            {error}
          </p>
        )}
        {result?.warnings.includes("poor") && <p className="text-xs text-warn">{t("lcPoor")}</p>}
        {result && saveBlock && !ctx.readOnly && <p className="text-xs text-fg-muted">{saveBlock}</p>}
      </div>

      {solutions.length > 0 && (
        <PanelSection title={t("secSolutions")} summary={shown.map((x) => x.label).join(" · ")} storageKey="picker.dock.locate.solutions">
          <LocateCompare solutions={solutions} stations={stations} label={{ map: t("lcMapLabel"), section: t("lcSectionLabel"), km: t("lcKm"), depth: t("lcDepthAxis") }} />
          <table className="mt-1 w-full text-xs tabular-nums">
            <caption className="sr-only">{t("lcSummary")}</caption>
            <thead>
              <tr className="text-fg-muted">
                <th scope="col" className="text-left font-normal" />
                {shown.map((s) => (
                  <th key={s.id} scope="col" className="text-right font-medium" style={{ color: SOLUTION_COLOR[s.id] }}>
                    {s.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {SUMMARY.map((row) => (
                <tr key={row.label}>
                  <th scope="row" className="py-px text-left font-normal text-fg-muted">
                    {row.label}
                  </th>
                  {shown.map((s) => (
                    <td key={s.id} className={clsx("py-px text-right", s.id === "trial" ? "font-semibold text-fg" : "text-fg")}>
                      {row.v(s.o)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </PanelSection>
      )}

      <PanelSection title={t("lcPicks", { used, count: rows.length })} storageKey="picker.dock.locate.picks">
        <p className="mb-1 text-xs text-fg-muted">{t("lcKeysHint")}</p>
        <div className="rounded-md">
          <table
            tabIndex={0}
            role="grid"
            aria-label={t("lcPicksLabel")}
            aria-activedescendant={rows[sel] ? `lc-row-${sel}` : undefined}
            className="w-full rounded-md text-xs tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <thead>
              <tr className="text-fg-muted">
                <th className="text-left font-normal">{t("lcStation")}</th>
                <th className="text-right font-normal">{t("lcWeight")}</th>
                <th className="px-1 text-center font-normal">{t("lcResidual")}</th>
                <th className="text-right font-normal" title={t("lcDistanceTitle")}>{t("lcDist")}</th>
                <th className="text-right font-normal" title={t("lcAzimuthTitle")}>{t("lcAz")}</th>
                <th className="text-right font-normal" title={t("lcTakeoffTitle")}>{t("lcTakeoff")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => {
                const w = weights[r.key] ?? 1;
                const a = arrivalsFrom.get(r.key);
                const st = positionOf(r.sid, positions);
                const g = geoFrom && st ? geometry({ latitude: geoFrom.latitude, longitude: geoFrom.longitude, depthKm: geoFrom.depth_km, fromOrigin: true }, st) : null;
                const dist = a?.distance_km ?? g?.epicentralKm ?? null;
                const az = a?.azimuth_deg ?? g?.azimuth ?? null;
                const takeoff = geoFrom ? takeoffTo(layersOf(ctx.volcano, model, r.phase), geoFrom.depth_km, st, dist) : null;
                const trial = res.trial.get(r.key);
                return (
                  <tr
                    key={r.key}
                    id={`lc-row-${i}`}
                    aria-selected={i === sel}
                    onClick={() => setSel(i)}
                    className={clsx("h-6 cursor-default", i === sel && "bg-accent-soft", w === 0 && "text-fg-muted line-through decoration-fg-subtle")}
                  >
                    <td className="max-w-0 truncate py-px pr-1">
                      {r.station} <span className="text-fg-muted">{r.phase}</span>
                    </td>
                    <td className="py-px text-right">
                      <select
                        aria-label={t("lcWeightOf", { station: r.station, phase: r.phase })}
                        value={String(w)}
                        onChange={(e) => setWeight(r.key, Number(e.target.value))}
                        className="h-6 rounded border border-line bg-surface px-0.5 text-xs text-fg"
                      >
                        {[...new Set([...WEIGHTS, w])].sort((x, y) => x - y).map((x) => (
                          <option key={x} value={String(x)}>
                            {x === 0 ? t("lcOff") : formatNumber(x)}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-1 py-px">
                      <ResidualBar
                        peak={peak}
                        trial={trial?.residual ?? null}
                        current={res.current.get(r.key)?.residual ?? null}
                        automatic={res.automatic.get(r.key)?.residual ?? null}
                        label={trial ? t("lcResidualOf", { s: signed(trial.residual, 3) }) : t("lcNoResidual")}
                      />
                    </td>
                    <td className="py-px text-right">{fmt(dist, 1)}</td>
                    <td className="py-px text-right">{az === null ? "—" : `${formatNumber(Math.round(az))}°`}</td>
                    <td className="py-px text-right">{takeoff === null ? "—" : `${formatNumber(Math.round(takeoff))}°`}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-fg-muted">
          <span className="inline-flex items-center gap-1">
            <span aria-hidden className="inline-block h-2 w-3 rounded-sm" style={{ background: SOLUTION_COLOR.trial }} />
            {t("lcTrial")}
          </span>
          <span className="inline-flex items-center gap-1">
            <span aria-hidden className="inline-block h-3 w-0.5" style={{ background: SOLUTION_COLOR.current }} />
            {t("lcCurrent")}
          </span>
          <span className="inline-flex items-center gap-1">
            <span aria-hidden className="inline-block h-3 w-0.5" style={{ background: SOLUTION_COLOR.automatic }} />
            {t("lcAutomatic")}
          </span>
          <span>{t("lcResidualScale", { s: formatNumber(peak, { maximumFractionDigits: 2 }) })}</span>
        </p>
      </PanelSection>
      {event.origins.length > 0 && (
        <div className="p-[var(--d-pad)]">
          <OriginHistory event={event} timeZone={ctx.timeZone} canReview={perms.can("events.events.review")} reviewReason={perms.reason("events.events.review")} onChanged={ctx.onEventChanged} compact />
        </div>
      )}
    </div>
  );
}

/** A residual as a bar from zero (the trial's), with the current and the automatic solutions' as ticks. */
function ResidualBar({ peak, trial, current, automatic, label }: { peak: number; trial: number | null; current: number | null; automatic: number | null; label: string }) {
  const W = 72;
  const H = 12;
  const x = (r: number) => W / 2 + Math.max(-1, Math.min(1, r / peak)) * (W / 2 - 1);
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${W} ${H}`} width={W} height={H} className="mx-auto block">
      <line x1={W / 2} x2={W / 2} y1={0} y2={H} stroke="var(--c-line)" />
      {trial !== null && <rect x={Math.min(W / 2, x(trial))} y={3} width={Math.max(1, Math.abs(x(trial) - W / 2))} height={H - 6} rx={1} fill={SOLUTION_COLOR.trial} />}
      {current !== null && <line x1={x(current)} x2={x(current)} y1={1} y2={H - 1} stroke={SOLUTION_COLOR.current} strokeWidth={1.5} />}
      {automatic !== null && <line x1={x(automatic)} x2={x(automatic)} y1={1} y2={H - 1} stroke={SOLUTION_COLOR.automatic} strokeWidth={1.5} />}
    </svg>
  );
}

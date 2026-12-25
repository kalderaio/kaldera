/**
 * First motions and the focal mechanism: each P pick's polarity (set here or with U, D and X on the seismogram), its
 * takeoff angle in the volcano's velocity model from the preferred origin, and the best double couple with its
 * acceptable set, drawn as a beachball. The analyst saves it with the event, beside the picks it came from.
 */
import { useEffect, useMemo, useState } from "react";
import clsx from "clsx";
import { ArrowDown, ArrowUp, CircleHelp, Save, Trash2 } from "lucide-react";
import { formatNumber, useT } from "@openkaldera/app-sdk";
import { Button, IconButton, PanelSection } from "@openkaldera/ui";
import type { FocalResult, Polarity } from "@openkaldera/wavecharts";
import { reviewMechanism, useStationPositions } from "../../../api";
import { pickerMessages } from "../../../messages";
import { firstMotions, modelLayers } from "../../tools/firstMotion";
import { mechanismBody, polaritiesChanged, sameMechanism } from "../../tools/mechanism";
import { sourceOf } from "../../tools/geometry";
import type { DockContext } from "../context";
import { Beachball } from "./Beachball";
import { Figure, PANEL_TOP, PanelNote, ROW } from "./toolkit";

const POLARITIES: { v: Polarity; icon: typeof ArrowUp; key: "fmUp" | "fmDown" | "fmUncertain" }[] = [
  { v: "up", icon: ArrowUp, key: "fmUp" },
  { v: "down", icon: ArrowDown, key: "fmDown" },
  { v: "uncertain", icon: CircleHelp, key: "fmUncertain" },
];

export function MechanismPanel({ ctx }: { ctx: DockContext }) {
  const t = useT(pickerMessages);
  const positions = useStationPositions().data ?? [];
  const layers = useMemo(() => modelLayers(ctx.volcano), [ctx.volcano]);
  const source = ctx.event?.origin ? sourceOf(ctx.event, ctx.volcano, positions) : null;
  const inputs = useMemo(() => (source ? firstMotions(ctx.picks, source, positions, layers) : null), [source?.latitude, source?.longitude, source?.depthKm, ctx.picks, positions, layers]); // eslint-disable-line react-hooks/exhaustive-deps
  const [result, setResult] = useState<FocalResult | null>(null);
  const [computing, setComputing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const eventId = ctx.event?.id ?? null;
  useEffect(() => {
    setSaved(false);
    setError(null);
  }, [eventId]);
  const motionKey = inputs?.rows.map((r) => `${r.id}:${r.polarity}:${r.azimuth.toFixed(1)}:${r.takeoff.toFixed(1)}`).join("|") ?? "";

  useEffect(() => {
    if (!inputs || inputs.rows.length < 3) {
      setResult(null);
      return;
    }
    let live = true;
    setComputing(true);
    const timer = setTimeout(() => {
      void ctx.client
        .focal(inputs.rows.map(({ id, azimuth, takeoff, polarity }) => ({ id, azimuth, takeoff, polarity })), { step: 5, tolerance: 0.1 })
        .then((r) => live && setResult(r))
        .catch(() => live && setResult(null))
        .finally(() => live && setComputing(false));
    }, 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [motionKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const ps = ctx.picks.filter((p) => p.phase === "P");
  if (ps.length === 0) return <PanelNote title={t("fmNoPicks")} body={t("fmNoPicksBody")} />;

  const label = (sid: string) => ctx.tracks.find((x) => x.sid === sid)?.label ?? sid.replace(/^FDSN:/, "");
  const deg = (v: number) => formatNumber(Math.round(v));
  const setPolarity = (id: string, v: Polarity) => ctx.editPicks((all) => all.map((p) => (p.id === id ? { ...p, polarity: p.polarity === v ? undefined : v } : p)));
  const rows = inputs?.rows ?? [];
  const ev = ctx.event;
  const kept = ev?.focal_mechanism ?? null;
  const changed = polaritiesChanged(ctx.picks, ev);
  const canSave = !!ev && !!result && !ctx.readOnly && !busy && !computing && !changed;
  const save = async (clear: boolean) => {
    if (!ev || (!clear && !result)) return;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const body = clear || !result ? { based_on_version: ev.version, mechanism: null } : mechanismBody(ev.version, result, rows.length, ev.origin?.method ?? "");
      ctx.onEventChanged(await reviewMechanism(ev.id, body));
      setSaved(!clear);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col text-sm">
      <div className={PANEL_TOP}>
        {!source ? (
          <p className="rounded-md bg-warn-soft px-2 py-1 text-xs text-warn">{t("fmNoOrigin")}</p>
        ) : (
          <>
            <Beachball result={result} motions={rows} label={result ? t("fmBallLabel", { strike: deg(result.best.strike), dip: deg(result.best.dip), rake: deg(result.best.rake) }) : t("fmBallEmpty")} upLabel={t("fmUp")} downLabel={t("fmDown")} />
            {rows.length < 3 && <p className="text-center text-xs text-fg-muted">{t("fmNeedThree", { count: rows.length })}</p>}
            {computing && <p role="status" className="text-center text-xs text-fg-muted">{t("fmComputing")}</p>}
            {inputs && inputs.unplaced.length > 0 && <p className="text-xs text-warn">{t("fmUnplaced", { count: inputs.unplaced.length })}</p>}
          </>
        )}
        {kept && (
          <p className="text-xs text-fg-muted">
            {t("fmKept", { strike: deg(kept.nodal_plane_1.strike), dip: deg(kept.nodal_plane_1.dip), rake: deg(kept.nodal_plane_1.rake), author: kept.author || "–" })}
            {result && !sameMechanism(kept, result) && <span className="text-warn"> {t("fmKeptDiffers")}</span>}
          </p>
        )}
        {!ev && <p className="text-xs text-warn">{t("fmSaveEventFirst")}</p>}
        {ev && changed && <p className="text-xs text-warn">{t("fmSavePicksFirst")}</p>}
        {error && <p role="alert" className="text-xs text-bad">{error}</p>}
        {saved && !busy && <p role="status" className="text-xs text-ok">{t("fmSaved")}</p>}
        <div className="flex flex-wrap items-center gap-[var(--d-gap-s)]">
          <Button size="xs" variant="primary" loading={busy} disabled={!canSave} onClick={() => void save(false)}>
            <Save aria-hidden className="size-3.5" />
            {t("fmSave")}
          </Button>
          {kept && <IconButton size="xs" label={t("fmClear")} icon={Trash2} disabled={ctx.readOnly || busy} onClick={() => void save(true)} />}
        </div>
      </div>
      {source && result && (
        <PanelSection
          title={t("secSolution")}
          summary={`${deg(result.best.strike)}° / ${deg(result.best.dip)}° / ${deg(result.best.rake)}°`}
          storageKey="picker.dock.mechanism.solution"
        >
          <div className="grid grid-cols-2 gap-[var(--d-gap-s)]">
            <Figure label={t("fmPlane1")} value={`${deg(result.best.strike)}° / ${deg(result.best.dip)}° / ${deg(result.best.rake)}°`} />
            <Figure label={t("fmPlane2")} value={`${deg(result.auxiliary.strike)}° / ${deg(result.auxiliary.dip)}° / ${deg(result.auxiliary.rake)}°`} />
            <Figure label={t("fmMisfit")} value={formatNumber(result.misfit, { style: "percent", maximumFractionDigits: 0 })} sub={t("fmWrong", { count: result.wrong.length })} />
            <Figure label={t("fmQuality", { q: result.quality })} value={`±${deg(result.planeUncertainty)}°`} sub={t("fmAccepted", { count: result.acceptedCount })} />
          </div>
          <p className="mt-1 text-xs text-fg-muted">{t("fmMethod", { n: rows.length, model: layers.length > 1 ? t("fmLayered") : t("fmUniform") })}</p>
        </PanelSection>
      )}
      <PanelSection title={t("fmPolarities")} summary={t("secPicks", { count: ps.length })} storageKey="picker.dock.mechanism.polarities">
        <p className="mb-0.5 text-xs text-fg-muted">{t("fmKeysHint")}</p>
        <ul className="flex flex-col">
          {ps.map((p) => {
            const row = rows.find((r) => r.id === p.id);
            const bad = result?.wrong.includes(p.id);
            return (
              <li key={p.id} className={ROW}>
                <span className={clsx("min-w-0 flex-1 truncate", bad ? "font-semibold text-bad" : "text-fg")}>{label(p.sid)}</span>
                {row && <span className="text-fg-muted" title={t("fmAzTakeoff")}>{deg(row.azimuth)}° · {deg(row.takeoff)}°</span>}
                <span role="group" aria-label={t("fmPolarityOf", { station: label(p.sid) })} className="inline-flex rounded-md bg-surface-2">
                  {POLARITIES.map(({ v, icon: Icon, key }) => (
                    <button
                      key={v}
                      type="button"
                      aria-pressed={p.polarity === v}
                      aria-label={t(key)}
                      title={t(key)}
                      disabled={ctx.readOnly}
                      onClick={() => setPolarity(p.id, v)}
                      className={clsx("inline-flex size-6 items-center justify-center rounded", p.polarity === v ? "bg-surface text-accent shadow-sm" : "text-fg-muted hover:text-fg")}
                    >
                      <Icon aria-hidden className="size-3.5" />
                    </button>
                  ))}
                </span>
              </li>
            );
          })}
        </ul>
      </PanelSection>
    </div>
  );
}

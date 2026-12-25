/**
 * An event's moment tensors: the preferred one's beachball (beside the analyst's polarity mechanism), its
 * decomposition, source type and waveform fits, the list of every inversion with the preferred marked, and an
 * Invert button that queues a run in the moment tensor service and follows it.
 */
import { useEffect, useState } from "react";
import clsx from "clsx";
import { Play, Star } from "lucide-react";
import { formatNumber, useT } from "@openkaldera/app-sdk";
import { ApiError, resourceName, usePermissions } from "@openkaldera/sdk";
import { Badge, Button, fieldClassXs } from "@openkaldera/ui";
import { useQueryClient } from "@tanstack/react-query";
import { applyChange, catalogueResource, createRun, fetchEvent, INVERSION_TYPES, MAIN, runActive, setPreferredMomentTensor, useRun, useRuns, type CatalogEvent, type InversionType, type MomentTensor } from "../../api";
import { pickerMessages } from "../../messages";
import { Beachball } from "../../picker/dock/panels/Beachball";
import { savedResult } from "../../picker/tools/mechanism";
import { localTime } from "../../shared/util";
import { momentTensors } from "../eventModel";
import { MomentTensorBall } from "./MomentTensorBall";
import { DecompositionBars, WaveformFits } from "./parts";
import { SourceTypePlot } from "./SourceTypePlot";

const deg = (v: number) => `${formatNumber(Math.round(v))}°`;
const sci = (v: number) => {
  if (!v) return "0";
  const e = Math.floor(Math.log10(Math.abs(v)));
  return `${formatNumber(v / 10 ** e, { maximumFractionDigits: 2 })}×10${String(e).replace(/./g, (c) => "⁰¹²³⁴⁵⁶⁷⁸⁹⁻"[c === "-" ? 10 : Number(c)]!)}`;
};

export function MomentTensorView({ event: e, timeZone, onChanged, compact = false, labelOf }: { event: CatalogEvent; timeZone: string; onChanged: (e: CatalogEvent) => void; compact?: boolean; labelOf: (sid: string) => string }) {
  const t = useT(pickerMessages);
  const qc = useQueryClient();
  const list = momentTensors(e);
  const prefId = list[0]?.id ?? "";
  const [shownId, setShownId] = useState<string | null>(null);
  const shown = list.find((m) => m.id === shownId) ?? list[0] ?? null;
  const eventName = e.name || resourceName("event", e.catalogue || MAIN, e.id);
  const review = usePermissions(eventName, ["events.events.review"]);
  const runs = usePermissions(catalogueResource(e.catalogue || MAIN), ["momenttensor.runs.create"]);
  const history = useRuns(e.id);
  const active = (history.data ?? []).find(runActive) ?? null;
  const latest = history.data?.[0] ?? null;
  const fits = useRun(shown?.run_id || null);
  const [type, setType] = useState<InversionType>("deviatoric");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // A run that finishes has posted its moment tensor to the event: read the event again.
  const [watched, setWatched] = useState<string | null>(null);
  useEffect(() => {
    if (active) setWatched(active.id);
    else if (watched && latest?.id === watched && !runActive(latest)) {
      setWatched(null);
      if (latest.status === "done") void fetchEvent(qc, e.id).then((x) => (applyChange(qc, "measure", x), onChanged(x)), () => {});
    }
  }, [active?.id, latest?.id, latest?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const invert = async () => {
    setBusy("invert");
    setError(null);
    try {
      await createRun({ event_id: e.id, inversion_type: type });
      await qc.invalidateQueries({ queryKey: ["momenttensor", "runs", e.id] });
    } catch (err) {
      setError(err instanceof ApiError && err.status === 403 ? t("mtDenied") : err instanceof ApiError && err.status === 409 ? t("mtRunning") : err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };
  const prefer = async (id: string) => {
    setBusy(id || "rule");
    setError(null);
    try {
      onChanged(await setPreferredMomentTensor(e.id, id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const canInvert = runs.can("momenttensor.runs.create") && !e.deleted_at && !!e.origin;
  const invertReason = !e.origin ? t("mtNeedOrigin") : runs.reason("momenttensor.runs.create");
  const canReview = review.can("events.events.review");
  const typeName = (v: string) => (INVERSION_TYPES as readonly string[]).includes(v) ? t(`mtType_${v}` as "mtType_full") : v || "–";
  const hudsonNames = { "iso+": t("mtRefIsoUp"), "iso-": t("mtRefIsoDown"), "clvd+": t("mtRefClvdUp"), "clvd-": t("mtRefClvdDown"), dc: t("mtRefDc"), "crack+": t("mtRefCrackUp"), "crack-": t("mtRefCrackDown") };

  const controls = (
    <div className="flex flex-wrap items-end gap-[var(--d-gap-s)]">
      <label className="flex flex-col gap-0.5 text-xs text-fg-muted">
        {t("mtInversionType")}
        <select value={type} onChange={(ev) => setType(ev.target.value as InversionType)} className={fieldClassXs}>
          {INVERSION_TYPES.map((v) => (
            <option key={v} value={v}>{typeName(v)}</option>
          ))}
        </select>
      </label>
      <Button size="xs" variant="primary" loading={busy === "invert"} disabled={!canInvert || !!busy || !!active} disabledReason={canInvert ? (active ? t("mtRunning") : undefined) : invertReason} onClick={() => void invert()}>
        <Play aria-hidden className="size-3.5" />
        {t("mtInvert")}
      </Button>
      {active && (
        <p role="status" className="inline-flex items-center gap-2 text-xs text-fg-muted">
          <RunProgress status={active.status} label={t(`mtStatus_${active.status}` as "mtStatus_queued")} />
          {t(`mtStatus_${active.status}` as "mtStatus_queued")} · {localTime(active.created_at, timeZone).slice(11, 19)}
        </p>
      )}
      {!active && latest?.status === "failed" && <p role="alert" className="text-xs text-bad">{t("mtFailed", { error: latest.error || "–" })}</p>}
    </div>
  );

  if (!shown) {
    return (
      <div className="flex flex-col gap-[var(--d-gap-s)]">
        <p className="text-sm text-fg-muted">{t("mtNone")}</p>
        {controls}
        {error && <p role="alert" className="text-xs text-bad">{error}</p>}
      </div>
    );
  }

  const m = shown;
  const mech = e.focal_mechanism;
  const facts: [string, string, string?][] = [
    [t("mtMw"), formatNumber(m.mw, { minimumFractionDigits: 2, maximumFractionDigits: 2 }), m.uncertainty?.mw != null ? `± ${formatNumber(m.uncertainty.mw, { maximumFractionDigits: 2 })}` : undefined],
    [t("mtM0"), `${sci(m.scalar_moment_nm)} N·m`],
    [t("mtVr"), m.variance_reduction == null ? "–" : `${formatNumber(Math.round(m.variance_reduction))}%`, m.misfit != null ? t("mtMisfit", { v: formatNumber(m.misfit, { maximumFractionDigits: 3 }) }) : undefined],
    [t("mtInversionType"), typeName(m.inversion_type)],
    [t("mtBand"), m.band_hz.length === 2 ? `${formatNumber(m.band_hz[0]!)}–${formatNumber(m.band_hz[1]!)} Hz` : "–"],
    [t("mtModel"), m.greens_function_model || "–"],
    [t("mtStations"), formatNumber(m.stations.length), m.stations.length ? m.stations.map((s) => `${labelOf(s.sid)} ${s.components}`).join(", ") : undefined],
    [t("mtStf"), m.source_time_function ? `${m.source_time_function.type}${m.source_time_function.duration_s != null ? ` · ${formatNumber(m.source_time_function.duration_s, { maximumFractionDigits: 2 })} s` : ""}` : "–"],
    [t("mtPlanes"), `${deg(m.nodal_plane_1.strike)}/${deg(m.nodal_plane_1.dip)}/${deg(m.nodal_plane_1.rake)}`, `${deg(m.nodal_plane_2.strike)}/${deg(m.nodal_plane_2.dip)}/${deg(m.nodal_plane_2.rake)}`],
  ];

  return (
    <div className="flex flex-col gap-[var(--d-gap)]">
      <div className={clsx("grid items-start gap-[var(--d-gap)]", compact ? "grid-cols-1" : "md:grid-cols-[auto_minmax(0,1fr)_auto]")}>
        <div className={clsx("grid gap-[var(--d-gap-s)]", mech ? "grid-cols-2" : "grid-cols-1")}>
          <figure className="m-0">
            <MomentTensorBall mt={m} label={t("mtBallLabel", { iso: Math.round(m.iso * 100), clvd: Math.round(m.clvd * 100), dc: Math.round(m.double_couple * 100) })} className="relative mx-auto aspect-square w-36" />
            <figcaption className="mt-1 text-center text-xs text-fg-muted">{t("mtBallCaption")}</figcaption>
          </figure>
          {mech && (
            <figure className="m-0">
              <div className="mx-auto w-36">
                <Beachball result={savedResult(mech)} motions={[]} label={t("mechanismBall", { strike: deg(mech.nodal_plane_1.strike), dip: deg(mech.nodal_plane_1.dip), rake: deg(mech.nodal_plane_1.rake) })} upLabel="" downLabel="" />
              </div>
              <figcaption className="mt-1 text-center text-xs text-fg-muted">{t("mtPolarityCaption")}</figcaption>
            </figure>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-[var(--d-gap)]">
          <DecompositionBars iso={m.iso} clvd={m.clvd} dc={m.double_couple} labels={{ iso: "ISO", clvd: "CLVD", dc: "DC", title: t("mtDecomposition") }} />
          <dl className={clsx("grid gap-x-[var(--d-gap)] gap-y-[var(--d-gap-s)]", compact ? "grid-cols-2" : "grid-cols-2 lg:grid-cols-3")}>
            {facts.map(([k, v, hint]) => (
              <div key={k} className="min-w-0">
                <dt className="type-eyebrow">{k}</dt>
                <dd className="mt-0.5 truncate font-mono text-sm tabular-nums text-fg">{v}</dd>
                {hint && <dd className="truncate text-xs text-fg-muted" title={hint}>{hint}</dd>}
              </div>
            ))}
          </dl>
        </div>
        <figure className="m-0">
          <SourceTypePlot mt={m} others={list} label={t("mtHudsonLabel")} names={hudsonNames} />
          <figcaption className="text-center text-xs text-fg-muted">{t(m.uncertainty?.components ? "mtHudsonCaptionUnc" : "mtHudsonCaption")}</figcaption>
        </figure>
      </div>

      {fits.data?.fits.length ? (
        <WaveformFits
          fits={fits.data.fits}
          labelOf={labelOf}
          text={{
            title: t("mtFits"),
            observed: t("mtObserved"),
            synthetic: t("mtSynthetic"),
            vr: (v) => t("mtVrShort", { v }),
            shift: (s) => s,
            trace: (station, component, vr, shift) => t("mtTraceLabel", { station, component, vr, shift }),
          }}
        />
      ) : m.run_id ? (
        <p className="text-xs text-fg-muted">{fits.isPending ? t("mtFitsLoading") : t("mtFitsNone")}</p>
      ) : null}

      <div>
        <h3 className="mb-1 text-xs font-semibold text-fg">{t("mtListTitle", { count: list.length })}</h3>
        <ul className="flex flex-col divide-y divide-line rounded-lg border border-line">
          {list.map((x: MomentTensor) => (
            <li key={x.id} className={clsx("flex min-h-8 flex-wrap items-center gap-x-2 gap-y-0.5 px-2 py-0.5 text-xs", x.id === shown.id && "bg-surface-2")}>
              <button type="button" aria-pressed={x.id === shown.id} onClick={() => setShownId(x.id)} className="flex min-w-0 flex-1 items-center gap-2 text-left">
                <span className="font-mono font-semibold tabular-nums text-fg">{t("mtListMw", { mw: formatNumber(x.mw, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) })}</span>
                <span className="text-fg-muted">{typeName(x.inversion_type)}</span>
                <span className="font-mono tabular-nums text-fg-muted">{t("mtListDc", { dc: Math.round(x.double_couple * 100) })}</span>
                <span className="truncate text-fg-muted">{[x.method, x.author, x.created_at ? localTime(x.created_at, timeZone).slice(0, 16) : ""].filter(Boolean).join(" · ")}</span>
              </button>
              {x.evaluation_mode === "automatic" && <Badge tone="neutral">{t("automatic")}</Badge>}
              {x.id === prefId ? (
                <span className="inline-flex items-center gap-1 font-semibold text-accent">
                  <Star aria-hidden className="size-3.5 fill-current" />
                  {t("mtPreferred")}
                </span>
              ) : (
                <Button size="xs" variant="ghost" loading={busy === x.id} disabled={!canReview || !!busy} disabledReason={canReview ? undefined : review.reason("events.events.review")} onClick={() => void prefer(x.id)}>
                  {t("mtMakePreferred")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      </div>
      {controls}
      {error && <p role="alert" className="text-xs text-bad">{error}</p>}
    </div>
  );
}

/** Queued: an empty ring; running: a turning arc. */
function RunProgress({ status, label }: { status: string; label: string }) {
  return (
    <svg role="img" aria-label={label} width={14} height={14} viewBox="0 0 14 14" className={status === "running" ? "animate-spin motion-reduce:animate-none" : undefined}>
      <circle cx={7} cy={7} r={5.5} fill="none" stroke="var(--c-line)" strokeWidth={2} />
      {status === "running" && <path d="M7 1.5 A5.5 5.5 0 0 1 12.5 7" fill="none" stroke="var(--c-accent)" strokeWidth={2} strokeLinecap="round" />}
    </svg>
  );
}

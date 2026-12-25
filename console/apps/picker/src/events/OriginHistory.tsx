/**
 * Every origin of an event, the preferred first: where each puts the source (map and west–east section with their
 * ellipses) and a table to compare them. A reviewer can make any origin preferred, or return to the rule.
 */
import { useState } from "react";
import clsx from "clsx";
import { Star } from "lucide-react";
import { formatNumber, useT } from "@openkaldera/app-sdk";
import { ApiError } from "@openkaldera/sdk";
import { Badge, Button, Card, CardHeader } from "@openkaldera/ui";
import { zoneLabel } from "@openkaldera/wavecharts";
import { setPreferredOrigin, useStationPositions, type CatalogEvent, type Origin } from "../api";
import { pickerMessages } from "../messages";
import { LocateCompare, type Mark } from "../picker/dock/panels/LocateCompare";
import { localTime } from "../shared/util";
import { kindOf, originHistory, originNames, preferredOriginId, type OriginKindName } from "./eventModel";

export const KIND_COLOR: Record<OriginKindName, string> = {
  manual: "var(--c-accent)",
  relocated: "var(--c-teal)",
  absolute: "var(--c-warn)",
  homogeneous: "var(--c-fg-muted)",
  other: "var(--c-fg-subtle)",
};

const f = (v: number | null | undefined, d = 2) => (v == null ? "–" : formatNumber(v, { minimumFractionDigits: d, maximumFractionDigits: d }));

export function originMarks(origins: Origin[], prefId: string, names: Map<string, string>, label: (o: Origin) => string): Mark[] {
  return origins.map((o) => ({
    id: o.id || `${o.method}-${o.created_at}`,
    label: label(o),
    name: names.get(o.id),
    color: KIND_COLOR[kindOf(o)],
    strong: o.id === prefId,
    dashed: o.id !== prefId,
    latitude: o.latitude,
    longitude: o.longitude,
    depthKm: o.depth_km,
    major: o.semi_major_km,
    minor: o.semi_minor_km,
    azimuth: o.azimuth_deg,
    depthUnc: o.depth_uncertainty_km,
  }));
}

export function OriginHistory({
  event: e,
  timeZone,
  canReview,
  reviewReason,
  onChanged,
  compact = false,
}: {
  event: CatalogEvent;
  timeZone: string;
  canReview: boolean;
  reviewReason?: string;
  onChanged: (e: CatalogEvent) => void;
  /** The side panel's narrow layout. */
  compact?: boolean;
}) {
  const t = useT(pickerMessages);
  const positions = useStationPositions().data ?? [];
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const origins = originHistory(e);
  if (origins.length === 0) return null;
  const prefId = preferredOriginId(e);
  const names = originNames(origins);
  const kindText = (o: Origin) => t(`ohKind_${kindOf(o)}` as "ohKind_manual");
  const label = (o: Origin) => `${names.get(o.id) ?? ""} · ${kindText(o)} · ${o.method || "–"}${o.id === prefId ? ` · ${t("preferredOrigin")}` : ""}`;
  const marks = originMarks(origins, prefId, names, label);
  const kinds = [...new Set(origins.map(kindOf))];

  const choose = async (id: string) => {
    setBusy(id || "rule");
    setError(null);
    try {
      onChanged(await setPreferredOrigin(e.id, id));
    } catch (err) {
      setError(err instanceof ApiError && err.status === 409 ? t("ohConflict") : err instanceof ApiError && err.status === 403 ? t("ohDenied") : err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const chosenBy = e.preferred_origin_by ? t("ohChosenBy", { who: e.preferred_origin_by }) : t("ohByRule");
  const ruleButton = e.preferred_origin_by ? (
    <Button size={compact ? "xs" : "sm"} variant="secondary" loading={busy === "rule"} disabled={!canReview || !!busy} disabledReason={canReview ? undefined : reviewReason} onClick={() => void choose("")}>
      {t("ohBackToRule")}
    </Button>
  ) : null;

  const figure = (
    <div className={compact ? "" : "max-w-md"}>
      <LocateCompare solutions={marks} stations={positions} label={{ map: t("ohMapLabel"), section: t("ohSectionLabel"), km: t("lcKm"), depth: t("lcDepthAxis") }} />
      <ul aria-label={t("ohLegend")} className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-fg-muted">
        {kinds.map((k) => (
          <li key={k} className="inline-flex items-center gap-1">
            <span aria-hidden className="inline-block size-2.5 rounded-full" style={{ background: KIND_COLOR[k] }} />
            {t(`ohKind_${k}` as "ohKind_manual")}
          </li>
        ))}
        <li className="inline-flex items-center gap-1">
          <svg aria-hidden width={14} height={8}><line x1={0} x2={14} y1={4} y2={4} stroke="var(--c-fg-muted)" strokeDasharray="3 2" /></svg>
          {t("ohLegendOlder")}
        </li>
      </ul>
    </div>
  );

  const rows = origins.map((o) => {
    const pref = o.id === prefId;
    const k = kindOf(o);
    const older = o.based_on_version != null && o.based_on_version !== e.version;
    const action = pref ? (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-accent">
        <Star aria-hidden className="size-3.5 fill-current" />
        {t("preferredOrigin")}
      </span>
    ) : (
      <Button size="xs" variant="ghost" loading={busy === o.id} disabled={!canReview || !!busy || !o.id} disabledReason={canReview ? undefined : reviewReason} aria-label={t("ohMakePreferredOf", { name: names.get(o.id) ?? "" })} onClick={() => void choose(o.id)}>
        {t("ohMakePreferred")}
      </Button>
    );
    return { o, pref, k, older, action };
  });

  if (compact) {
    return (
      <section aria-labelledby="oh-dock" className="flex flex-col gap-[var(--d-gap-s)]">
        <div className="flex items-center gap-[var(--d-gap-s)]">
          <h3 id="oh-dock" className="flex-1 text-xs font-semibold text-fg">{t("ohTitle", { count: origins.length })}</h3>
          {ruleButton}
        </div>
        <p className="text-xs text-fg-muted">{chosenBy}</p>
        {figure}
        {error && <p role="alert" className="text-xs text-bad">{error}</p>}
        <table className="w-full text-xs tabular-nums">
          <caption className="sr-only">{t("ohTitle", { count: origins.length })}</caption>
          <thead>
            <tr className="text-fg-muted">
              <th scope="col" className="text-left font-normal">{t("ohOrigin")}</th>
              <th scope="col" className="text-right font-normal">{t("lcDepth")}</th>
              <th scope="col" className="text-right font-normal">{t("lcRms")}</th>
              <th scope="col" className="text-right font-normal">{t("lcGap")}</th>
              <th scope="col" className="text-right font-normal"><span className="sr-only">{t("ohActions")}</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ o, pref, k, older, action }) => (
              <tr key={o.id || o.method} className={clsx(pref && "bg-accent-soft")}>
                <td className="max-w-0 py-0.5 pr-1">
                  <span className="flex items-center gap-1 truncate">
                    <span aria-hidden className="inline-block size-2 shrink-0 rounded-full" style={{ background: KIND_COLOR[k] }} />
                    <span className="font-semibold text-fg">{names.get(o.id)}</span>
                    <span className="truncate text-fg-muted">{t(`ohKind_${k}` as "ohKind_manual")}</span>
                  </span>
                  <span className="block truncate text-fg-muted" title={o.method}>
                    {o.created_at ? localTime(o.created_at, timeZone).slice(5, 16) : "–"}
                    {older && <span className="text-warn"> · {t("ohOlderVersion", { v: o.based_on_version ?? "–" })}</span>}
                  </span>
                </td>
                <td className="py-0.5 text-right">{f(o.depth_km)}</td>
                <td className="py-0.5 text-right">{f(o.rms_s, 3)}</td>
                <td className="py-0.5 text-right">{o.azimuthal_gap_deg == null ? "–" : `${formatNumber(Math.round(o.azimuthal_gap_deg))}°`}</td>
                <td className="py-0.5 text-right">{action}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    );
  }

  return (
    <Card className="mb-[var(--d-gap)]">
      <CardHeader title={t("ohTitle", { count: origins.length })} description={`${t("ohBody")} ${chosenBy}`} actions={ruleButton ?? undefined} />
      {error && <p role="alert" className="mx-[var(--d-pad)] mb-[var(--d-gap-s)] rounded-lg bg-bad-soft px-[var(--d-field-x)] py-1 text-sm text-bad">{error}</p>}
      <div className="grid gap-[var(--d-gap)] px-[var(--d-pad)] pb-[var(--d-pad)] xl:grid-cols-[minmax(280px,360px)_minmax(0,1fr)]">
        {figure}
        <div className="overflow-x-auto">
          <table className="w-full text-xs tabular-nums [&_td]:whitespace-nowrap [&_td]:px-1.5 [&_td]:py-0.5 [&_th]:px-1.5 [&_th]:py-0.5">
            <caption className="sr-only">{t("ohTitle", { count: origins.length })}</caption>
            <thead>
              <tr className="border-b border-line text-left text-fg-muted">
                <th scope="col" className="font-medium">{t("ohOrigin")}</th>
                <th scope="col" className="font-medium">{t("colMethod")}</th>
                <th scope="col" className="font-medium">{t("originTime")} ({zoneLabel(timeZone)})</th>
                <th scope="col" className="font-medium">{t("ohComputed")}</th>
                <th scope="col" className="text-right font-medium">{t("ohLatLon")}</th>
                <th scope="col" className="text-right font-medium">{t("ohDepthKm")}</th>
                <th scope="col" className="text-right font-medium">{t("lcRms")}</th>
                <th scope="col" className="text-right font-medium">{t("colGap")}</th>
                <th scope="col" className="text-right font-medium">{t("colPhases")}</th>
                <th scope="col" className="font-medium">{t("ohVersion")}</th>
                <th scope="col" className="text-right font-medium"><span className="sr-only">{t("ohActions")}</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ o, pref, k, older, action }) => (
                <tr key={o.id || o.method} className={clsx("border-b border-line/60 last:border-0", pref && "bg-accent-soft")}>
                  <td>
                    <span className="inline-flex items-center gap-1.5">
                      <span aria-hidden className="inline-block size-2.5 rounded-full" style={{ background: KIND_COLOR[k] }} />
                      <span className="font-semibold text-fg">{names.get(o.id)}</span>
                      <span className="text-fg">{t(`ohKind_${k}` as "ohKind_manual")}</span>
                      {o.evaluation_mode === "automatic" && <Badge tone="neutral">{t("automatic")}</Badge>}
                    </span>
                  </td>
                  <td><span className="font-mono">{o.method || "–"}</span>{o.author && <span className="block text-fg-muted">{o.author}</span>}</td>
                  <td><span className="font-mono">{localTime(o.time, timeZone, true).slice(11)}</span></td>
                  <td><span className="font-mono">{o.created_at ? localTime(o.created_at, timeZone).slice(0, 16) : "–"}</span></td>
                  <td className="text-right font-mono">{o.latitude.toFixed(4)}, {o.longitude.toFixed(4)}</td>
                  <td className="text-right">
                    {f(o.depth_km)}
                    {o.depth_uncertainty_km != null && <span className="text-fg-muted"> ±{f(o.depth_uncertainty_km)}</span>}
                    {o.depth_type === "operator assigned" && <span className="text-fg-muted"> *</span>}
                  </td>
                  <td className="text-right">{f(o.rms_s, 3)}</td>
                  <td className="text-right">{o.azimuthal_gap_deg == null ? "–" : `${formatNumber(Math.round(o.azimuthal_gap_deg))}°`}</td>
                  <td className="text-right">{`${o.used_phase_count ?? "–"} / ${o.used_station_count ?? "–"}`}</td>
                  <td>
                    {o.based_on_version == null ? "–" : older ? <span className="text-warn">{t("ohOlderVersion", { v: o.based_on_version })}</span> : t("ohCurrentVersion", { v: o.based_on_version })}
                  </td>
                  <td className="text-right">{action}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Card>
  );
}

/** The period in four figures, each against the previous period of the same length: events, energy, the largest, depths. */
import clsx from "clsx";
import { ArrowDownRight, ArrowRight, ArrowUpRight } from "lucide-react";
import { formatNumber, useT } from "@openkaldera/app-sdk";
import type { Snapshot } from "../../api/schemas";
import { assessmentMessages } from "../../messages";
import { change, formatEnergy, formatKm, formatMagnitude } from "../../shared/format";

export function Trend({ now, before }: { now: number; before: number }) {
  const t = useT(assessmentMessages);
  const c = change(now, before);
  const Icon = c.dir === "up" ? ArrowUpRight : c.dir === "down" ? ArrowDownRight : ArrowRight;
  const text = c.dir === "same" ? t("trendSame") : c.pct === null ? t("trendNew") : t(c.dir === "up" ? "trendUp" : "trendDown", { pct: formatNumber(Math.abs(c.pct), { maximumFractionDigits: 0 }) });
  return (
    <span className={clsx("inline-flex items-center gap-0.5 text-xs font-semibold", c.dir === "up" ? "text-warn" : c.dir === "down" ? "text-ok" : "text-fg-muted")}>
      <Icon aria-hidden className="size-3.5" />
      {text}
    </span>
  );
}

function Tile({ label, value, children }: { label: string; value: string; children?: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-3">
      <div className="type-eyebrow">{label}</div>
      <div className="type-figure mt-1 text-2xl text-fg">{value}</div>
      <div className="mt-0.5 min-h-4 text-xs text-fg-muted">{children}</div>
    </div>
  );
}

export function EvidenceTiles({ s, typeName }: { s: Snapshot; typeName: (code: string) => string }) {
  const t = useT(assessmentMessages);
  const big = s.seismicity.largest;
  const h = s.hypocentres;
  return (
    <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
      <Tile label={t("tileEvents")} value={formatNumber(s.totals.events)}>
        <Trend now={s.totals.events} before={s.previous.events} /> <span>{t("vsPrevious", { n: formatNumber(s.previous.events) })}</span>
      </Tile>
      <Tile label={t("tileEnergy")} value={formatEnergy(s.totals.energy_j)}>
        <Trend now={s.totals.energy_j} before={s.previous.energy_j} /> <span>{t("vsPrevious", { n: formatEnergy(s.previous.energy_j) })}</span>
      </Tile>
      <Tile label={t("tileLargest")} value={big ? formatMagnitude(big.magnitude, big.magnitude_type) : "–"}>
        {big ? <a href={`/picker/events/${big.id}`} className="text-link hover:underline">{typeName(big.type)}</a> : t("tileLargestNone")}
      </Tile>
      <Tile label={t("tileDepth")} value={formatKm(h.depth_median_km)}>
        {h.located ? t("tileDepthRange", { located: h.located, min: formatKm(h.depth_min_km), max: formatKm(h.depth_max_km) }) : t("tileDepthNone")}
      </Tile>
    </div>
  );
}

import { useEffect, useRef } from "react";
import { Link } from "react-router";
import { clsx } from "clsx";
import { formatDateTime } from "@openkaldera/app-sdk";
import type { River } from "../api/schemas";
import { useLT } from "../shared/frame";
import { AlarmBadge, alarmStyle, DetectorBadge, mm, ThresholdBar, volume } from "../shared/ui";
import type { LaharData } from "../shared/useLaharData";

/** A river at a glance: its alarm, rain against thresholds, its detectors, and the deposits rain can mobilise. */
export function RiverCard({ d, river, selected, onSelect }: { d: LaharData; river: River; selected: boolean; onSelect: () => void }) {
  const t = useLT();
  const ref = useRef<HTMLElement>(null);
  const status = d.overview.rivers.find((r) => r.river_id === river.id);
  const alarm = d.overview.alarms.find((a) => a.river_id === river.id);
  const dets = d.detectors.filter((x) => x.river_id === river.id).sort((a, b) => a.distance_km - b.distance_km);
  const th = river.thresholds;
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, [selected]);
  if (!status || !alarm) return null;
  const r = status.rain;
  return (
    <article ref={ref} aria-labelledby={`lh-card-${river.id}`} className={clsx("min-w-0 rounded-xl border bg-surface p-4 shadow-card", selected ? "border-accent ring-2 ring-accent" : alarm.state === "normal" ? "border-line" : alarmStyle(alarm.state).ring)}>
      <header className="mb-3 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 id={`lh-card-${river.id}`} className="type-subheading text-fg">
            <button type="button" onClick={onSelect} aria-pressed={selected} className="text-start hover:underline focus-visible:outline-2 focus-visible:outline-accent">
              {river.display_name}
            </button>
          </h3>
          <p className="text-xs text-fg-muted">{t("sectorAndRain", { sector: river.sector, now: mm(r.intensity_mm_h) })}</p>
        </div>
        <AlarmBadge state={alarm.state} />
      </header>
      <div className="grid grid-cols-3 gap-3">
        <ThresholdBar label={t("rain1h")} value={r.r1h} watch={th.rain_1h_mm.watch} warning={th.rain_1h_mm.warning} />
        <ThresholdBar label={t("rain3h")} value={r.r3h} watch={th.rain_3h_mm.watch} warning={th.rain_3h_mm.warning} />
        <ThresholdBar label={t("rain24h")} value={r.r24h} watch={th.rain_24h_mm.watch} warning={th.rain_24h_mm.warning} />
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
        <dt className="text-fg-muted">{t("stormTotal")}</dt>
        <dd className="text-end tabular-nums text-fg">{r.event_hours ? t("stormValue", { mm: mm(r.event_mm), h: r.event_hours }) : t("noStorm")}</dd>
        <dt className="text-fg-muted">{t("antecedent7d")}</dt>
        <dd className="text-end tabular-nums text-fg">{t("valueMm", { v: mm(r.antecedent_7d) })}</dd>
        <dt className="text-fg-muted">{t("deposit")}</dt>
        <dd className="text-end tabular-nums text-fg" title={river.deposit.note || undefined}>
          {river.deposit.volume_m3 === null ? t("depositUnknown") : t("depositValue", { v: volume(river.deposit.volume_m3), source: t(`source_${river.deposit.source}`), when: river.deposit.as_of ? formatDateTime(river.deposit.as_of, { month: "short", year: "numeric" }) : "" })}
        </dd>
      </dl>
      <ul aria-label={t("detectorsOf", { river: river.display_name })} tabIndex={0} className="mt-3 flex max-h-40 flex-col gap-1 overflow-y-auto border-t border-line pt-2">
        {dets.length === 0 && <li className="text-xs text-fg-muted">{t("noDetectors")}</li>}
        {dets.map((x) => {
          const s = d.overview.detectors.find((y) => y.detector_id === x.id);
          return (
            <li key={x.id} className="flex items-center justify-between gap-2 text-xs">
              <span className="min-w-0 truncate text-fg">{x.display_name} <span className="text-fg-muted">· {t("kmShort", { km: x.distance_km })}</span></span>
              {s && <DetectorBadge state={s.state} />}
            </li>
          );
        })}
      </ul>
      <div className="mt-3 flex gap-4 text-sm">
        <Link to={`/lahar/rain?river=${river.id}`} className="text-link hover:underline">{t("navRain")}</Link>
        <Link to={`/lahar/flow?river=${river.id}`} className="text-link hover:underline">{t("navFlow")}</Link>
      </div>
    </article>
  );
}

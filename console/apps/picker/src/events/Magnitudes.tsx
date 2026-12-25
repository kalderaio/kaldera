/** Every magnitude of an event as chips, the preferred one first and marked. */
import clsx from "clsx";
import { formatNumber, useT } from "@openkaldera/app-sdk";
import type { CatalogEvent } from "../api";
import { pickerMessages } from "../messages";
import { orderedMagnitudes } from "../picker/suggestion";
import { originHistory, originNames } from "./eventModel";
import { formatMagnitude } from "../shared/util";

export function Magnitudes({ event, order, className }: { event: CatalogEvent; order?: string[]; className?: string }) {
  const t = useT(pickerMessages);
  const list = orderedMagnitudes(event, order);
  if (list.length < 2) return null;
  const names = originNames(originHistory(event));
  return (
    <ul aria-label={t("magnitudesTitle")} className={clsx("flex flex-wrap gap-1.5", className)}>
      {list.map((m) => (
        <li
          key={`${m.type}-${m.origin_id}-${m.evaluation_mode}`}
          title={[m.method, m.station_count ? t("magnitudeStations", { n: m.station_count }) : "", m.origin_id && names.get(m.origin_id) ? t("mbOnOrigin", { name: names.get(m.origin_id)! }) : ""].filter(Boolean).join(" · ") || undefined}
          className={clsx("inline-flex h-6 items-center gap-1 rounded-full border px-2 text-xs tabular-nums", m.preferred ? "border-accent/40 bg-accent-soft font-semibold text-accent" : "border-line bg-surface text-fg")}
        >
          <span>{m.type}</span>
          <span>{formatMagnitude(m.value)}</span>
          {m.uncertainty ? <span className="text-fg-muted">± {formatNumber(m.uncertainty, { maximumFractionDigits: 2 })}</span> : null}
          {m.origin_id && names.has(m.origin_id) && <span className="font-normal text-fg-muted">· {names.get(m.origin_id)}</span>}
          {m.preferred && <span className="font-normal">· {t("magnitudePreferred")}</span>}
        </li>
      ))}
    </ul>
  );
}

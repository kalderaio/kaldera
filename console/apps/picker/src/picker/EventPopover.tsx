/** An event's summary where its helicorder box was clicked, with Open (seismogram and form) and Details (catalogue). */
import { Link } from "react-router";
import { formatNumber, useLocale, useT } from "@openkaldera/app-sdk";
import { Button } from "@openkaldera/ui";
import { typeInfo, type CatalogEvent, type EventType } from "../api";
import { pickerMessages } from "../messages";
import { Popover } from "../shared/Popover";
import { formatDuration, formatMagnitude, localTime } from "../shared/util";

export function EventPopover({ event, at, types, timeZone, onOpen, onClose }: { event: CatalogEvent | null; at: { x: number; y: number } | null; types: EventType[]; timeZone: string; onOpen: (id: string) => void; onClose: () => void }) {
  const t = useT(pickerMessages);
  const locale = useLocale();
  if (!event || !at) return null;
  const info = typeInfo(types, event.type, locale);
  const time = localTime(event.time, timeZone, true);
  const phases = event.picks.filter((p) => p.phase === "P" || p.phase === "S");
  const rows: [string, string][] = [
    [t("durationS"), formatDuration(event.duration_s)],
    [t("eventMagnitude"), event.magnitude == null ? "–" : `${formatMagnitude(event.magnitude)} ${event.magnitude_type}`.trim()],
    [t("eventDepth"), event.origin ? `${formatNumber(event.origin.depth_km, { maximumFractionDigits: 1 })} km` : "–"],
    [t("eventPhases"), phases.length ? `${phases.filter((p) => p.phase === "P").length} P · ${phases.filter((p) => p.phase === "S").length} S` : "–"],
  ];
  return (
    <Popover open onClose={onClose} at={at} label={t("eventSummaryTitle", { type: event.type, time })} className="w-72">
      <div className="flex items-start gap-2.5 border-b border-line px-3 py-2.5">
        <span aria-hidden className="mt-1 size-3 shrink-0 rounded-sm" style={{ backgroundColor: info.color }} />
        <div className="min-w-0">
          <p className="text-sm font-semibold text-fg">
            {event.type} <span className="font-normal text-fg-muted">{info.name}</span>
          </p>
          <p className="font-mono text-xs tabular-nums text-fg-muted">{time}</p>
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 px-3 py-2.5 text-sm">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt className="text-xs text-fg-muted">{k}</dt>
            <dd className="tabular-nums text-fg">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="px-3 pb-2 text-xs text-fg-muted">
        {t(`status.${event.evaluation_status}` as "status.final")} · {event.evaluation_mode === "automatic" ? t("automatic") : t("manual")}
        {event.author ? ` · ${event.author}` : ""}
      </p>
      <div className="flex items-center gap-2 border-t border-line px-3 py-2">
        <Button size="sm" variant="primary" data-autofocus onClick={() => onOpen(event.id)}>{t("eventOpen")}</Button>
        <Link to={`events/${event.id}`} className="text-sm font-medium text-link underline-offset-2 hover:underline">{t("eventCatalogue")}</Link>
        <Button size="sm" variant="ghost" className="ms-auto" onClick={onClose}>{t("eventClose")}</Button>
      </div>
    </Popover>
  );
}

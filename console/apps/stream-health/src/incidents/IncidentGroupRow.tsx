/** One cause, one line; expanded, its incidents in a table that scrolls inside so the page does not grow. */
import { useId } from "react";
import clsx from "clsx";
import { ChevronRight } from "lucide-react";
import { formatDateTime, useT } from "@openkaldera/app-sdk";
import { ageSeconds, Button, shortDuration, StatusGlyph } from "@openkaldera/ui";
import { streamHealthMessages } from "../messages";
import { layerName } from "../shared/labels";
import { Resource } from "../shared/Resource";
import type { IncidentGroup } from "./group";

const MAX_CHIPS = 8;

export function IncidentGroupRow({ group, now, open, onToggle, streamIds, onInspect }: { group: IncidentGroup; now: number; open: boolean; onToggle: () => void; streamIds: Set<string>; onInspect: (sid: string) => void }) {
  const t = useT(streamHealthMessages);
  const panel = useId();
  const n = group.incidents.length;
  return (
    <li className="border-b border-line last:border-b-0">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panel}
        onClick={onToggle}
        className="grid w-full grid-cols-[auto_auto_minmax(0,1fr)_auto] items-center gap-x-[var(--d-gap-s)] gap-y-1 px-[var(--d-pad)] py-2.5 text-start hover:bg-surface-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent md:grid-cols-[auto_auto_minmax(0,1fr)_auto_auto]"
      >
        <ChevronRight aria-hidden className={clsx("size-4 text-fg-muted transition-transform", open && "rotate-90")} />
        <StatusGlyph status="stopped" />
        <span className="min-w-0">
          <span className="block truncate text-sm font-medium text-fg" title={group.reason}>{group.reason}</span>
          <span className="block truncate text-xs text-fg-muted">{layerName(group.layer)}</span>
        </span>
        <span className="flex flex-wrap justify-end gap-1 max-md:col-span-4 max-md:col-start-3 max-md:justify-start md:order-none" aria-label={t("stationsTouched", { count: group.stations.length })}>
          {group.stations.slice(0, MAX_CHIPS).map((s) => (
            <span key={s.station} className="inline-flex items-center gap-1 rounded-md border border-line bg-surface-2 px-1.5 font-mono text-xs leading-5 text-fg">
              {s.station}
              {s.count > 1 && <span className="text-fg-muted">×{s.count}</span>}
            </span>
          ))}
          {group.stations.length > MAX_CHIPS && <span className="text-xs leading-5 text-fg-muted">+{group.stations.length - MAX_CHIPS}</span>}
        </span>
        <span className="row-start-1 flex shrink-0 items-center gap-2 text-xs text-fg-muted max-md:col-start-4 md:col-start-5">
          <span className="whitespace-nowrap" title={formatDateTime(group.oldest)}>{t("openedAgo", { time: shortDuration(ageSeconds(group.oldest, now) ?? 0) })}</span>
          <span className="min-w-6 rounded-full bg-bad px-1.5 text-center font-bold leading-5 text-white">{n}</span>
        </span>
      </button>
      {open && (
        <div id={panel} className="max-h-80 overflow-y-auto border-t border-line bg-canvas/40">
          <table className="w-full text-sm">
            <caption className="sr-only">{t("groupTable", { reason: group.reason })}</caption>
            <thead className="sticky top-0 z-10 bg-surface text-xs text-fg-muted">
              <tr className="border-b border-line">
                <th scope="col" className="px-[var(--d-pad)] py-1.5 text-start font-medium">{t("incident")}</th>
                <th scope="col" className="px-[min(0.75rem,var(--d-pad))] py-1.5 text-start font-medium">{t("opened")}</th>
                <th scope="col" className="px-[min(0.75rem,var(--d-pad))] py-1.5 text-start font-medium max-lg:hidden">{t("evidence")}</th>
                <th scope="col" className="px-[min(0.75rem,var(--d-pad))] py-1.5 text-start font-medium max-md:hidden">{t("ownerCol")}</th>
                <th scope="col" className="px-[var(--d-pad)] py-1.5"><span className="sr-only">{t("inspect")}</span></th>
              </tr>
            </thead>
            <tbody>
              {group.incidents.map((inc) => (
                <tr key={inc.key} className="border-b border-line last:border-b-0">
                  <td className="px-[var(--d-pad)] py-1.5 font-mono text-xs text-fg"><Resource r={inc.root} /></td>
                  <td className="whitespace-nowrap px-[min(0.75rem,var(--d-pad))] py-1.5 text-xs text-fg-muted" title={formatDateTime(inc.opened_at)}>{t("ago", { time: shortDuration(ageSeconds(inc.opened_at, now) ?? 0) })}</td>
                  <td className="max-w-80 truncate px-[min(0.75rem,var(--d-pad))] py-1.5 text-xs text-fg-muted max-lg:hidden" title={inc.evidence.join("\n")}>
                    {inc.evidence[0] ?? "—"}
                    {inc.evidence.length > 1 && ` (+${inc.evidence.length - 1})`}
                  </td>
                  <td className="whitespace-nowrap px-[min(0.75rem,var(--d-pad))] py-1.5 text-xs text-fg-muted max-md:hidden">{inc.owner || t("noOwner")}</td>
                  <td className="px-[var(--d-pad)] py-1 text-end">
                    {streamIds.has(inc.root.id) && (
                      <Button size="sm" variant="ghost" onClick={() => onInspect(inc.root.id)} aria-label={t("inspectStream", { sid: inc.root.id })}>
                        {t("inspect")}
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </li>
  );
}

/** One page of the catalogue, newest first. The time is also a link, so the keyboard and "open in new tab" work. */
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { Check, Sparkles } from "lucide-react";
import { useLocale, useT } from "@openkaldera/app-sdk";
import { Table, Td, Th } from "@openkaldera/ui";
import { zoneLabel } from "@openkaldera/wavecharts";
import { typeInfo, type CatalogEvent, type EventType } from "../api";
import { pickerMessages } from "../messages";
import { formatDuration, formatEnergy, formatMagnitude, localTime } from "../shared/util";
import { percent } from "../picker/SuggestionCard";
import { suggestionState } from "../picker/suggestion";
import { StatusPill, TypePill } from "./pills";

export type Selection = { selected: Set<string>; toggle: (id: string) => void; setAll: (ids: string[], on: boolean) => void; clear: () => void };

/** Selected rows, emptied when `scope` changes (another catalogue). */
export function useSelection(scope: string): Selection {
  const [state, setState] = useState<{ scope: string; ids: Set<string> }>({ scope, ids: new Set() });
  const selected = state.scope === scope ? state.ids : new Set<string>();
  const update = (f: (ids: Set<string>) => void) =>
    setState((s) => {
      const ids = new Set(s.scope === scope ? s.ids : []);
      f(ids);
      return { scope, ids };
    });
  return {
    selected,
    toggle: (id) => update((ids) => void (ids.has(id) ? ids.delete(id) : ids.add(id))),
    setAll: (list, on) => update((ids) => list.forEach((id) => (on ? ids.add(id) : ids.delete(id)))),
    clear: () => setState({ scope, ids: new Set() }),
  };
}

export function EventsTable({ events, types, tz, selection }: { events: CatalogEvent[]; types: EventType[] | undefined; tz: string; selection?: Selection }) {
  const t = useT(pickerMessages);
  const locale = useLocale();
  const navigate = useNavigate();
  return (
    <div className="overflow-x-auto">
      <Table label={t("tableLabel")}>
        <thead>
          <tr>
            {selection && (
              <Th width="2.5rem">
                <input
                  type="checkbox"
                  aria-label={t("selectAll")}
                  className="size-4 accent-accent"
                  checked={events.length > 0 && events.every((e) => selection.selected.has(e.id))}
                  onChange={(ev) => selection.setAll(events.map((e) => e.id), ev.target.checked)}
                />
              </Th>
            )}
            <Th>{t("colTime", { zone: zoneLabel(tz) })}</Th>
            <Th>{t("colType")}</Th>
            <Th>{t("colSuggestion")}</Th>
            <Th align="right">{t("colDuration")}</Th>
            <Th align="right">{t("colMagnitude")}</Th>
            <Th align="right">{t("colEnergy")}</Th>
            <Th>{t("colStatus")}</Th>
            <Th>{t("colAuthor")}</Th>
          </tr>
        </thead>
        <tbody>
          {events.map((e) => {
            const info = typeInfo(types, e.type, locale);
            const time = localTime(e.time, tz);
            return (
              <tr
                key={e.id}
                onClick={(ev) => {
                  // The link handles its own click (and modified clicks open a tab); a text selection is not a click.
                  if ((ev.target as HTMLElement).closest("a, input") || window.getSelection()?.toString()) return;
                  navigate(e.id);
                }}
                className="cursor-pointer hover:bg-surface-2"
              >
                {selection && (
                  <Td>
                    <input type="checkbox" aria-label={t("selectEvent", { time })} className="size-4 accent-accent" checked={selection.selected.has(e.id)} onChange={() => selection.toggle(e.id)} />
                  </Td>
                )}
                <Td>
                  <Link to={e.id} aria-label={t("openEvent", { type: e.type, time })} className="font-mono text-xs tabular-nums text-link hover:underline">
                    {time}
                  </Link>
                </Td>
                <Td><TypePill code={e.type} color={info.color} title={info.name} /></Td>
                <Td><Suggestion e={e} types={types} locale={locale} /></Td>
                <Td align="right"><span className="tabular-nums">{formatDuration(e.duration_s)}</span></Td>
                <Td align="right">
                  <span className="tabular-nums">{formatMagnitude(e.magnitude)}</span>
                  {e.magnitude != null && e.magnitude_type && <span className="ms-1 text-xs text-fg-muted">{e.magnitude_type}</span>}
                </Td>
                <Td align="right"><span className="tabular-nums">{formatEnergy(e.energy_j)}</span></Td>
                <Td>
                  <span className="inline-flex items-center gap-1.5">
                    <StatusPill status={e.evaluation_status} />
                    {e.evaluation_mode === "automatic" && <span className="text-xs text-fg-muted">{t("automatic")}</span>}
                  </span>
                </Td>
                <Td><span className="text-xs text-fg-muted">{e.author}</span></Td>
              </tr>
            );
          })}
        </tbody>
      </Table>
    </div>
  );
}

function Suggestion({ e, types, locale }: { e: CatalogEvent; types: EventType[] | undefined; locale: string }) {
  const t = useT(pickerMessages);
  const c = e.classification;
  const state = suggestionState(e.type, c);
  if (!c || state === "none") return null;
  if (state === "matches") {
    const label = t("suggestionAgreesBadge", { pct: percent(c.confidence) });
    return (
      <span title={label} className="inline-flex text-ok">
        <Check aria-hidden className="size-4" />
        <span className="sr-only">{label}</span>
      </span>
    );
  }
  const info = typeInfo(types, c.suggested_type, locale);
  const label = t("suggestionBadge", { type: c.suggested_type, pct: percent(c.confidence) });
  return (
    <span title={label} className="inline-flex h-5 items-center gap-1 rounded-full border border-dashed px-1.5 text-xs font-semibold text-fg" style={{ borderColor: info.color }}>
      <Sparkles aria-hidden className="size-3 text-accent" />
      <span aria-hidden className="size-2 rounded-full" style={{ backgroundColor: info.color }} />
      <span aria-hidden>{c.suggested_type}</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

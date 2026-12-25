import { useMemo, useRef, useState, type RefObject } from "react";
import { useT } from "@openkaldera/app-sdk";
import { addAll, bandsOf, filterChannels, groupByStation, LIVE_MAX_STREAMS, verticals, type Channel, type ChannelFilter, type Component, type InstrumentGroup, type SavedView, type SelectionChange } from "@openkaldera/sdk";
import { Button, Drawer, inputClass } from "@openkaldera/ui";
import { liveMessages } from "./messages";
import { ChannelTree } from "./drawer/ChannelTree";
import { ChipGroup, FilterChip } from "./drawer/FilterChips";
import { SavedViews } from "./drawer/SavedViews";

function toggled<T>(set: Set<T>, v: T): Set<T> {
  const n = new Set(set);
  if (n.has(v)) n.delete(v);
  else n.add(v);
  return n;
}

export function ChannelDrawer({
  open,
  onClose,
  returnFocus,
  channels,
  sites,
  online,
  selected,
  onChange,
  minutes,
  codes,
  onLoadView,
}: {
  open: boolean;
  onClose: () => void;
  returnFocus: RefObject<HTMLElement | null>;
  channels: Channel[];
  sites: Map<string, string>;
  /** Streams that are arriving, when known; enables the "Online only" filter. */
  online: Set<string> | null;
  selected: string[];
  onChange: (sids: string[]) => void;
  minutes: number;
  /** The current selection as NET.STA.LOC.CHA codes, for saving a view. */
  codes: string[];
  onLoadView: (v: SavedView) => void;
}) {
  const t = useT(liveMessages);
  const search = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState<ChannelFilter>({ query: "", components: new Set(), bands: new Set(), groups: new Set<InstrumentGroup>(["seismic"]), online: null });
  const [onlineOnly, setOnlineOnly] = useState(false);
  const [refused, setRefused] = useState(0);
  const bands = useMemo(() => bandsOf(channels), [channels]);
  const shown = useMemo(() => filterChannels(channels, { ...filter, online: onlineOnly ? online : null }, sites), [channels, filter, onlineOnly, online, sites]);
  const groups = useMemo(() => groupByStation(shown), [shown]);

  const apply = (r: SelectionChange) => {
    onChange(r.selected);
    setRefused(r.refused);
  };

  return (
    <Drawer open={open} title={t("drawerTitle")} onClose={onClose} initialFocus={search} returnFocus={returnFocus}>
      <div className="flex flex-col gap-[var(--d-gap)] p-[var(--d-pad)]">
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="font-medium text-fg">{t("search")}</span>
          <input
            ref={search}
            type="search"
            className={inputClass}
            value={filter.query}
            placeholder={t("searchPlaceholder")}
            onChange={(e) => setFilter((f) => ({ ...f, query: e.target.value }))}
          />
        </label>

        <div role="group" aria-label={t("filters")} className="flex flex-col gap-2">
          <ChipGroup label={t("component")}>
            {(["Z", "N", "E", "other"] as Component[]).map((c) => (
              <FilterChip key={c} on={filter.components.has(c)} onClick={() => setFilter((f) => ({ ...f, components: toggled(f.components, c) }))}>
                {c === "other" ? t("componentOther") : c}
              </FilterChip>
            ))}
          </ChipGroup>
          {bands.length > 1 && (
            <ChipGroup label={t("band")}>
              {bands.map((b) => (
                <FilterChip key={b} on={filter.bands.has(b)} onClick={() => setFilter((f) => ({ ...f, bands: toggled(f.bands, b) }))}>
                  {b}
                </FilterChip>
              ))}
            </ChipGroup>
          )}
          <ChipGroup label={t("instrument")}>
            <FilterChip on={filter.groups.has("seismic")} onClick={() => setFilter((f) => ({ ...f, groups: toggled(f.groups, "seismic") }))}>
              {t("instrumentSeismic")}
            </FilterChip>
            <FilterChip on={filter.groups.has("other")} onClick={() => setFilter((f) => ({ ...f, groups: toggled(f.groups, "other") }))}>
              {t("instrumentOther")}
            </FilterChip>
            {online && (
              <FilterChip on={onlineOnly} onClick={() => setOnlineOnly((v) => !v)}>
                {t("onlineOnly")}
              </FilterChip>
            )}
          </ChipGroup>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={verticals(shown).length === 0} onClick={() => apply(addAll(selected, verticals(shown), LIVE_MAX_STREAMS))}>
            {t("allVerticalCount", { count: verticals(shown).length })}
          </Button>
          <Button size="sm" variant="ghost" disabled={selected.length === 0} onClick={() => apply({ selected: [], added: 0, refused: 0 })}>
            {t("clear")}
          </Button>
        </div>

        <div role="status" className="text-sm">
          <span className={selected.length >= LIVE_MAX_STREAMS ? "font-medium text-warn" : "text-fg"}>{t("count", { count: selected.length, max: LIVE_MAX_STREAMS })}</span>
          {refused > 0 && <span className="block text-warn">{t("capped", { count: refused, max: LIVE_MAX_STREAMS })}</span>}
        </div>

        <p className="text-xs text-fg-muted">{t("resultsStations", { channels: shown.length, stations: groups.length })}</p>
        {groups.length === 0 ? (
          <p className="text-sm text-fg-muted">{t("noMatches")} {t("noMatchesBody")}</p>
        ) : (
          <ChannelTree groups={groups} sites={sites} selected={selected} expandAll={filter.query.trim() !== ""} onApply={apply} />
        )}

        <SavedViews codes={codes} minutes={minutes} onLoad={onLoadView} />
      </div>
    </Drawer>
  );
}

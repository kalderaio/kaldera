/** The event catalogue: summary charts, then the list in numbered pages (a day of unrest holds hundreds of events). */
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { useDisplayZone, useLocale, useT } from "@openkaldera/app-sdk";
import { useChosenVolcano, VolcanoMissing } from "@openkaldera/registry";
import { Button, Card, CardHeader, EmptyState, ErrorState, Loading, PageHeader } from "@openkaldera/ui";
import { quakemlUrl, useAllEvents, useEvents, useEventStream, useEventTypes, useSeismicity, useVolcanoes } from "../api";
import { suggestionDiffers } from "../picker/suggestion";
import { pickerMessages } from "../messages";
import { PAGE_SIZES, Pager } from "../shared/Pager";
import { rangeLabel } from "../shared/range/DateRangePicker";
import { binFor, type Preset } from "../shared/range/range";
import { useDateRange } from "../shared/range/useDateRange";
import { EventsFilters } from "./EventsFilters";
import { EventsSummary } from "./EventsSummary";
import { EventsTable, useSelection } from "./EventsTable";
import { CatalogueSwitcher } from "../catalogues/CatalogueSwitcher";
import { CopyToDialog } from "../catalogues/CopyToDialog";
import { volcanoesOf } from "../catalogues/current";
import { useCurrentCatalogue } from "../catalogues/useCurrentCatalogue";
import { QuakemlButton } from "./QuakemlButton";


const PRESETS: Preset[] = [
  { id: "24h", days: 1, label: "range24h" },
  { id: "7d", days: 7, label: "range7d" },
  { id: "30d", days: 30, label: "range30d" },
  { id: "90d", days: 90, label: "range90d" },
  { id: "365d", days: 365, label: "range365d" },
];
/** The longest range: a year of day bins for the charts; the list is paged, so its length does not matter. */
const MAX_DAYS = 366;
const SIZE_KEY = "kal.picker.events.pageSize";

export function EventsPage() {
  const t = useT(pickerMessages);
  const locale = useLocale();
  const [params, setParams] = useSearchParams();
  const volcanoes = useVolcanoes();
  const types = useEventTypes();
  const current = useCurrentCatalogue();
  const catalogue = current.id;
  const covered = volcanoesOf(volcanoes.data, current.catalogue);
  const { volcano, missing } = useChosenVolcano(covered);
  const [copyOpen, setCopyOpen] = useState(false);
  const tz = useDisplayZone(volcano?.timezone);
  const { range, setPreset, setCustom } = useDateRange({ presets: PRESETS, defaultId: "7d", maxDays: MAX_DAYS, tz });
  const typeFilter = (params.get("type") ?? "").split(",").filter(Boolean);
  const status = params.get("status") ?? "";
  const mode = params.get("mode") ?? "";
  const [size, setSizeState] = useState(() => {
    const s = Number(localStorage.getItem(SIZE_KEY));
    return (PAGE_SIZES as readonly number[]).includes(s) ? s : 50;
  });
  const page = Math.max(1, Number(params.get("page")) || 1);
  const { start, end } = range;
  const filters = { catalogue, types: typeFilter, statuses: status ? [status] : [], mode: mode || undefined };
  // The service has no filter on suggestions: the range is read whole and filtered and paged here.
  const differs = params.get("suggestion") === "differs";

  const paged = useEvents(volcano && !differs ? { volcano: volcano.id, start, end, ...filters, limit: size, offset: (page - 1) * size, total: true } : null);
  const whole = useAllEvents(volcano && differs ? { volcano: volcano.id, start, end, ...filters } : null);
  const matching = useMemo(() => (whole.data?.events ?? []).filter((e) => !e.deleted_at && suggestionDiffers(e)), [whole.data]);
  const list = differs
    ? { ...whole, data: whole.data ? { events: matching.slice((page - 1) * size, page * size), total: matching.length } : undefined }
    : paged;
  const summary = useSeismicity(volcano ? { volcano: volcano.id, start, end, bin: binFor(range), ...filters } : null);
  useEventStream(volcano?.id ?? null, undefined, catalogue);
  const selection = useSelection(catalogue);
  const selected = selection.selected;

  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    if (k !== "page") next.delete("page"); // a new filter starts at the first page
    setParams(next, { replace: true });
  };
  const toggleType = (code: string) => {
    const s = new Set(typeFilter);
    if (s.has(code)) s.delete(code);
    else s.add(code);
    set("type", [...s].join(","));
  };
  const setSize = (s: number) => {
    localStorage.setItem(SIZE_KEY, String(s));
    setSizeState(s);
    set("page", "");
  };

  if (volcanoes.isPending) return <Loading label={t("loading")} />;
  if (volcanoes.isError) return <ErrorState error={volcanoes.error} onRetry={() => volcanoes.refetch()} />;
  if (missing) return <VolcanoMissing volcano={missing} app={t("appName")} reason={(name) => t("notCovered", { catalogue: current.catalogue?.display_name || catalogue, volcano: name })} headingLevel={1} action={<CatalogueSwitcher current={current} />} />;
  if (!volcano) return <EmptyState headingLevel={1} title={t("noVolcano")} description={t("noVolcanoBody")} />;

  const rangeText = rangeLabel(range, locale, (k, v) => t(k as "rangeLast", v as { label: string }));
  const events = (list.data?.events ?? []).filter((e) => !e.deleted_at);
  const total = list.data?.total ?? null;

  return (
    <>
      <PageHeader
        title={t("eventsTitle")}
        description={t("eventsDescription", { volcano: volcano.display_name })}
        actions={
          <>
            <CatalogueSwitcher current={current} />
            <QuakemlButton
              url={quakemlUrl({ volcano: volcano.id, start, end, ...filters, limit: 5000 })}
              filename={`${volcano.id}-events-${new Date(start).toISOString().slice(0, 10)}_${new Date(end).toISOString().slice(0, 10)}.quakeml.xml`}
            />
          </>
        }
      />

      <EventsFilters
        range={range}
        presets={PRESETS}
        maxDays={MAX_DAYS}
        tz={tz}
        onPreset={setPreset}
        onCustom={setCustom}
        status={status}
        mode={mode}
        types={types.data ?? []}
        typeFilter={typeFilter}
        set={set}
        toggleType={toggleType}
        differs={differs}
      />

      {summary.isError ? (
        <ErrorState error={summary.error} onRetry={() => summary.refetch()} />
      ) : summary.data ? (
        <EventsSummary data={summary.data} total={total} rangeText={rangeText} types={types.data} tz={tz} />
      ) : (
        <Loading label={t("loading")} />
      )}

      <Card>
        <CardHeader
          actions={
            selected.size > 0 ? (
              <>
                <span className="text-sm text-fg-muted">{t("selectedCount", { count: selected.size })}</span>
                <Button size="sm" variant="ghost" onClick={selection.clear}>{t("clearSelection")}</Button>
                <Button size="sm" variant="primary" onClick={() => setCopyOpen(true)}>{t("copyToCatalogueSelected", { count: selected.size })}</Button>
              </>
            ) : undefined
          }
          title={t("eventsCount", { count: total ?? events.length })}
          description={differs && whole.data ? [t("suggestionFilterNote", { shown: matching.length, total: whole.data.events.length }), whole.data.truncated ? t("suggestionFilterTruncated", { n: whole.data.events.length }) : ""].filter(Boolean).join(" ") : undefined}
        />
        {list.isError ? (
          <ErrorState error={list.error} onRetry={() => list.refetch()} />
        ) : list.isPending ? (
          <Loading label={t("loading")} />
        ) : total === 0 ? (
          <EmptyState title={t("noEvents")} description={t("noEventsBody")} />
        ) : (
          <>
            <EventsTable events={events} types={types.data} tz={tz} selection={selection} />
            <Pager page={page} size={size} total={total ?? events.length} onPage={(p) => set("page", p > 1 ? String(p) : "")} onSize={setSize} />
          </>
        )}
      </Card>
      <CopyToDialog open={copyOpen} onClose={() => setCopyOpen(false)} events={[...selected]} from={catalogue} onDone={selection.clear} />
    </>
  );
}

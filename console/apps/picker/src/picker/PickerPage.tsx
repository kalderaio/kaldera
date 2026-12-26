/**
 * The picker workspace: helicorder → selection window → seismogram → event form. The charts hold
 * the interaction state; this page wires their results to the form and the catalogue.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { formatDateTime, setZoneChoice, snapshotCanvases, useAssistantContext, useAssistantSnapshot, useDisplayZone, useLocale, useT, useZoneChoice } from "@openkaldera/app-sdk";
import { useChosenVolcano, useRecordVolcano, VolcanoMissing } from "@openkaldera/registry";
import { ApiError, useStreams } from "@openkaldera/sdk";
import { EmptyState, ErrorState, Loading } from "@openkaldera/ui";
import type { Helicorder, PickWindow, Seismogram } from "@openkaldera/wavecharts";
import { useQueryClient } from "@tanstack/react-query";
import { applyChange, fetchEvent, typeInfo, useEventTypes, useStationPositions, useVolcanoes, waveClient, type CatalogEvent, type Pick } from "../api";
import { pickerMessages } from "../messages";
import { FILTERS } from "../shared/util";
import { CatalogueSwitcher } from "../catalogues/CatalogueSwitcher";
import { volcanoesOf } from "../catalogues/current";
import { useCurrentCatalogue } from "../catalogues/useCurrentCatalogue";
import { pickerContext } from "./assistantContext";
import { ChannelDrawer } from "./ChannelDrawer";
import { Dock } from "./dock/Dock";
import { drumEndFor, jumpWindow, pickerFocus } from "./dock/state";
import { useDock } from "./dock/useDock";
import { fiSourceOf } from "./dock/panels/WorkbenchPanel";
import { draftReadOnly, EventPanel, type Draft } from "./EventPanel";
import { EventPopover } from "./EventPopover";
import { HelicorderPane } from "./HelicorderPane";
import { PickerDialogs } from "./PickerDialogs";
import { SeismogramPane } from "./SeismogramPane";
import { suggestionState } from "./suggestion";
import { useAcceptShortcut } from "./useAcceptShortcut";
import { useChannels, usePickerSettings } from "./settings";
import { Splitter } from "./Splitter";
import { AlertsIndicator } from "./statusbar/AlertsIndicator";
import { StatusBar } from "./statusbar/StatusBar";
import { ZoneSwitcher } from "./statusbar/ZoneSwitcher";
import { useCatalogueSync } from "./useCatalogueSync";
import { takePick } from "./unassociated";
import { UnassociatedButton, UnassociatedPopover, useUnassociated } from "./UnassociatedPicks";
import { useAmplitudePreview, useDraft, useEventFi } from "./useDraft";
import { useHelicorder } from "./useHelicorder";
import { useSeismogram } from "./useSeismogram";
import { useViewportFit } from "./useViewportFit";
import { usePageKey } from "./usePageKey";
import { useRotation } from "./useRotation";
import { zoneOptions } from "./zone";
import { linkedTypeFor, parsePickerLink } from "./deepLink";

export function PickerPage() {
  const t = useT(pickerMessages);
  const locale = useLocale();
  const qc = useQueryClient();
  const volcanoes = useVolcanoes();
  const streams = useStreams();
  const types = useEventTypes();
  const [params, setParams] = useSearchParams();
  const link = useMemo(() => parsePickerLink(params), [params]);
  const current = useCurrentCatalogue();
  const rights = { write: current.rights.pick, review: current.rights.review };
  const covered = volcanoesOf(volcanoes.data, current.catalogue);
  const { volcano, missing } = useChosenVolcano(covered);
  const client = waveClient();

  const { settings, setSettings, settingsRef } = usePickerSettings();
  const zoneChoice = useZoneChoice();
  const zones = zoneOptions(volcano?.timezone ?? null);
  const zone = zones.find((z) => z.choice === zoneChoice)!;
  const tz = useDisplayZone(volcano?.timezone);
  const { channels, heliChannel, seisSids, tracks } = useChannels(streams.data, settings, volcano, setSettings);

  const [heli, setHeli] = useState<Helicorder | null>(null);
  const [seis, setSeis] = useState<Seismogram | null>(null);
  const seisRef = useRef<Seismogram | null>(null);
  seisRef.current = seis;
  const [heliRange, setHeliRange] = useState<{ first: number; last: number } | null>(null);
  const [selection, setSelection] = useState<PickWindow | null>(null);
  const [spec, setSpec] = useState(() => parsePickerLink(params).spec ?? false);
  const [showTrace, setShowTrace] = useState(true);
  const [dataError, setDataError] = useState<string | null>(null);
  const [channelsOpen, setChannelsOpen] = useState(false);
  const [summary, setSummary] = useState<{ id: string; x: number; y: number } | null>(null);
  const [panelCollapsed, setPanelCollapsed] = useState(false);
  const [rootEl, setRootEl] = useState<HTMLDivElement | null>(null);
  const splitRef = useRef<HTMLDivElement>(null);
  const workRef = useRef<HTMLDivElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  const fitHeight = useViewportFit(rootEl);
  // Chart events reach the catalogue sync through a ref: it is created after the charts' hooks.
  const select = useRef<(id: string) => void>(() => {});

  const ds = useDraft({ volcano, catalogue: current.id, tracks, seisRef, setSettings, typeMissing: t("eventType") });
  // A linked event can be another volcano's: the page follows it, so that a correction is saved where it belongs.
  useRecordVolcano(ds.draft?.server?.volcano);
  const { live, viewEnd } = useHelicorder(heli, heliChannel, settings, {
    rows: setHeliRange,
    select: (w) => {
      setSelection(w);
      seisRef.current?.setWindow(w.start, w.end);
    },
    eventClick: (e) => setSummary(e.id ? e : null),
    error: setDataError,
  });
  const positions = useStationPositions();
  const available = useMemo(() => channels.map((c) => c.sid), [channels]);
  const rot = useRotation({ enabled: settings.rotateZrt, tracks, available, event: ds.draft?.server ?? null, volcano, positions: positions.data ?? [], picks: ds.draft?.picks ?? [], client });
  usePageKey("t", rot.pairs > 0, () => setSettings({ rotateZrt: !settingsRef.current.rotateZrt }));
  const sg = useSeismogram(seis, { tracks: rot.tracks, settings, settingsRef, spec, showTrace, draft: ds, cursorRef, onError: setDataError, onEventClick: (id) => select.current(id) });
  const preview = useAmplitudePreview(ds.draft, tracks, client, sg.loading);
  const fiSource = fiSourceOf(volcano);
  const fiBands = fiSource.kind === "bands" ? fiSource.bands : null;
  const fiRows = useEventFi(ds.draft, tracks, client, sg.loading, fiBands);
  const sync = useCatalogueSync({ volcano, catalogue: current.id, heli, seis, heliRange, selection, setSelection, types: types.data, locale, draft: ds, tracks, settingsRef, eventParam: link.event, windowParam: link.window });
  select.current = sync.selectEvent;

  const draftLocked = ds.draft ? draftReadOnly(ds.draft, rights) : !rights.write;
  const takeUnassociated = (pick: Pick) => {
    if (!ds.draftRef.current || draftLocked) return;
    const next = takePick(ds.picksRef.current, pick, rot.tracks);
    if (!next) return;
    ds.picksRef.current = next;
    seis?.setPicks(next);
    ds.setSavedAt(null);
    ds.setDraft((d) => (d ? { ...d, picks: next, pulled: [...(d.pulled ?? []).filter((x) => x.id !== pick.id), pick] } : d));
  };
  const unassoc = useUnassociated({ seis, volcano: volcano?.id ?? null, catalogue: current.id, window: selection, tracks: rot.tracks, draftPicks: ds.draft?.picks ?? [], take: takeUnassociated });
  const unassocAnchor = useRef<HTMLButtonElement>(null);

  const suggested = ds.draft?.server?.classification?.suggested_type ?? null;
  const canAccept = !!ds.draft && !!suggested && suggestionState(ds.draft.type, ds.draft.server?.classification) === "differs" && !draftReadOnly(ds.draft, rights);
  const acceptSuggestion = () => {
    if (!suggested) return;
    ds.setSavedAt(null);
    ds.setDraft((d) => (d ? { ...d, type: suggested } : d));
  };
  useAcceptShortcut(canAccept, acceptSuggestion);

  // A deep link's channels replace the seismogram's tracks once; its type is preselected, never saved.
  const linkedChannels = useRef(false);
  useEffect(() => {
    if (linkedChannels.current || !link.channels || !streams.data || volcanoes.isPending) return;
    linkedChannels.current = true;
    const known = link.channels.filter((sid) => channels.some((c) => c.sid === sid));
    if (known.length) setSettings({ seisSids: known });
  }, [link.channels, streams.data, volcanoes.isPending, channels, setSettings]);
  const [linkedType, setLinkedType] = useState<{ type: string; draft: string | null } | null>(null);
  const toPreselect = linkedTypeFor(link, ds.draft, types.data, ds.draft ? draftReadOnly(ds.draft, rights) : true);
  useEffect(() => {
    if (!toPreselect) return;
    ds.setSavedAt(null);
    ds.setDraft((d) => (d ? { ...d, type: toPreselect } : d));
    setLinkedType({ type: toPreselect, draft: ds.draft?.id ?? null });
    setParams((p) => {
      const next = new URLSearchParams(p);
      next.delete("type");
      return next;
    }, { replace: true });
  }, [toPreselect]); // eslint-disable-line react-hooks/exhaustive-deps
  const linkedNotice = linkedType && ds.draft && (ds.draft.id ?? null) === linkedType.draft && ds.draft.type === linkedType.type && !ds.savedAt ? linkedType.type : null;

  const dock = useDock(settings, setSettings);
  const stations = useMemo(() => [...new Set(seisSids.map((sid) => channels.find((c) => c.sid === sid)?.station).filter((s): s is string => !!s))], [seisSids, channels]);
  /** Moves the drum (when the window is off it) and the seismogram to a window. */
  const showWindow = (w: PickWindow) => {
    const end = drumEndFor(w, heliRange, settings.durationH * 3600_000, Date.now());
    if (end !== undefined) heli?.setOptions({ end });
    setSelection(w);
    heli?.setSelection(w);
    seis?.setWindow(w.start, w.end);
  };
  const openEvent = (e: CatalogEvent) => {
    qc.setQueryData(["events", "one", e.id], e);
    const start = Date.parse(e.time);
    const end = start + e.duration_s * 1000;
    const pad = Math.max(30_000, (end - start) * 0.6);
    if (!selection || start < selection.start || end > selection.end) showWindow({ start: start - pad, end: end + pad });
    sync.selectEvent(e.id);
  };

  // A time zone change makes new charts: give them back the window, the event being edited and the scrolled drum.
  const restore = useRef({ selection, viewEnd, draft: ds.draft });
  restore.current = { selection, viewEnd, draft: ds.draft };
  useEffect(() => {
    const r = restore.current;
    if (!heli) return;
    if (r.selection) heli.setSelection(r.selection);
    if (r.viewEnd !== null) heli.setOptions({ end: r.viewEnd });
  }, [heli]);
  useEffect(() => {
    const r = restore.current;
    if (!seis || !r.selection) return;
    seis.setWindow(r.selection.start, r.selection.end);
    if (r.draft) {
      seis.setPicks(ds.picksRef.current);
      seis.setPickWindow({ start: r.draft.start, end: r.draft.end });
      seis.setMode("pick");
    }
  }, [seis]); // eslint-disable-line react-hooks/exhaustive-deps

  // A new pick opens the form again.
  const hadDraft = useRef(false);
  if (!!ds.draft !== hadDraft.current) {
    if (ds.draft && panelCollapsed) setPanelCollapsed(false);
    hadDraft.current = !!ds.draft;
  }

  useAssistantContext(
    pickerContext({
      volcano,
      catalogue: current.id,
      event: ds.draft?.id ?? null,
      eventLabel: ds.draft?.id ? formatDateTime(ds.draft.start, { timeStyle: "medium", timeZone: tz }) : undefined,
      window: selection,
      channels: seisSids,
      filter: settings.seisFilter,
      spectrogram: spec,
    }),
  );

  // The seismogram and spectrogram as the analyst sees them, when they ask to include the view.
  const snapshot = useCallback(async () => {
    const view = splitRef.current?.querySelector<HTMLElement>("[data-assistant-view]");
    return view ? snapshotCanvases(view) : null;
  }, []);
  useAssistantSnapshot(volcano ? snapshot : null);

  if (streams.isPending || volcanoes.isPending) return <Loading label={t("loading")} />;
  if (streams.isError) return <ErrorState error={streams.error} onRetry={() => streams.refetch()} />;
  if (missing) return <VolcanoMissing volcano={missing} app={t("appName")} reason={(name) => t("notCovered", { catalogue: current.catalogue?.display_name || current.id, volcano: name })} headingLevel={1} action={<CatalogueSwitcher current={current} />} />;
  if (!heliChannel) return <EmptyState headingLevel={1} title={t("noStreams")} description={t("noStreamsBody")} />;

  const eventsDown = volcanoes.isError || sync.eventsQuery.isError;
  const noVolcano = volcanoes.isSuccess && !volcano;
  const filterOptions = FILTERS.map((f) => ({ value: f.value, label: f.label === "filterNone" ? t("filterNone") : f.label }));
  const panelProps = {
    draft: ds.draft,
    types: types.data ?? [],
    timeZone: tz,
    tracks,
    preview,
    rights,
    saving: ds.saving,
    error: ds.saveError,
    savedAt: ds.savedAt,
    onChange: (patch: Partial<Draft>) => {
      ds.setSavedAt(null);
      ds.setDraft((d) => (d ? { ...d, ...patch } : d));
    },
    onRemovePick: (id: string) => {
      const p = ds.picksRef.current.filter((x) => x.id !== id);
      ds.picksRef.current = p;
      seis?.setPicks(p);
      ds.setDraft((d) => (d ? { ...d, picks: p } : d));
    },
    onSave: () => void ds.save(),
    onDelete: () => ds.setConfirmDelete(true),
    onClear: ds.clearDraft,
    onAcceptSuggestion: acceptSuggestion,
    magnitudeOrder: volcano?.magnitude?.order,
    fi: { rows: fiRows, bands: fiBands },
    onAnalyse: () => dock.setOpen("workbench"),
  };
  const formLabel = ds.draft?.id ? t("editEvent") : t("newEvent");

  return (
    <div ref={setRootEl} className="flex flex-col gap-2 lg:min-h-[520px] lg:gap-0" style={fitHeight ? { height: fitHeight } : undefined}>
      <h1 className="sr-only">{t("pickerTitle")} · {volcano?.display_name}</h1>
      {(eventsDown || noVolcano || dataError) && (
        <div className="flex flex-col gap-2 lg:p-2">
          {(eventsDown || noVolcano) && (
            <p role="status" className="rounded-lg border border-warn/30 bg-warn-soft px-3 py-2 text-sm text-warn">
              <strong className="font-semibold">{noVolcano ? t("noVolcano") : t("eventsUnavailable")}.</strong> {noVolcano ? t("noVolcanoBody") : t("eventsUnavailableBody")}
            </p>
          )}
          {dataError && <ErrorState error={new ApiError(0, dataError)} />}
        </div>
      )}
      {linkedNotice && (
        <p role="status" className="mx-2 mb-1 rounded-md border border-accent/30 bg-accent-soft px-2 py-1 text-xs text-fg">
          {t("assistantTypePreselected", { type: typeInfo(types.data, linkedNotice, locale).name || linkedNotice })}
        </p>
      )}

      {/* The charts take everything below: helicorder | splitter | seismogram, then the side panel and its rail. */}
      <div ref={workRef} className="relative flex min-h-0 flex-1 flex-col gap-3 max-lg:pe-14 lg:flex-row lg:gap-0">
        <div
          ref={splitRef}
          className="relative flex min-h-0 flex-1 flex-col gap-3 lg:grid lg:min-w-0 lg:gap-0"
          style={{ gridTemplateColumns: `minmax(0,${settings.splitPct}fr) 9px minmax(0,${100 - settings.splitPct}fr)` }}
        >
          <HelicorderPane client={client} timeZone={tz} heli={heli} onReady={setHeli} channel={heliChannel} channels={channels} settings={settings} setSettings={setSettings} filterOptions={filterOptions}
            live={live}
            viewEnd={viewEnd}
            overlay={
              <EventPopover
                event={summary ? (sync.events.find((e) => e.id === summary.id) ?? null) : null}
                at={summary}
                types={types.data ?? []}
                timeZone={tz}
                onClose={() => setSummary(null)}
                onOpen={(id) => {
                  setSummary(null);
                  sync.selectEvent(id);
                }}
              />
            }
          />
          <Splitter pct={settings.splitPct} container={splitRef} label={t("splitter")} onCommit={(pct) => setSettings({ splitPct: pct })} />
          <SeismogramPane
            client={client}
            timeZone={tz}
            seis={seis}
            onReady={setSeis}
            trackCount={tracks.length}
            settings={settings}
            setSettings={setSettings}
            filterOptions={filterOptions}
            mode={sg.mode}
            spec={spec}
            setSpec={setSpec}
            showTrace={showTrace}
            setShowTrace={setShowTrace}
            hasSelection={!!selection}
            loading={sg.loading}
            onChannels={() => setChannelsOpen(true)}
            rotation={{ on: settings.rotateZrt, pairs: rot.pairs, missing: rot.missing, basis: rot.basis, toggle: () => setSettings({ rotateZrt: !settings.rotateZrt }) }}
            tools={<UnassociatedButton u={unassoc} anchor={unassocAnchor} />}
            overlay={<UnassociatedPopover u={unassoc} anchor={unassocAnchor} tracks={rot.tracks} timeZone={tz} canTake={!!ds.draft && !draftLocked} takeReason={!ds.draft ? t("unNeedEvent") : t("unReadOnly")} onTake={takeUnassociated} />}
            form={ds.draft && !panelCollapsed ? <EventPanel docked onCollapse={() => setPanelCollapsed(true)} {...panelProps} /> : null}
            reopenForm={ds.draft && panelCollapsed ? { label: formLabel, open: () => setPanelCollapsed(false) } : null}
          />
          {/* Below the large breakpoint the form follows the charts. */}
          <div className="lg:hidden">
            <EventPanel {...panelProps} />
          </div>
        </div>
        <Dock
          open={dock.open}
          onToggle={dock.toggle}
          onClose={() => dock.setOpen(null)}
          width={settings.dockWidth}
          onWidth={(px) => setSettings({ dockWidth: px })}
          workspace={workRef}
          ctx={{
            volcano,
            catalogue: current.id,
            timeZone: tz,
            types: types.data ?? [],
            focus: pickerFocus(selection, ds.draft),
            follow: settings.dockFollow,
            openEventId: ds.draft?.id ?? null,
            stations,
            tracks,
            client,
            jumpTo: (t) => showWindow(jumpWindow(t, settings.selectionMin)),
            openEvent,
            settings,
            setSettings,
            window: ds.draft ? { start: ds.draft.start, end: ds.draft.end } : null,
            picks: ds.draft?.picks ?? [],
            event: ds.draft?.server ?? null,
            readOnly: ds.draft ? draftReadOnly(ds.draft, rights) : !rights.write,
            editPicks: (f) => {
              const p = f(ds.picksRef.current);
              ds.picksRef.current = p;
              seis?.setPicks(p);
              ds.setSavedAt(null);
              ds.setDraft((d) => (d ? { ...d, picks: p } : d));
            },
            placePick: (sid, phase, time) => {
              const track = rot.tracks.find((tr) => tr.sid === sid || tr.pickSid === sid);
              if (track) seis?.placePhase(phase, { time, trackId: track.id });
            },
            onEventChanged: (e) => {
              applyChange(qc, "measure", e);
              ds.setDraft((d) => (d && d.id === e.id ? { ...d, server: e } : d));
            },
            openEventById: (id) => void fetchEvent(qc, id).then(openEvent).catch(() => {}),
            available,
          }}
        />
      </div>

      <StatusBar hint={sg.mode === "pick" ? t("pickHint") : selection ? t("panHint") : t("selectHint")} cursorRef={cursorRef}>
        <CatalogueSwitcher current={current} placement="above" />
        <AlertsIndicator volcano={volcano?.id ?? null} href="alerts" />
        <ZoneSwitcher current={zone} options={zones} onChange={setZoneChoice} />
      </StatusBar>

      <ChannelDrawer open={channelsOpen} onClose={() => setChannelsOpen(false)} channels={channels} selected={seisSids} onChange={(sids) => setSettings({ seisSids: sids })} />
      <PickerDialogs
        confirmDelete={ds.confirmDelete}
        closeDelete={() => ds.setConfirmDelete(false)}
        onDelete={() => void ds.remove()}
        conflict={ds.conflict}
        closeConflict={() => ds.setConflict(null)}
        onLoadTheirs={({ current: c }) => {
          ds.setConflict(null);
          applyChange(qc, "update", c);
          sync.selectEvent(c.id);
          ds.setDraft((d) => (d ? { ...d, server: c, version: c.version, type: c.type, status: c.evaluation_status, certainty: c.certainty, note: c.note, firstStation: c.first_station, start: Date.parse(c.time), end: Date.parse(c.time) + c.duration_s * 1000 } : d));
        }}
        onOverwrite={({ current }) => {
          ds.setConflict(null);
          void ds.save(current.version);
        }}
      />
    </div>
  );
}

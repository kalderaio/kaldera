/**
 * Keeps the charts and the catalogue in step: the helicorder span's events (live), opening an event, and on load
 * the event in ?event=<id>, else the window in ?start=&end=, the window last looked at or the newest.
 */
import { useEffect, useMemo, useRef, type MutableRefObject } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { EventSpan, Helicorder, PhasePick, PickWindow, Polarity, Seismogram, SeismoTrack } from "@openkaldera/wavecharts";
import { fetchEvent, typeInfo, useEvents, useEventStream, type CatalogEvent, type EventType, type Volcano } from "../api";
import type { PickerSettings } from "../shared/util";
import { paddedWindow } from "./deepLink";
import { loadLastWindow, saveLastWindow } from "./settings";
import type { DraftState } from "./useDraft";

export function useCatalogueSync(o: {
  volcano: Volcano | null;
  catalogue: string;
  heli: Helicorder | null;
  seis: Seismogram | null;
  heliRange: { first: number; last: number } | null;
  selection: PickWindow | null;
  setSelection: (w: PickWindow) => void;
  types: EventType[] | undefined;
  locale: string;
  draft: DraftState;
  tracks: SeismoTrack[];
  settingsRef: MutableRefObject<PickerSettings>;
  eventParam: string | null;
  /** A linked window (?start=&end=) shown on load when no event is linked. */
  windowParam?: PickWindow | null;
}) {
  const qc = useQueryClient();
  const { volcano, heli, seis, heliRange, selection, draft: ds } = o;
  const draft = ds.draft;

  const eventsQuery = useEvents(volcano && heliRange ? { volcano: volcano.id, catalogue: o.catalogue, start: heliRange.first - 10 * 60_000, end: heliRange.last } : null);
  const events = useMemo(() => (eventsQuery.data?.events ?? []).filter((e) => !e.deleted_at), [eventsQuery.data]);

  useEventStream(volcano?.id ?? null, (action, e) => {
    const d = ds.draftRef.current;
    if (d?.id !== e.id) return;
    if (action === "delete") ds.clearDraft();
    // The magnitude application's measurements (and anyone's edit) refresh what the panel shows; the analyst's
    // unsaved fields stay, and a conflicting save is caught by the version check.
    else ds.setDraft((x) => (x && x.id === e.id ? { ...x, server: e, version: action === "measure" ? e.version : x.version } : x));
  }, o.catalogue);

  const spans: EventSpan[] = useMemo(() => {
    const out = events.map((e) => {
      const start = Date.parse(e.time);
      return { id: e.id, start, end: start + e.duration_s * 1000, color: typeInfo(o.types, e.type, o.locale).color, label: e.type, selected: e.id === draft?.id };
    });
    if (draft && !draft.id) {
      out.push({ id: "", start: draft.start, end: draft.end, color: draft.type ? typeInfo(o.types, draft.type, o.locale).color : "#3b5bdb", label: draft.type || "new", selected: true });
    }
    return out;
  }, [events, o.types, o.locale, draft]);

  useEffect(() => {
    heli?.setEvents(spans);
    seis?.setEvents(spans.filter((s) => s.id && s.id !== draft?.id));
  }, [heli, seis, spans, draft?.id]);

  /** Opens an event: its window in the seismogram (if not already shown), its picks, and the form. */
  const selectEvent = (id: string) => {
    const e = events.find((x) => x.id === id) ?? (qc.getQueryData(["events", "one", id]) as CatalogEvent | undefined);
    if (!e || !seis) return;
    const start = Date.parse(e.time);
    const end = start + e.duration_s * 1000;
    const pad = Math.max(30_000, (end - start) * 0.6);
    if (!selection || start < selection.start || end > selection.end) {
      const w = { start: start - pad, end: end + pad };
      o.setSelection(w);
      heli?.setSelection(w);
      seis.setWindow(w.start, w.end);
    }
    const picks: PhasePick[] = e.picks
      .filter((p) => p.phase === "P" || p.phase === "S")
      .map((p) => ({ id: `${e.id}:${p.sid}:${p.phase}`, ref: p.id || undefined, trackId: p.sid, sid: p.sid, phase: p.phase as "P" | "S", time: Date.parse(p.time), polarity: polarityOf(p.polarity) }));
    ds.picksRef.current = picks;
    seis.setPicks(picks);
    seis.setPickWindow({ start, end });
    seis.setMode("pick");
    ds.setSavedAt(null);
    ds.setSaveError(null);
    ds.setDraft({ id: e.id, version: e.version, server: e, start, end, type: e.type, status: e.evaluation_status, certainty: e.certainty || "known", note: e.note, firstStation: e.first_station, picks });
  };
  const selectRef = useRef(selectEvent);
  selectRef.current = selectEvent;

  // Opened from the catalogue: load that event.
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (!seis || !o.eventParam || opened.current === o.eventParam || o.tracks.length === 0) return;
    opened.current = o.eventParam;
    fetchEvent(qc, o.eventParam).then(
      (e) => selectRef.current(e.id),
      () => {},
    );
  }, [seis, o.eventParam, qc, o.tracks.length]);

  // Otherwise the window last looked at (drawn from the chart cache at once) while it is still on the
  // helicorder, else the newest; the page never starts empty.
  const openedNewest = useRef(false);
  useEffect(() => {
    if (!heli || !seis || !heliRange || o.eventParam || selection || openedNewest.current || o.tracks.length === 0) return;
    openedNewest.current = true;
    const saved = loadLastWindow();
    const end = Date.now();
    const w = o.windowParam ? paddedWindow(o.windowParam) : saved && saved.end > heliRange.first && saved.start < end ? saved : { start: end - o.settingsRef.current.selectionMin * 60_000, end };
    o.setSelection(w);
    heli.setSelection(w);
    seis.setWindow(w.start, w.end);
  }, [heli, seis, heliRange, o.eventParam, selection, o.tracks.length]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (selection) saveLastWindow(selection);
  }, [selection]);

  return { eventsQuery, events, selectEvent: (id: string) => selectRef.current(id) };
}

/** A stored first motion as the seismogram marks it. */
export function polarityOf(v: string): Polarity | undefined {
  return v === "up" || v === "down" || v === "uncertain" ? v : undefined;
}

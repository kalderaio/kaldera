/**
 * Wires the seismogram to the draft and the page. The cursor readout is written to the DOM directly, so moving the
 * pointer never re-renders React.
 */
import { useEffect, useRef, useState, type MutableRefObject, type RefObject } from "react";
import type { Seismogram, SeismoMode, SeismoTrack } from "@openkaldera/wavecharts";
import type { PickerSettings } from "../shared/util";
import type { DraftState } from "./useDraft";

export function useSeismogram(
  seis: Seismogram | null,
  o: {
    tracks: SeismoTrack[];
    settings: PickerSettings;
    settingsRef: MutableRefObject<PickerSettings>;
    spec: boolean;
    showTrace: boolean;
    draft: DraftState;
    cursorRef: RefObject<HTMLDivElement | null>;
    onError: (e: string | null) => void;
    onEventClick: (id: string) => void;
  },
) {
  const [mode, setMode] = useState<SeismoMode>("pan");
  const [loading, setLoading] = useState(false);
  const ref = useRef(o);
  ref.current = o;

  useEffect(() => {
    if (!seis) return;
    const offs = [
      seis.events.on("pickWindow", (w) => {
        const { draft, settingsRef } = ref.current;
        draft.setSavedAt(null);
        draft.setDraft((d) => {
          if (!w) return d && d.id ? d : null;
          if (d) return { ...d, start: w.start, end: w.end };
          return {
            id: null,
            version: null,
            server: null,
            start: w.start,
            end: w.end,
            type: settingsRef.current.lastType ?? "",
            status: "confirmed",
            certainty: "known",
            note: "",
            firstStation: "",
            picks: draft.picksRef.current,
          };
        });
      }),
      seis.events.on("picks", (p) => {
        const { draft } = ref.current;
        draft.picksRef.current = p;
        draft.setSavedAt(null);
        draft.setDraft((d) => (d ? { ...d, picks: p } : d));
      }),
      seis.events.on("mode", setMode),
      seis.events.on("loading", setLoading),
      seis.events.on("error", (e) => ref.current.onError(e)),
      seis.events.on("eventClick", (id) => ref.current.onEventClick(id)),
      seis.events.on("cursor", (c) => {
        const el = ref.current.cursorRef.current;
        if (el) el.textContent = c ? c.text : "";
      }),
    ];
    return () => offs.forEach((f) => f());
  }, [seis]);

  useEffect(() => seis?.setTracks(o.tracks), [seis, o.tracks]);
  useEffect(() => seis?.setFilter(o.settings.seisFilter || null), [seis, o.settings.seisFilter]);
  useEffect(() => seis?.setScaling(o.settings.scaling), [seis, o.settings.scaling]);
  useEffect(() => seis?.setSpectrogram(o.spec), [seis, o.spec]);
  useEffect(() => seis?.setTraceVisible(o.showTrace), [seis, o.showTrace]);

  return { mode, loading };
}

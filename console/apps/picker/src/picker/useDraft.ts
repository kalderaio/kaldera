/** The event being picked or edited, saved and deleted with the version check (a refused save becomes a conflict). */
import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { dataKey, type FiBands, type PhasePick, type Seismogram, type SeismoTrack, type WaveClient } from "@openkaldera/wavecharts";
import { applyChange, ConflictError, createEvent, deleteEvent, updateEvent, type CatalogEvent, type EventInput, type Volcano } from "../api";
import { adoptIds, pickInput } from "./unassociated";
import type { PickerSettings } from "../shared/util";
import type { Draft, PreviewRow } from "./EventPanel";

export type Conflict = { current: CatalogEvent; input: EventInput };

/** The fields a save sends for a draft. */
export function buildInput(d: Draft, volcano: string, tracks: SeismoTrack[], catalogue = "main"): EventInput {
  const sorted = [...d.picks].sort((a, b) => a.time - b.time);
  const first = d.firstStation || sorted.find((p) => p.phase === "P")?.sid || tracks[0]?.sid || "";
  const auto = d.server?.evaluation_mode === "automatic";
  return {
    volcano,
    catalogue: d.server?.catalogue ?? catalogue,
    time: new Date(d.start).toISOString(),
    duration_s: Math.round((d.end - d.start) / 10) / 100,
    type: d.type,
    certainty: d.certainty,
    // Rejecting a detection keeps it automatic (so the detector's record is measurable); any other save is an
    // analyst's judgement.
    evaluation_mode: auto && d.status === "rejected" ? "automatic" : "manual",
    evaluation_status: d.status,
    first_station: first,
    note: d.note,
    method: d.server?.method && !auto ? d.server.method : "console-picker",
    picks: d.picks.map((p) => pickInput(p, [...(d.server?.picks ?? []), ...(d.pulled ?? [])])),
  };
}

export function useDraft({
  volcano,
  catalogue,
  tracks,
  seisRef,
  setSettings,
  typeMissing,
}: {
  volcano: Volcano | null;
  catalogue: string;
  tracks: SeismoTrack[];
  seisRef: MutableRefObject<Seismogram | null>;
  setSettings: (p: Partial<PickerSettings>) => void;
  typeMissing: string;
}) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const picksRef = useRef<PhasePick[]>([]);
  const draftRef = useRef<Draft | null>(null);
  draftRef.current = draft;

  const clearDraft = () => {
    setDraft(null);
    picksRef.current = [];
    seisRef.current?.setPickWindow(null);
    seisRef.current?.setPicks([]);
    setSaveError(null);
  };

  const onSaved = (e: CatalogEvent) => {
    applyChange(qc, "update", e);
    const picks = adoptIds(picksRef.current, e.picks);
    if (picks.some((p, i) => p !== picksRef.current[i])) {
      picksRef.current = picks;
      seisRef.current?.setPicks(picks);
    }
    setDraft((d) => (d ? { ...d, id: e.id, version: e.version, server: e, picks: picksRef.current } : d));
    setSavedAt(Date.now());
    setSettings({ lastType: e.type });
  };

  const save = async (overwriteVersion?: number) => {
    const d = draftRef.current;
    if (!d || !volcano) return;
    if (!d.type) {
      setSaveError(typeMissing);
      return;
    }
    const input = buildInput(d, volcano.id, tracks, catalogue);
    setSaving(true);
    setSaveError(null);
    try {
      const e = d.id ? await updateEvent(d.id, overwriteVersion ?? d.version!, input) : await createEvent(input);
      onSaved(e);
    } catch (err) {
      if (err instanceof ConflictError) setConflict({ current: err.current, input });
      else setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    const d = draftRef.current;
    setConfirmDelete(false);
    if (!d?.id || d.version === null || !volcano) return;
    setSaving(true);
    try {
      const e = await deleteEvent(d.id, d.version);
      if (e) applyChange(qc, "delete", e);
      else void qc.invalidateQueries({ queryKey: ["events", "list"] });
      clearDraft();
    } catch (err) {
      if (err instanceof ConflictError) setConflict({ current: err.current, input: buildInput(d, volcano.id, tracks, catalogue) });
      else setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return {
    draft,
    setDraft,
    draftRef,
    picksRef,
    saving,
    saveError,
    setSaveError,
    savedAt,
    setSavedAt,
    conflict,
    setConflict,
    confirmDelete,
    setConfirmDelete,
    clearDraft,
    save,
    remove,
  };
}

export type DraftState = ReturnType<typeof useDraft>;

/** The amplitude preview, measured in the browser as the window moves (until the application measures). */
export function useAmplitudePreview(draft: Draft | null, tracks: SeismoTrack[], client: WaveClient, loading: boolean): PreviewRow[] {
  const [preview, setPreview] = useState<PreviewRow[]>([]);
  useEffect(() => {
    if (!draft || draft.end - draft.start < 500) {
      setPreview([]);
      return;
    }
    const { start, end } = draft;
    const timer = setTimeout(() => {
      void Promise.all(
        tracks.map(async (tr): Promise<PreviewRow> => {
          const p = await client.measure(dataKey(tr.sid), start, end, tr.gain ?? 0, tr.gainUnit ?? "").catch(() => null);
          return p ? { sid: tr.sid, label: tr.label, value: p.value, unit: p.unit } : { sid: tr.sid, label: tr.label, value: null, unit: "" };
        }),
      ).then(setPreview);
    }, 250);
    return () => clearTimeout(timer);
  }, [draft?.start, draft?.end, tracks, client, loading]); // eslint-disable-line react-hooks/exhaustive-deps
  return preview;
}

export type FiRow = { sid: string; label: string; fi: number | null };

/** The frequency index of the event window on each track, with the volcano's bands; empty without bands. */
export function useEventFi(draft: Draft | null, tracks: SeismoTrack[], client: WaveClient, loading: boolean, bands: FiBands | null): FiRow[] {
  const [rows, setRows] = useState<FiRow[]>([]);
  const bandKey = bands ? `${bands.lower}|${bands.upper}` : "";
  useEffect(() => {
    if (!draft || !bands || draft.end - draft.start < 500) {
      setRows([]);
      return;
    }
    const { start, end } = draft;
    const timer = setTimeout(() => {
      void client
        .frequencyIndex(tracks.map((tr) => ({ key: dataKey(tr.sid), t0: start, t1: end })), bands)
        .then((fi) => setRows(tracks.map((tr, i) => ({ sid: tr.sid, label: tr.label, fi: fi[i] ?? null }))))
        .catch(() => setRows([]));
    }, 250);
    return () => clearTimeout(timer);
  }, [draft?.start, draft?.end, tracks, client, loading, bandKey]); // eslint-disable-line react-hooks/exhaustive-deps
  return rows;
}

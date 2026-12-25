/** The picker's remembered choices and the window last looked at (localStorage), and the channels they select. */
import { useCallback, useMemo, useRef, useState } from "react";
import { shortLabel, type StreamInfo } from "@kalderaio/sdk";
import type { PickWindow, SeismoTrack } from "@kalderaio/wavecharts";
import { defaultTracks, loadSettings, saveSettings, seismicChannels, type PickerSettings } from "../shared/util";

export function usePickerSettings() {
  const [settings, setState] = useState<PickerSettings>(loadSettings);
  const ref = useRef(settings);
  ref.current = settings;
  const setSettings = useCallback((patch: Partial<PickerSettings>) => {
    setState((s) => {
      const next = { ...s, ...patch };
      saveSettings(next);
      return next;
    });
  }, []);
  return { settings, setSettings, settingsRef: ref };
}

/** The seismic channels, the helicorder's channel and the seismogram's tracks for the current settings. */
export function useChannels(streams: StreamInfo[] | undefined, settings: PickerSettings) {
  const channels = useMemo(() => seismicChannels(streams ?? []), [streams]);
  const bySid = useMemo(() => new Map(channels.map((c) => [c.sid, c])), [channels]);
  const heliChannel = (settings.heliSid && bySid.get(settings.heliSid)) || channels.find((c) => c.component === "Z") || channels[0] || null;
  const seisSids = useMemo(() => {
    const chosen = (settings.seisSids ?? []).filter((s) => bySid.has(s));
    return chosen.length ? chosen : defaultTracks(channels);
  }, [settings.seisSids, bySid, channels]);
  const tracks: SeismoTrack[] = useMemo(
    () => seisSids.map((sid) => bySid.get(sid)!).map((c) => ({ id: c.sid, sid: c.sid, label: shortLabel(c), gain: c.gain ?? undefined, gainUnit: c.gain_unit ?? undefined })),
    [seisSids, bySid],
  );
  return { channels, heliChannel, seisSids, tracks };
}

const LAST_WINDOW_KEY = "kal.picker.window.v1";

/** The seismogram window last looked at, so a reload returns to it (drawn from the chart cache). */
export function loadLastWindow(): PickWindow | null {
  try {
    const w = JSON.parse(localStorage.getItem(LAST_WINDOW_KEY) ?? "null") as PickWindow | null;
    return w && Number.isFinite(w.start) && Number.isFinite(w.end) && w.end > w.start ? w : null;
  } catch {
    return null;
  }
}

export function saveLastWindow(w: PickWindow): void {
  try {
    localStorage.setItem(LAST_WINDOW_KEY, JSON.stringify({ start: w.start, end: w.end }));
  } catch {
    /* storage unavailable */
  }
}

/** The browser's zone, until the volcano's is known. */
export const browserZone = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
})();

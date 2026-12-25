/** The picker's remembered choices and the window last looked at (localStorage), and the channels they select. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { shortLabel, type StreamInfo } from "@openkaldera/sdk";
import type { PickWindow, SeismoTrack } from "@openkaldera/wavecharts";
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

const NO_CHANNELS = { heliSid: null, seisSids: null, dockStream: null, dockWorkbenchSid: null, dockBankSid: null };

/**
 * The seismic channels, the helicorder's channel and the seismogram's tracks for the current settings. Channels
 * chosen on one volcano do not follow to another, where picks on them would be saved as its events: there the
 * volcano's own stations show first.
 */
export function useChannels(streams: StreamInfo[] | undefined, stored: PickerSettings, volcano: { id: string; stations?: string[] | null } | null, setSettings: (patch: Partial<PickerSettings>) => void) {
  const id = volcano?.id ?? null;
  const moved = id !== null && stored.volcano !== null && stored.volcano !== id;
  useEffect(() => {
    if (id !== null && stored.volcano !== id) setSettings({ volcano: id, ...(moved ? NO_CHANNELS : {}) });
  }, [id, stored.volcano, moved, setSettings]);
  const settings = useMemo(() => (moved ? { ...stored, ...NO_CHANNELS } : stored), [moved, stored]);
  const channels = useMemo(() => seismicChannels(streams ?? []), [streams]);
  const bySid = useMemo(() => new Map(channels.map((c) => [c.sid, c])), [channels]);
  const stations = volcano?.stations;
  const own = useMemo(() => {
    const inside = channels.filter((c) => stations?.includes(c.stationKey));
    return inside.length ? inside : channels;
  }, [channels, stations]);
  const heliChannel = (settings.heliSid && bySid.get(settings.heliSid)) || own.find((c) => c.component === "Z") || own[0] || null;
  const seisSids = useMemo(() => {
    const chosen = (settings.seisSids ?? []).filter((s) => bySid.has(s));
    return chosen.length ? chosen : defaultTracks(own);
  }, [settings.seisSids, bySid, own]);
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

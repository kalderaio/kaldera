/** Wires the helicorder to the settings, the page and the live feed. */
import { useEffect, useRef, useState } from "react";
import { openLive, shortLabel, type Channel, type LiveStatus } from "@openkaldera/sdk";
import type { Helicorder, PickWindow } from "@openkaldera/wavecharts";
import type { PickerSettings } from "../shared/util";

export function useHelicorder(
  heli: Helicorder | null,
  channel: Channel | null,
  settings: PickerSettings,
  on: { rows: (r: { first: number; last: number }) => void; select: (w: PickWindow) => void; eventClick: (e: { id: string; x: number; y: number }) => void; error: (e: string | null) => void },
): { live: LiveStatus; viewEnd: number | null } {
  const [live, setLive] = useState<LiveStatus>({ state: "connecting" });
  const [viewEnd, setViewEnd] = useState<number | null>(null);
  const handlers = useRef(on);
  handlers.current = on;

  useEffect(() => {
    if (!heli) return;
    const offs = [
      heli.events.on("rows", (r) => handlers.current.rows(r)),
      heli.events.on("select", (w) => handlers.current.select(w)),
      heli.events.on("eventClick", (e) => handlers.current.eventClick(e)),
      heli.events.on("view", (v) => setViewEnd(v.end)),
      heli.events.on("error", (e) => handlers.current.error(e)),
    ];
    return () => offs.forEach((f) => f());
  }, [heli]);

  useEffect(() => {
    heli?.setStream(channel ? { sid: channel.sid, label: shortLabel(channel), gain: channel.gain ?? undefined, gainUnit: channel.gain_unit ?? undefined } : null);
  }, [heli, channel]);

  useEffect(() => {
    heli?.setOptions({ durationMs: settings.durationH * 3600_000, intervalMs: settings.intervalMin * 60_000, filter: settings.heliFilter || null, selectionMs: settings.selectionMin * 60_000 });
  }, [heli, settings.durationH, settings.intervalMin, settings.heliFilter, settings.selectionMin]);

  // The live feed extends the newest row.
  useEffect(() => {
    if (!heli || !channel) return;
    const ctrl = new AbortController();
    let last = 0;
    void openLive({
      sids: [channel.sid],
      initialBackfill: 600,
      resumeBackfill: () => (last ? Math.min(600, (Date.now() - last) / 1000 + 5) : 600),
      onRecord: (r) => {
        const start = Date.parse(r.start);
        last = start + (r.samples.length / r.sample_rate) * 1000;
        heli.appendLive({ sid: r.sid, startMs: start, rate: r.sample_rate, samples: r.samples });
      },
      onLost: () => {},
      onStatus: setLive,
      signal: ctrl.signal,
    });
    return () => ctrl.abort();
  }, [heli, channel]);

  return { live, viewEnd };
}

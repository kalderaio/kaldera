/**
 * The analysis workbench beside the charts: the seismogram's channels over the event being edited (or the selected
 * window), with the volcano's FI bands. While not following, it keeps the window it last had.
 */
import { useMemo, useRef } from "react";
import { useT } from "@openkaldera/app-sdk";
import { shortLabel, useStreams } from "@openkaldera/sdk";
import { staLtaTuning, Workbench, type FiSource, type Place, type StaLtaTuning, type WorkbenchPick } from "@openkaldera/wavecharts";
import { summitOf, useStationPositions, type Volcano } from "../../../api";
import { pickerMessages } from "../../../messages";
import { seismicChannels } from "../../../shared/util";
import type { DockContext } from "../context";
import type { PickerFocus } from "../state";
import { PanelNote } from "./toolkit";

/** The range the workbench analyses: an event with room either side for the noise window, or the selection. */
export function workbenchRange(focus: PickerFocus): { start: number; end: number; signal: [number, number] | null } {
  if (!focus.event) return { start: focus.start, end: focus.end, signal: null };
  const pad = Math.max(20_000, (focus.end - focus.start) * 0.75);
  return { start: focus.start - pad, end: focus.end + pad / 2, signal: [focus.start, focus.end] };
}

export function fiSourceOf(volcano: Volcano | null): FiSource {
  if (!volcano) return { kind: "none" };
  const fi = volcano.spectral?.fi;
  return fi ? { kind: "bands", bands: { lower: fi.lower, upper: fi.upper }, volcano: volcano.display_name } : { kind: "unset", volcano: volcano.display_name };
}

export function detectorOf(volcano: Volcano | null): StaLtaTuning | null {
  return volcano?.detector ? staLtaTuning(volcano.detector) : null;
}

export function mainsOf(volcano: Volcano | null): number | null {
  return volcano?.waveforms?.mains_hz || null;
}

export function WorkbenchPanel({ ctx }: { ctx: DockContext }) {
  const streams = useStreams();
  const positions = useStationPositions();
  const all = useMemo(() => seismicChannels(streams.data ?? []), [streams.data]);
  const channels = useMemo(() => {
    const shown = ctx.tracks.map((tr) => ({ sid: tr.sid, label: tr.label }));
    const extra = all.filter((c) => c.sid === ctx.settings.dockWorkbenchSid && !shown.some((s) => s.sid === c.sid)).map((c) => ({ sid: c.sid, label: shortLabel(c) }));
    return [...shown, ...extra];
  }, [ctx.tracks, all, ctx.settings.dockWorkbenchSid]);
  const sid = channels.find((c) => c.sid === ctx.settings.dockWorkbenchSid)?.sid ?? channels[0]?.sid ?? null;

  // Not following: keep the last range.
  const kept = useRef<ReturnType<typeof workbenchRange> | null>(null);
  if (ctx.focus && (ctx.follow || !kept.current)) kept.current = workbenchRange(ctx.focus);
  const range = kept.current;

  const places = useMemo((): Place[] => {
    const ps = positions.data ?? [];
    const summit = summitOf(ctx.volcano, ps);
    return [
      ...ps.filter((p) => ctx.stations.includes(p.code) || ctx.volcano?.stations?.includes(`${p.network}.${p.code}`)).map((p) => ({ code: p.code, latitude: p.latitude, longitude: p.longitude, kind: "station" as const })),
      ...(summit && ctx.volcano?.location?.summit ? [{ code: "summit", latitude: summit.latitude, longitude: summit.longitude, kind: "summit" as const }] : []),
    ];
  }, [positions.data, ctx.volcano, ctx.stations]);

  const picks = useMemo((): WorkbenchPick[] => ctx.picks.map((p) => ({ sid: p.sid, phase: p.phase, time: p.time })), [ctx.picks]);
  const detector = useMemo(() => detectorOf(ctx.volcano), [ctx.volcano]);

  if (!sid || !range) return <WorkbenchEmpty hasChannels={!!sid} />;
  return (
    <Workbench
      client={ctx.client}
      timeZone={ctx.timeZone}
      channels={channels}
      available={all.map((c) => c.sid)}
      sid={sid}
      onSid={(s) => ctx.setSettings({ dockWorkbenchSid: s })}
      range={range}
      signal={range.signal}
      fi={fiSourceOf(ctx.volcano)}
      places={places}
      mainsHz={mainsOf(ctx.volcano)}
      detector={detector}
      picks={picks}
    />
  );
}

function WorkbenchEmpty({ hasChannels }: { hasChannels: boolean }) {
  const t = useT(pickerMessages);
  return <PanelNote title={hasChannels ? t("wbNoWindow") : t("noStreams")} body={hasChannels ? t("wbNoWindowBody") : t("noStreamsBody")} />;
}

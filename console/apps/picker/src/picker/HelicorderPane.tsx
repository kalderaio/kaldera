/** The helicorder with its toolbar, and an overlay slot over the drum (an event's summary). */
import { useRef, type ReactNode } from "react";
import clsx from "clsx";
import { ChevronDown, ChevronUp, Minus, Plus, Radio } from "lucide-react";
import { useT } from "@kalderaio/app-sdk";
import { shortLabel, type Channel, type LiveStatus } from "@kalderaio/sdk";
import { FigureButton, IconButton, shortcutTip } from "@kalderaio/ui";
import { HelicorderView, formatInstant, type Helicorder, type WaveClient } from "@kalderaio/wavecharts";
import { pickerMessages } from "../messages";
import type { PickerSettings } from "../shared/util";
import { TOOL_SELECT } from "./toolbar";

export function HelicorderPane({
  client,
  timeZone,
  heli,
  onReady,
  channel,
  channels,
  settings,
  setSettings,
  filterOptions,
  live,
  viewEnd,
  overlay,
}: {
  client: WaveClient;
  timeZone: string;
  heli: Helicorder | null;
  onReady: (h: Helicorder | null) => void;
  channel: Channel;
  channels: Channel[];
  settings: PickerSettings;
  setSettings: (p: Partial<PickerSettings>) => void;
  filterOptions: { value: string; label: string }[];
  live: LiveStatus;
  /** The shown end when scrolled back, null when following the clock. */
  viewEnd: number | null;
  overlay?: ReactNode;
}) {
  const t = useT(pickerMessages);
  const drum = useRef<HTMLDivElement>(null);
  const drumLabel = t("helicorderLabel", { channel: shortLabel(channel), hours: settings.durationH, minutes: settings.intervalMin });
  const liveTone = live.state === "live" ? "bg-ok" : live.state === "error" ? "bg-bad" : "bg-warn";
  const liveText = live.state === "live" ? t("live") : live.state === "error" ? t("liveError") : live.state === "connecting" ? t("liveConnecting") : t("liveReconnecting");
  return (
    <section aria-label={t("helicorder")} className="flex min-h-0 min-w-0 flex-col overflow-hidden border-line bg-surface max-lg:rounded-xl max-lg:border max-lg:shadow-card">
      <div className="flex items-center gap-[var(--d-gap-s)] overflow-x-auto border-b border-line px-[var(--d-pad)] py-1">
        <select aria-label={t("channel")} className={clsx(TOOL_SELECT, "max-w-[11rem]")} value={channel.sid} onChange={(e) => setSettings({ heliSid: e.target.value })}>
          {channels.map((c) => (
            <option key={c.sid} value={c.sid}>{shortLabel(c)}</option>
          ))}
        </select>
        <select aria-label={t("duration")} className={TOOL_SELECT} value={settings.durationH} onChange={(e) => setSettings({ durationH: Number(e.target.value) })}>
          {[3, 6, 12, 24].map((h) => (
            <option key={h} value={h}>{t("hours", { n: h })}</option>
          ))}
        </select>
        <select aria-label={t("rowLength")} className={TOOL_SELECT} value={settings.intervalMin} onChange={(e) => setSettings({ intervalMin: Number(e.target.value) })}>
          {[10, 15, 30, 60].map((m) => (
            <option key={m} value={m}>{t("minutes", { n: m })}</option>
          ))}
        </select>
        <select aria-label={`${t("helicorder")} ${t("filter")}`} className={TOOL_SELECT} value={settings.heliFilter ?? ""} onChange={(e) => setSettings({ heliFilter: e.target.value || null })}>
          {filterOptions.map((f) => (
            <option key={f.value} value={f.value}>{f.label}</option>
          ))}
        </select>
        <span className="ms-auto inline-flex shrink-0 items-center gap-1.5 px-1 text-xs font-medium text-fg-muted" role="status" title={viewEnd !== null ? t("viewingUntil", { time: formatInstant(viewEnd, timeZone, false) }) : liveText}>
          <span aria-hidden className={clsx("size-2 rounded-full", viewEnd !== null ? "bg-fg-subtle" : liveTone, viewEnd === null && live.state === "live" && "motion-safe:animate-pulse")} />
          <span className="max-xl:sr-only">{viewEnd !== null ? t("viewingUntil", { time: formatInstant(viewEnd, timeZone, false).slice(5, 16) }) : liveText}</span>
        </span>
        <span className="flex shrink-0 items-center">
          <IconButton label={t("ampDown")} shortcut="↓" icon={Minus} onClick={() => heli?.scaleAmplitude(0.8)} />
          <IconButton label={t("ampUp")} shortcut="↑" icon={Plus} onClick={() => heli?.scaleAmplitude(1.25)} />
          <FigureButton always target={drum} title={drumLabel} />
        </span>
      </div>
      <div ref={drum} className="relative flex min-h-0 flex-1 flex-col">
        <HelicorderView
          client={client}
          timeZone={timeZone}
          label={drumLabel}
          className="min-h-0 flex-1 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent max-lg:h-[70vh]"
          onReady={onReady}
        />
        {/* Scrolling back in time, on the drum itself so a narrow toolbar never hides it. */}
        <div data-figure-skip className="absolute end-1.5 top-7 flex flex-col overflow-hidden rounded-lg border border-line bg-surface/95 shadow-card">
          <IconButton label={t("older")} icon={ChevronUp} onClick={() => heli?.scrollRows(-1)} />
          <IconButton label={t("newer")} icon={ChevronDown} onClick={() => heli?.scrollRows(1)} />
        </div>
        {viewEnd !== null && (
          <button
            type="button"
            onClick={() => heli?.goLive()}
            title={shortcutTip(t("backToLive"), "End")}
            className="absolute bottom-2 start-1/2 inline-flex h-7 -translate-x-1/2 items-center gap-1.5 rounded-full bg-accent px-3 text-xs font-semibold text-accent-fg shadow-card hover:bg-accent-strong"
          >
            <Radio aria-hidden className="size-3.5" />
            {t("backToLive")}
          </button>
        )}
        {overlay}
      </div>
    </section>
  );
}

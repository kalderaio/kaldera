/**
 * The seismogram with its toolbar, and the event form docked at its right on wide screens: it narrows the traces
 * instead of covering the picked window.
 */
import { useRef, type ReactNode } from "react";
import { Columns3, Maximize2, Minus, Move, PanelRightOpen, Plus, RotateCcw, ScanSearch, SkipBack, Spline, ZoomIn, ZoomOut } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { Button, Checkbox, FigureButton, IconButton, SegmentedControl, shortcutTip } from "@openkaldera/ui";
import type { SegmentedOption } from "@openkaldera/ui";
import { SeismogramView, type Seismogram, type SeismoMode, type WaveClient } from "@openkaldera/wavecharts";
import { pickerMessages } from "../messages";
import type { PickerSettings } from "../shared/util";
import { TOOL_SELECT } from "./toolbar";

export function SeismogramPane(p: {
  client: WaveClient;
  timeZone: string;
  seis: Seismogram | null;
  onReady: (s: Seismogram | null) => void;
  trackCount: number;
  settings: PickerSettings;
  setSettings: (p: Partial<PickerSettings>) => void;
  filterOptions: { value: string; label: string }[];
  mode: SeismoMode;
  spec: boolean;
  setSpec: (v: boolean) => void;
  showTrace: boolean;
  setShowTrace: (v: boolean) => void;
  hasSelection: boolean;
  loading: boolean;
  onChannels: () => void;
  /** Z, R, T instead of Z, N, E: the stations with both horizontals shown, and those still without a back-azimuth. */
  rotation: { on: boolean; pairs: number; missing: string[]; basis: "origin" | "particle"; toggle: () => void };
  /** The docked form, when open; and how to reopen it when collapsed (null when there is no event). */
  form: ReactNode | null;
  /** More toolbar controls, and what floats over the traces (a popover). */
  tools?: ReactNode;
  overlay?: ReactNode;
  reopenForm: { label: string; open: () => void } | null;
}) {
  const t = useT(pickerMessages);
  const traces = useRef<HTMLDivElement>(null);
  const { seis, settings, setSettings } = p;
  const modes = [
    { value: "pan", label: t("modePan"), icon: Move },
    { value: "pick", label: t("modePick"), icon: Spline },
    { value: "zoom", label: t("modeZoom"), icon: ScanSearch, title: shortcutTip(t("modeZoom"), "Z") },
  ] satisfies SegmentedOption<SeismoMode>[];
  return (
    <section data-assistant-view aria-label={t("seismogram")} className="flex min-h-0 min-w-0 flex-col overflow-hidden bg-surface max-lg:rounded-xl max-lg:border max-lg:border-line max-lg:shadow-card">
      <div className="flex items-center gap-[var(--d-gap-s)] overflow-x-auto border-b border-line px-[var(--d-pad)] py-1">
        <SegmentedControl size="xs" iconOnly label={t("modePick")} value={p.mode} onChange={(m) => seis?.setMode(m)} options={modes} />
        <select aria-label={`${t("seismogram")} ${t("filter")}`} className={TOOL_SELECT} value={settings.seisFilter ?? ""} onChange={(e) => setSettings({ seisFilter: e.target.value || null })}>
          {p.filterOptions.map((f) => (
            <option key={f.value} value={f.value}>{f.label}</option>
          ))}
        </select>
        <select aria-label={t("scaling")} className={TOOL_SELECT} value={settings.scaling} onChange={(e) => setSettings({ scaling: e.target.value as "shared" | "track" })}>
          <option value="shared">{t("scalingShared")}</option>
          <option value="track">{t("scalingTrack")}</option>
        </select>
        <span className="shrink-0"><Checkbox size="xs" checked={p.spec} onChange={p.setSpec}>{t("spectrogram")}</Checkbox></span>
        {p.spec && <span className="shrink-0"><Checkbox size="xs" checked={p.showTrace} onChange={p.setShowTrace}>{t("trace")}</Checkbox></span>}
        <span
          className="shrink-0"
          title={
            p.rotation.pairs === 0
              ? t("zrtNoPairs")
              : shortcutTip(
                  p.rotation.on && p.rotation.missing.length
                    ? t("zrtMissing", { stations: p.rotation.missing.join(", ") })
                    : p.rotation.basis === "origin"
                      ? t("zrtFromOrigin")
                      : t("zrtFromParticle"),
                  "T",
                )
          }
        >
          <Checkbox size="xs" checked={p.rotation.on} disabled={p.rotation.pairs === 0} onChange={p.rotation.toggle}>{t("zrt")}</Checkbox>
        </span>
        {p.tools}
        <span className="ms-auto flex shrink-0 items-center">
          <IconButton label={t("zoomIn")} shortcut="+" icon={ZoomIn} onClick={() => seis?.zoom(0.7)} />
          <IconButton label={t("zoomOut")} shortcut="−" icon={ZoomOut} onClick={() => seis?.zoom(1.4)} />
          <IconButton label={t("fit")} shortcut="F" icon={Maximize2} onClick={() => seis?.fit()} />
          <IconButton label={t("firstMinute")} shortcut="E" icon={SkipBack} onClick={() => seis?.firstMinute()} />
          <IconButton label={t("ampDown")} shortcut="↓" icon={Minus} onClick={() => seis?.scaleAmplitude(0.8)} />
          <IconButton label={t("ampUp")} shortcut="↑" icon={Plus} onClick={() => seis?.scaleAmplitude(1.25)} />
          <IconButton label={t("ampReset")} shortcut="R" icon={RotateCcw} onClick={() => seis?.resetAmplitude()} />
          <IconButton label={t("channelsCount", { count: p.trackCount })} icon={Columns3} onClick={p.onChannels} />
          <FigureButton always target={traces} title={t("seismogramLabel", { count: p.trackCount })} />
          {p.reopenForm && (
            <Button size="xs" variant="secondary" aria-expanded={false} aria-controls="event-drawer" onClick={p.reopenForm.open} className="max-lg:hidden">
              <PanelRightOpen aria-hidden className="size-4" />
              {p.reopenForm.label}
            </Button>
          )}
        </span>
      </div>
      <div className="flex min-h-0 flex-1">
        <div ref={traces} className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <SeismogramView
            client={p.client}
            timeZone={p.timeZone}
            label={t("seismogramLabel", { count: p.trackCount })}
            className="min-h-0 flex-1 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent max-lg:h-[70vh]"
            onReady={p.onReady}
          />
          {!p.hasSelection && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
              <p className="max-w-sm rounded-lg bg-surface/90 px-4 py-3 text-center text-sm text-fg-muted shadow-card">{t("selectHint")}</p>
            </div>
          )}
          {p.overlay}
          {p.loading && <div role="status" className="absolute end-3 top-9 rounded-md bg-surface/90 px-2 py-1 text-xs text-fg-muted shadow-card">{t("loadingData")}</div>}
        </div>
        {p.form && (
          <div id="event-drawer" className="hidden w-[300px] shrink-0 border-s border-line lg:flex 2xl:w-[340px]">
            {p.form}
          </div>
        )}
      </div>
    </section>
  );
}

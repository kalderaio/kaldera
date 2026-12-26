import { useEffect, useRef } from "react";
import { ChevronDown } from "lucide-react";
import { inputZone, useDisplayZone } from "@openkaldera/app-sdk";
import type { MediaStream } from "@openkaldera/sdk";
import { Checkbox, inputClass, SegmentedControl } from "@openkaldera/ui";
import { cameraName, PRESETS } from "../model";
import { useCamerasT } from "../text";
import { KINDS, toggleCam, type GalleryQuery, type KindFilter } from "./query";

/** Window, cameras and kind; in a row on wide screens, stacked in a sheet on narrow ones. */
export function Filters({
  all,
  q,
  win,
  stacked,
  onChange,
}: {
  all: MediaStream[];
  q: GalleryQuery;
  win: { from: string; to: string };
  stacked: boolean;
  onChange: (patch: Partial<GalleryQuery>) => void;
}) {
  const t = useCamerasT();
  const zone = inputZone(useDisplayZone());
  const invalid = Date.parse(win.from) >= Date.parse(win.to);
  const span = Date.parse(win.to) - Date.parse(win.from);
  const preset = (h: number) => {
    const end = Date.now();
    onChange({ from: new Date(end - h * 3600_000).toISOString(), to: new Date(end).toISOString(), at: null });
  };
  const activePreset = !q.to ? 24 : Math.abs(Date.now() - Date.parse(win.to)) < 120_000 ? PRESETS.find((h) => Math.abs(span - h * 3600_000) < 120_000) : undefined;
  const chosen = q.cams === null ? all.length : all.filter((s) => q.cams!.includes(s.sid)).length;

  return (
    <div className={stacked ? "flex flex-col gap-4 p-4" : "flex flex-wrap items-center gap-2"}>
      <SegmentedControl
        size="xs"
        className="self-start"
        label={t("presets")}
        value={activePreset === undefined ? "" : String(activePreset)}
        onChange={(h) => preset(Number(h))}
        options={PRESETS.map((h) => ({ value: String(h), label: h < 24 ? t("presetHours", { count: h }) : t("presetDays", { count: h / 24 }) }))}
      />
      <label className={stacked ? "flex flex-col gap-1 text-sm" : "flex items-center gap-1 text-xs text-fg-muted"}>
        <span className={stacked ? "font-medium text-fg" : ""}>{zone.label(t("from"))}</span>
        <input type="datetime-local" className={`${inputClass} h-8 w-auto py-0 text-xs`} value={zone.show(win.from)} onChange={(e) => zone.iso(e.target.value) && onChange({ from: zone.iso(e.target.value) })} />
      </label>
      <label className={stacked ? "flex flex-col gap-1 text-sm" : "flex items-center gap-1 text-xs text-fg-muted"}>
        <span className={stacked ? "font-medium text-fg" : ""}>{zone.label(t("to"))}</span>
        <input
          type="datetime-local"
          aria-invalid={invalid || undefined}
          className={`${inputClass} h-8 w-auto py-0 text-xs`}
          value={zone.show(win.to)}
          onChange={(e) => zone.iso(e.target.value) && onChange({ to: zone.iso(e.target.value) })}
        />
      </label>
      {invalid && (
        <p role="alert" className="text-xs text-bad">
          {t("fromAfterTo")}
        </p>
      )}
      {stacked ? (
        <fieldset>
          <legend className="mb-1 text-sm font-medium text-fg">{t("camerasLegend")}</legend>
          <CameraChecks all={all} q={q} onChange={onChange} />
        </fieldset>
      ) : (
        <Popover label={t("camerasChosen", { n: chosen, total: all.length })}>
          <CameraChecks all={all} q={q} onChange={onChange} />
        </Popover>
      )}
      <SegmentedControl
        size="xs"
        className="self-start"
        label={t("kindLabel")}
        value={q.kind}
        onChange={(kind) => onChange({ kind })}
        options={KINDS.map((k: KindFilter) => ({ value: k, label: t(`kindFilter_${k}`) }))}
      />
    </div>
  );
}

function CameraChecks({ all, q, onChange }: { all: MediaStream[]; q: GalleryQuery; onChange: (patch: Partial<GalleryQuery>) => void }) {
  const t = useCamerasT();
  const sids = all.map((s) => s.sid);
  return (
    <div className="flex flex-col gap-1">
      <div className="mb-1 flex gap-3 text-xs">
        <button type="button" className="text-link hover:underline" onClick={() => onChange({ cams: null })}>
          {t("selectAll")}
        </button>
        <button type="button" className="text-link hover:underline" onClick={() => onChange({ cams: [] })}>
          {t("selectNone")}
        </button>
      </div>
      {all.map((s) => (
        <Checkbox key={s.sid} checked={q.cams === null || q.cams.includes(s.sid)} onChange={() => onChange({ cams: toggleCam(sids, q.cams, s.sid) })}>
          {cameraName(s)} <span className="text-fg-muted">· {s.station}</span>
        </Checkbox>
      ))}
    </div>
  );
}

function Popover({ label, children }: { label: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (ref.current?.open && !ref.current.contains(e.target as Node)) ref.current.open = false;
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && ref.current?.open) {
        ref.current.open = false;
        ref.current.querySelector("summary")?.focus();
      }
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, []);
  return (
    <details ref={ref} className="relative">
      <summary className="inline-flex h-8 cursor-pointer list-none items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 text-xs text-fg hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
        {label}
        <ChevronDown aria-hidden className="size-3.5" />
      </summary>
      <div className="absolute start-0 z-30 mt-1 max-h-80 w-72 overflow-y-auto rounded-lg border border-line bg-surface p-3 shadow-card">{children}</div>
    </details>
  );
}

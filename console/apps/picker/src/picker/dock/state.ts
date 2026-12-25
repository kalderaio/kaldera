/** The side panel beside the charts: which panel is open (in the URL), its width, and the time it follows. */
import type { PickWindow } from "@openkaldera/wavecharts";

export const DOCK_PANELS = ["workbench", "locate", "magnitude", "refine", "mechanism", "momenttensor", "similar", "bank", "cameras", "gallery", "events", "alerts", "trend"] as const;
export type DockPanelId = (typeof DOCK_PANELS)[number];

export const DOCK_PARAM = "dock";
export const DOCK_MIN = 280;
export const DOCK_MAX = 640;
export const DOCK_DEFAULT = 360;
/** The panel never takes more than this share of the workspace, so the charts stay usable. */
const DOCK_SHARE = 0.5;

export const isDockPanel = (v: string | null | undefined): v is DockPanelId => !!v && (DOCK_PANELS as readonly string[]).includes(v);

export function parseDock(params: URLSearchParams): DockPanelId | null {
  const v = params.get(DOCK_PARAM);
  return isDockPanel(v) ? v : null;
}

export function withDock(params: URLSearchParams, id: DockPanelId | null): URLSearchParams {
  const next = new URLSearchParams(params);
  if (id) next.set(DOCK_PARAM, id);
  else next.delete(DOCK_PARAM);
  return next;
}

/** Clicking the open panel's button closes it; any other opens that one. */
export const toggled = (open: DockPanelId | null, id: DockPanelId): DockPanelId | null => (open === id ? null : id);

/** A width within bounds; with the workspace's width, also at most half of it. */
export function clampDock(px: number, workspace?: number): number {
  const max = workspace && workspace > 0 ? Math.max(DOCK_MIN, Math.min(DOCK_MAX, workspace * DOCK_SHARE)) : DOCK_MAX;
  const v = Number.isFinite(px) ? px : DOCK_DEFAULT;
  return Math.round(Math.min(max, Math.max(DOCK_MIN, v)));
}

/** What the analyst is looking at: the open event (its onset), else the seismogram's window (its middle). */
export type PickerFocus = { start: number; end: number; at: number; event: boolean };

export function pickerFocus(selection: PickWindow | null, draft: { start: number; end: number } | null): PickerFocus | null {
  if (draft) return { start: draft.start, end: draft.end, at: draft.start, event: true };
  if (selection) return { start: selection.start, end: selection.end, at: Math.round((selection.start + selection.end) / 2), event: false };
  return null;
}

/**
 * The range a time-aware panel shows: `span` either side of the picker's time (never past now) while following
 * it, else the last `recent`. Rounded to the minute so a following panel does not refetch on every render.
 */
export function linkedRange(focus: PickerFocus | null, follow: boolean, now: number, span: number, recent: number): { from: number; to: number; linked: boolean } {
  const minute = (t: number) => Math.floor(t / 60_000) * 60_000;
  const to = minute(now) + 60_000;
  if (follow && focus) return { from: minute(focus.at - span), to: Math.min(to, minute(focus.at + span) + 60_000), linked: true };
  return { from: to - recent, to, linked: false };
}

/** The seismogram window that a jump to `t` opens: the usual selection length, centred on it. */
export function jumpWindow(t: number, selectionMin: number): PickWindow {
  const half = (selectionMin * 60_000) / 2;
  return { start: t - half, end: t + half };
}

/**
 * Where the helicorder's drum must end to show `w`: undefined when it already does, null to follow the clock
 * again, else an instant half a drum after the window.
 */
export function drumEndFor(w: PickWindow, shown: { first: number; last: number } | null, durationMs: number, now: number): number | null | undefined {
  if (shown && w.start >= shown.first && w.end <= shown.last) return undefined;
  const end = w.end + durationMs / 2;
  return end >= now ? null : end;
}

const HOUR = 3600_000;

/**
 * The events panel's range, in whole hours: the last day (and what is to come), or while following a picker time
 * older than that, six hours either side of it.
 */
export function eventsRange(focus: PickerFocus | null, follow: boolean, now: number): { from: number; to: number; linked: boolean } {
  const hour = (t: number) => Math.floor(t / HOUR) * HOUR;
  const recent = hour(now) - 24 * HOUR;
  if (follow && focus && focus.at < recent) return { from: hour(focus.at) - 6 * HOUR, to: hour(focus.at) + 7 * HOUR, linked: true };
  return { from: recent, to: hour(now) + 2 * HOUR, linked: false };
}

/** The index of the item whose time is closest to `at`, or -1 for none. */
export function nearestIndex<T>(items: T[], at: number, timeOf: (x: T) => number): number {
  let best = -1;
  let gap = Infinity;
  items.forEach((x, i) => {
    const d = Math.abs(timeOf(x) - at);
    if (d < gap) {
      gap = d;
      best = i;
    }
  });
  return best;
}

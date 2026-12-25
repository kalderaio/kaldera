import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import type { PickerSettings } from "../../shared/util";
import { DOCK_PANELS, isDockPanel, parseDock, toggled, withDock, type DockPanelId } from "./state";

/** "]" brings back the last panel or hides the open one; typing in a field or a dialog is left alone. */
export const DOCK_KEY = "]";

function typing(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== "function") return false;
  return !!el.closest("input, textarea, select, [contenteditable=''], [contenteditable='true'], [role='dialog']");
}

/** The open panel lives in the URL (?dock=), so a layout can be shared; the last one is remembered for "]". */
export function useDock(settings: PickerSettings, setSettings: (p: Partial<PickerSettings>) => void) {
  const [params, setParams] = useSearchParams();
  const open = parseDock(params);
  const last = isDockPanel(settings.dockLast) ? settings.dockLast : DOCK_PANELS[0];

  const setOpen = useCallback((id: DockPanelId | null) => setParams((p) => withDock(p, id), { replace: true }), [setParams]);
  useEffect(() => {
    if (open && open !== settings.dockLast) setSettings({ dockLast: open });
  }, [open, settings.dockLast, setSettings]);
  const toggle = useCallback((id: DockPanelId) => setOpen(toggled(open, id)), [open, setOpen]);

  const state = useRef({ open, last, setOpen });
  state.current = { open, last, setOpen };
  useEffect(() => {
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== DOCK_KEY || ev.defaultPrevented || ev.metaKey || ev.ctrlKey || ev.altKey || ev.repeat || typing(ev.target)) return;
      ev.preventDefault();
      const s = state.current;
      s.setOpen(s.open ? null : s.last);
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, []);

  return { open, setOpen, toggle };
}

/** Whether the screen is at least `px` wide; true where media queries are not available. */
export function useWide(px: number): boolean {
  const query = `(min-width: ${px}px)`;
  const get = () => (typeof window.matchMedia === "function" ? window.matchMedia(query).matches : true);
  const [wide, setWide] = useState(get);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const m = window.matchMedia(query);
    const on = () => setWide(m.matches);
    on();
    m.addEventListener?.("change", on);
    return () => m.removeEventListener?.("change", on);
  }, [query]);
  return wide;
}

/** Whether the tab is shown: live video pauses while it is in the background. */
export function usePageVisible(): boolean {
  const [shown, setShown] = useState(() => typeof document === "undefined" || document.visibilityState !== "hidden");
  useEffect(() => {
    const on = () => setShown(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  return shown;
}

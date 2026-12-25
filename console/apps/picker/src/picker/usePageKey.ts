import { useEffect, useRef } from "react";

function typing(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== "function") return false;
  return !!el.closest("input, textarea, select, [contenteditable=''], [contenteditable='true'], [role='dialog'], [data-picker-dock]");
}

/** A single-key shortcut anywhere in the picker, except while typing, in a dialog or in the side panel. */
export function usePageKey(key: string, enabled: boolean, run: () => void): void {
  const ref = useRef(run);
  ref.current = run;
  useEffect(() => {
    if (!enabled) return;
    const on = (ev: KeyboardEvent) => {
      if (ev.defaultPrevented || ev.metaKey || ev.ctrlKey || ev.altKey || ev.repeat) return;
      if (ev.key.toLowerCase() !== key.toLowerCase() || typing(ev.target)) return;
      ev.preventDefault();
      ref.current();
    };
    document.addEventListener("keydown", on);
    return () => document.removeEventListener("keydown", on);
  }, [key, enabled]);
}

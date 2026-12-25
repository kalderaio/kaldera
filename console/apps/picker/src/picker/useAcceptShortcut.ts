import { useEffect, useRef } from "react";

function typing(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== "function") return false;
  return !!el.closest("input, textarea, select, [contenteditable=''], [contenteditable='true'], [role='dialog'], [data-picker-dock]");
}

/** A accepts the suggestion anywhere in the picker, except while typing, in a dialog or in the side panel. */
export function useAcceptShortcut(enabled: boolean, accept: () => void): void {
  const ref = useRef(accept);
  ref.current = accept;
  useEffect(() => {
    if (!enabled) return;
    const key = (ev: KeyboardEvent) => {
      if (ev.defaultPrevented || ev.metaKey || ev.ctrlKey || ev.altKey || ev.repeat) return;
      if (ev.key !== "a" && ev.key !== "A") return;
      if (typing(ev.target)) return;
      ev.preventDefault();
      ref.current();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [enabled]);
}

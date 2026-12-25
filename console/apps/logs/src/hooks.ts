import { useCallback, useEffect, useState } from "react";
import { readPrefs, type Prefs } from "./analysis";

const PREFS_KEY = "kal.logs.layout";

export function usePrefs() {
  const [prefs, setPrefs] = useState<Prefs>(() => {
    try {
      return readPrefs(localStorage.getItem(PREFS_KEY));
    } catch {
      return readPrefs(null);
    }
  });
  const update = useCallback((patch: Partial<Prefs>) => {
    setPrefs((p) => {
      const next = { ...p, ...patch };
      try {
        localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      } catch {
        // Storage can be full or blocked; the layout then lasts for this visit.
      }
      return next;
    });
  }, []);
  return [prefs, update] as const;
}

/** Whether the screen is at least `px` wide; true where media queries are not available. */
export function useWide(px = 1024): boolean {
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

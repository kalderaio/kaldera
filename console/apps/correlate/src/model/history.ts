import { useCallback, useMemo, useState } from "react";

const KEEP = 100;

/** A value with undo and redo. Changes with the same `run` in a row (dragging a slider, typing) are undone together. */
export function useHistory<T>(first: T) {
  const [s, setS] = useState<{ past: T[]; now: T; next: T[]; run: string }>({ past: [], now: first, next: [], run: "" });
  const set = useCallback((change: (v: T) => T, run = "") => {
    setS((h) => {
      const now = change(h.now);
      if (now === h.now) return h;
      if (run && run === h.run) return { ...h, now, next: [] };
      return { past: [...h.past.slice(-KEEP + 1), h.now], now, next: [], run };
    });
  }, []);
  const undo = useCallback(() => setS((h) => (h.past.length ? { past: h.past.slice(0, -1), now: h.past[h.past.length - 1]!, next: [h.now, ...h.next], run: "" } : h)), []);
  const redo = useCallback(() => setS((h) => (h.next.length ? { past: [...h.past, h.now], now: h.next[0]!, next: h.next.slice(1), run: "" } : h)), []);
  const reset = useCallback((v: T) => setS({ past: [], now: v, next: [], run: "" }), []);
  return useMemo(() => ({ value: s.now, set, undo, redo, reset, canUndo: s.past.length > 0, canRedo: s.next.length > 0 }), [s, set, undo, redo, reset]);
}

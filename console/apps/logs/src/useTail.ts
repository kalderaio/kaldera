import { useEffect, useReducer, useRef } from "react";
import { fetchNewerLogLines, type LogFilters, type LogLine } from "@openkaldera/sdk";
import { TAIL_START, tailReducer, tailStart } from "./analysis";

export const TAIL_MS = 3000;

/** Follows the view: asks for lines newer than the newest shown every few seconds while `on`. */
export function useTail(filters: LogFilters, base: LogLine[], on: boolean, resetKey: unknown) {
  const [tail, dispatch] = useReducer(tailReducer, TAIL_START);
  const state = useRef({ tail, base });
  state.current = { tail, base };
  const key = JSON.stringify(filters);

  useEffect(() => dispatch({ type: "reset" }), [key, resetKey]);

  useEffect(() => {
    if (!on) return;
    let stopped = false;
    let busy = false;
    const tick = async () => {
      if (busy || document.hidden) return;
      busy = true;
      try {
        const { tail: s, base: b } = state.current;
        const since = tailStart(s, b, Date.now() - (filters.lastSeconds ?? 3600) * 1000);
        const r = await fetchNewerLogLines(filters, since);
        if (!stopped) dispatch({ type: "arrive", lines: r.lines, base: state.current.base });
      } catch {
        // The next tick tries again; the volume's own error shows if the store is down.
      } finally {
        busy = false;
      }
    };
    const id = window.setInterval(tick, TAIL_MS);
    return () => {
      stopped = true;
      window.clearInterval(id);
    };
  }, [on, key]); // eslint-disable-line react-hooks/exhaustive-deps

  return {
    tail,
    pause: () => dispatch({ type: "pause" }),
    resume: () => dispatch({ type: "resume" }),
  };
}

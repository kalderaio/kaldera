/** The page's date range from the URL, and setters that write it back (replacing history, like the filters). */
import { useMemo } from "react";
import { useSearchParams } from "react-router";
import { rangeParams, resolveRange, type DateRange, type Preset } from "./range";

export function useDateRange(o: { presets: readonly Preset[]; defaultId: string; maxDays: number; tz: string }) {
  const [params, setParams] = useSearchParams();
  const key = `${params.get("range")}|${params.get("from")}|${params.get("to")}|${o.tz}|${o.maxDays}`;
  // "Now" is taken when the range changes, so a preset's window does not slide on every render.
  const range: DateRange = useMemo(() => resolveRange(params, o.presets, o.defaultId, o.maxDays, o.tz, Date.now()), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const setPreset = (id: string) => setParams(rangeParams(params, { preset: id }), { replace: true });
  const setCustom = (from: string, to: string) => setParams(rangeParams(params, { from, to }), { replace: true });
  return { range, setPreset, setCustom };
}

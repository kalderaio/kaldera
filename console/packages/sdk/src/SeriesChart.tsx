import { useEffect, useMemo, useState } from "react";
import { TimeSeriesChart, type TimeRange } from "@openkaldera/ui";
import { toColumns, useSeries } from "./waveforms";

/** Debounces a value: it settles `ms` after the last change, so a drag-zoom or a resize makes one request. */
export function useDebounced<T>(value: T, ms = 250): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/**
 * One stream over a time window, fetching about one point per device pixel and refetching (debounced) on zoom, pan
 * or resize. The previous data stays on screen while the next loads.
 */
export function SeriesChart({
  sid,
  start,
  end,
  label,
  unit,
  height,
}: {
  sid: string;
  start: Date;
  end: Date;
  label: string;
  unit?: string;
  height?: number;
}) {
  const initial = useMemo<TimeRange>(() => ({ start: start.getTime() / 1000, end: end.getTime() / 1000 }), [start, end]);
  const [range, setRange] = useState<TimeRange>(initial);
  const [budget, setBudget] = useState(1600);
  useEffect(() => setRange(initial), [initial, sid]);

  const request = useDebounced(
    useMemo(
      () => ({ sid, start: new Date(range.start * 1000).toISOString(), end: new Date(range.end * 1000).toISOString(), maxPoints: budget }),
      [sid, range.start, range.end, budget],
    ),
  );
  const series = useSeries(sid ? request : null);
  const data = useMemo(() => (series.data ? toColumns(series.data) : null), [series.data]);

  return (
    <TimeSeriesChart
      label={label}
      unit={unit}
      data={data}
      range={range}
      onRangeChange={setRange}
      onBudgetChange={setBudget}
      loading={series.isFetching}
      height={height}
    />
  );
}

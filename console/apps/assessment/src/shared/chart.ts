/** Small helpers for the SVG charts: the container's width, nice axis maxima, bin labels in the zone. */
import { useEffect, useRef, useState } from "react";
import { localParts } from "@openkaldera/wavecharts";

export function useWidth(min = 240, initial = 640): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(initial);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((e) => {
      const width = Math.floor(e[0]?.contentRect.width ?? 0);
      if (width > 0) setW(Math.max(min, width));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [min]);
  return [ref, w];
}

export function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/** Axis labels for bin starts: dates for day bins, hours for hour bins. */
export function binLabel(t: number, bin: "day" | "hour", tz: string): string {
  const p = localParts(t, tz);
  if (bin === "day") return `${pad2(p.d)}/${pad2(p.mo)}`;
  return `${pad2(p.h)}:00`;
}

export function labelEvery(n: number, width: number, px = 48): number {
  return Math.max(1, Math.ceil((n * px) / Math.max(1, width)));
}

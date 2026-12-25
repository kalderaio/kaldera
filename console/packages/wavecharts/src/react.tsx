/**
 * Thin React wrappers: they create a chart on a div, keep it sized, and hand the instance to the page.
 * Everything else goes through the instance's methods and events, so dragging, zooming and picking never re-render
 * React components.
 */
import { useEffect, useRef, type CSSProperties } from "react";
import type { WaveClient } from "./client";
import { Helicorder } from "./chart/helicorder";
import { Seismogram, type SeismogramOptions } from "./chart/seismogram";

type Common = { client: WaveClient; timeZone: string; label: string; className?: string; style?: CSSProperties };

function useChart<T extends { resize(): void; dispose(): void }>(make: (el: HTMLDivElement) => T, onReady: (c: T | null) => void, deps: unknown[]) {
  const ref = useRef<HTMLDivElement>(null);
  const ready = useRef(onReady);
  ready.current = onReady;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const chart = make(el);
    ready.current(chart);
    let frame = 0;
    const ro = typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(() => {
          cancelAnimationFrame(frame);
          frame = requestAnimationFrame(() => chart.resize());
        })
      : null;
    ro?.observe(el);
    return () => {
      ro?.disconnect();
      cancelAnimationFrame(frame);
      ready.current(null);
      chart.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return ref;
}

export function HelicorderView({ client, timeZone, label, className, style, onReady }: Common & { onReady: (h: Helicorder | null) => void }) {
  const ref = useChart((el) => new Helicorder(el, { client, timeZone, label }), onReady, [client, timeZone]);
  return <div ref={ref} className={className} style={{ position: "relative", ...style }} />;
}

export function SeismogramView({
  client,
  timeZone,
  label,
  className,
  style,
  onReady,
  options,
}: Common & { onReady: (s: Seismogram | null) => void; options?: Omit<SeismogramOptions, "client" | "timeZone" | "label"> }) {
  const ref = useChart((el) => new Seismogram(el, { client, timeZone, label, ...options }), onReady, [client, timeZone]);
  return <div ref={ref} className={className} style={{ position: "relative", ...style }} />;
}

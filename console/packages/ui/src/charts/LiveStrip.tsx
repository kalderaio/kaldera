import { useEffect, useRef, useState } from "react";
import type uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { format, intlTag, useDisplayZone } from "@openkaldera/i18n";
import { uiMessages } from "../messages";
import { useThemeTick } from "../theme";

/** Data for one strip: x in seconds, and min/max per point (null breaks the line). */
export type LiveStripData = { x: number[]; min: (number | null)[]; max: (number | null)[] };

/** Drawing is pushed, not rendered: the page's animation loop calls draw() at most once per frame. */
export type LiveStripHandle = {
  draw: (data: LiveStripData, start: number, end: number) => void;
  /** Width in device pixels: the number of columns worth drawing. */
  columns: () => number;
  /** False while the strip is well outside the viewport: the caller skips drawing it (buffering continues). */
  visible: () => boolean;
};

/**
 * One channel of a stacked, scrolling waveform view (a uPlot canvas). It never re-renders for new data: the
 * caller decimates and calls draw(), so many strips at 60 frames a second cost no React work. The canvas is an
 * image with a name; the page provides the text alternative.
 */
export function LiveStrip({
  label,
  describedBy,
  height = 96,
  showTimeAxis = false,
  compact = false,
  timeZone: own,
  onHandle,
}: {
  label: string;
  /** id of the element that describes the strip (its latest values). */
  describedBy?: string;
  height?: number;
  showTimeAxis?: boolean;
  /** No amplitude axis labels (the page shows the peak as text); for many channels at a small height. */
  compact?: boolean;
  /** The zone of the volcano the channel is on, for the times when the page is not about it. */
  timeZone?: string;
  /** Receives the drawing handle when ready, and null on unmount. */
  onHandle: (h: LiveStripHandle | null) => void;
}) {
  const timeZone = useDisplayZone(own);
  const host = useRef<HTMLDivElement>(null);
  const plot = useRef<uPlot | null>(null);
  const [width, setWidth] = useState(0);
  const visible = useRef(true);
  const themeTick = useThemeTick();
  const axisHeight = showTimeAxis ? 28 : 0;

  // Offscreen strips are not redrawn. The margin starts drawing a little before a strip scrolls into view.
  useEffect(() => {
    const el = host.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) visible.current = e.isIntersecting;
    }, { rootMargin: "200px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    const el = host.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = Math.floor(entries[0]?.contentRect.width ?? 0);
      if (w > 0) setWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = host.current;
    if (!el || width === 0) return;
    const css = getComputedStyle(document.documentElement);
    const token = (n: string, fallback: string) => css.getPropertyValue(n).trim() || fallback;
    const accent = token("--c-accent", "#0b5cad");
    const muted = token("--c-fg-muted", "#555e6b");
    const grid = token("--c-line", "#dde1e7");
    const font = "11px Inter Variable, system-ui, sans-serif";
    const time = new Intl.DateTimeFormat(intlTag(), { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZone });
    // A compact form ("1M", "-500K") fits the fixed axis width, keeping every strip aligned on the shared time axis.
    // en-GB writes a million as "1m", which reads as milli on a measurement axis; use "1M" for English.
    const tag = intlTag();
    const amplitude = new Intl.NumberFormat(tag === "en-GB" ? "en-US" : tag, { notation: "compact", maximumFractionDigits: 1 });
    const opts: uPlot.Options = {
      width,
      // The same padding on every strip, so a time label at the right edge does not narrow only the bottom one.
      padding: [8, 16, 0, 0],
      height: height + axisHeight,
      series: [
        {},
        { label: format(uiMessages, "tableMin"), stroke: accent, width: 1, spanGaps: false },
        { label: format(uiMessages, "tableMax"), stroke: accent, width: 1, spanGaps: false },
      ],
      bands: [{ series: [2, 1], fill: accent + "40" }],
      legend: { show: false },
      cursor: { show: false },
      select: { show: false, left: 0, top: 0, width: 0, height: 0 },
      scales: { x: { time: true, auto: false } },
      axes: [
        {
          stroke: muted,
          font,
          grid: { stroke: grid, width: 1 },
          ticks: { show: showTimeAxis, stroke: grid, width: 1 },
          size: axisHeight,
          values: showTimeAxis ? (_u, ticks) => ticks.map((t) => time.format(t * 1000)) : () => [],
        },
        {
          stroke: muted,
          font,
          // Density applies to every strip at once, so a compact view (no labels) can drop the gutter and stay aligned.
          size: compact ? 4 : 64,
          grid: { show: !compact, stroke: grid, width: 1 },
          ticks: { show: !compact, stroke: grid, width: 1 },
          values: compact ? () => [] : (_u, ticks) => ticks.map((v) => amplitude.format(v)),
        },
      ],
    };
    let cancelled = false;
    let u: uPlot | null = null;
    import("uplot")
      .then(({ default: UPlot }) => {
        if (cancelled) return;
        try {
          u = new UPlot({ ...opts, tzDate: (ts) => UPlot.tzDate(new Date(ts * 1000), timeZone) }, [[], [], []], el);
        } catch {
          u = null; // no 2D canvas (a test DOM): the text alternative still works
        }
        plot.current = u;
      })
      .catch(() => {
        plot.current = null;
      });
    return () => {
      cancelled = true;
      u?.destroy();
      plot.current = null;
    };
  }, [width, height, axisHeight, showTimeAxis, compact, timeZone, themeTick]);

  useEffect(() => {
    const h: LiveStripHandle = {
      draw: (d, start, end) => {
        const u = plot.current;
        if (!u) return;
        u.batch(() => {
          u.setData([d.x, d.min, d.max] as unknown as uPlot.AlignedData, false);
          u.setScale("x", { min: start, max: end });
        });
      },
      columns: () => Math.max(1, Math.round(width * (window.devicePixelRatio || 1))),
      visible: () => visible.current,
    };
    onHandle(h);
    return () => onHandle(null);
  }, [onHandle, width]);

  return <div ref={host} role="img" aria-label={label} aria-describedby={describedBy} style={{ height: height + axisHeight }} className="w-full" />;
}

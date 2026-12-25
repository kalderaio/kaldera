/** Shared pieces of the analysis panels: an empty state, figures, a mini trace and loading windows into the worker. */
import { useEffect, useState, type ReactNode } from "react";
import clsx from "clsx";
import { dataKey, FINAL_AFTER_MS, type WaveClient } from "@openkaldera/wavecharts";

export function PanelNote({ title, body, children }: { title: string; body?: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 p-[var(--d-pad)] text-sm">
      <p className="font-medium text-fg">{title}</p>
      {body && <p className="text-fg-muted">{body}</p>}
      {children}
    </div>
  );
}

export function Figure({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "accent" | "muted" }) {
  return (
    <div className="min-w-0 rounded-md bg-surface-2 px-2 py-1 leading-tight">
      <div className="truncate text-xs text-fg-muted">{label}</div>
      <div className={clsx("text-sm font-semibold tabular-nums", tone === "accent" ? "text-accent" : tone === "muted" ? "text-fg-muted" : "text-fg")}>{value}</div>
      {sub && <div className="truncate text-xs tabular-nums text-fg-muted">{sub}</div>}
    </div>
  );
}

/** An SVG path through samples (start ms, step ms) scaled to [-1, 1], across [t0, t1] in a w × h box. */
export function linePath(y: ArrayLike<number>, start: number, stepMs: number, t0: number, t1: number, w: number, h: number, gain = 1): string {
  let d = "";
  const span = t1 - t0 || 1;
  for (let i = 0; i < y.length; i++) {
    const x = ((start + i * stepMs - t0) / span) * w;
    if (x < -1 || x > w + 1) continue;
    const v = h / 2 - Math.max(-1, Math.min(1, y[i]! * gain)) * (h / 2) * 0.9;
    d += `${d ? "L" : "M"}${x.toFixed(1)},${v.toFixed(1)}`;
  }
  return d;
}

/** Min/max columns as vertical strokes, scaled by `peak`. */
export function columnsPath(min: ArrayLike<number>, max: ArrayLike<number>, peak: number, w: number, h: number): string {
  let d = "";
  const n = min.length;
  const s = peak > 0 ? (h / 2) * 0.92 / peak : 0;
  for (let i = 0; i < n; i++) {
    const lo = min[i]!;
    const hi = max[i]!;
    if (Number.isNaN(lo)) continue;
    const x = ((i + 0.5) / n) * w;
    d += `M${x.toFixed(1)},${(h / 2 - hi * s).toFixed(1)}L${x.toFixed(1)},${(h / 2 - lo * s + 0.5).toFixed(1)}`;
  }
  return d;
}

/**
 * Fetches the windows into the worker (cached), then reports them ready; a new list starts again. Returns the
 * number of windows that could not be loaded, or null while loading.
 */
export function useLoaded(client: WaveClient, windows: { sid: string; t0: number; t1: number }[]): number | null {
  const key = windows.map((w) => `${w.sid}|${Math.round(w.t0)}|${Math.round(w.t1)}`).join(",");
  const [failed, setFailed] = useState<{ key: string; n: number } | null>(null);
  useEffect(() => {
    let live = true;
    const now = Date.now();
    void Promise.allSettled(
      windows.map((w) => {
        const t0 = Math.floor(w.t0);
        const t1 = Math.ceil(w.t1);
        return client.cacheEnabled ? client.fetchWaveformCached(dataKey(w.sid), w.sid, t0, t1, t1 + FINAL_AFTER_MS < now) : client.fetchWaveform(dataKey(w.sid), w.sid, t0, t1);
      }),
    ).then((rs) => {
      if (live) setFailed({ key, n: rs.filter((r) => r.status === "rejected" || (r.value as { samples: number }).samples === 0).length });
    });
    return () => {
      live = false;
    };
  }, [client, key]); // eslint-disable-line react-hooks/exhaustive-deps
  return failed?.key === key ? failed.n : null;
}

/** A panel without sections: compact padding and gaps. */
export const PANEL_BODY = "flex flex-col gap-[var(--d-gap-s)] p-[var(--d-pad)] text-sm";
/** The always-visible head of a panel with sections: its figures, actions and warnings, above the PanelSections. */
export const PANEL_TOP = "flex flex-col gap-[var(--d-gap-s)] border-b border-line p-[var(--d-pad)]";
/** A list row of a panel: 24 px, tabular figures. */
export const ROW = "flex h-6 items-center gap-1.5 text-xs leading-none tabular-nums";
/** A two-way choice in a panel (segmented). */
export const SEGMENT = "inline-flex rounded-md bg-surface-2 p-0.5";
export const segmentItem = (on: boolean) => clsx("h-6 rounded px-2 text-xs font-semibold", on ? "bg-surface text-fg shadow-sm" : "text-fg-muted hover:text-fg");

export const signed = (v: number, digits = 0) => `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(v).toFixed(digits)}`;

import { useEffect, useRef, useState, type ReactNode } from "react";
import { formatDateTime, formatDay, formatNumber, zoneTicks } from "@openkaldera/app-sdk";
import { Badge, FigureButton } from "@openkaldera/ui";
import { FRAME_ROI, type Roi, type Sample } from "../api/schemas";
import { useTT, type TT } from "./frame";

export function useWidth<T extends HTMLElement>(fallback = 640) {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof ResizeObserver === "undefined") {
      setW(fallback);
      return;
    }
    const ro = new ResizeObserver((e) => setW(Math.floor(e[0]?.contentRect.width ?? 0)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [fallback]);
  return [ref, w] as const;
}

export const num = (v: number, digits = 0) => {
  const r = Number(v.toFixed(digits));
  return formatNumber(r === 0 ? 0 : r, { maximumFractionDigits: digits, minimumFractionDigits: 0 });
};
export const degC = (v: number | null | undefined, digits = 0) => (v === null || v === undefined ? "—" : `${num(v, digits)} °C`);
export const mw = (v: number | null | undefined, digits = 1) => (v === null || v === undefined ? "—" : `${num(v, digits)} MW`);
export const when = (iso: string) => formatDateTime(iso, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export const clock = (iso: string) => formatDateTime(iso, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export const dayText = (iso: string) => formatDateTime(iso, { day: "numeric", month: "short" });
/** A day of the energy totals, which are kept per UTC day. */
export const utcDay = (day: string) => formatDay(day, { day: "numeric", month: "short" });

/** Round axis steps: 1, 2 or 5 × 10ⁿ, about n per axis. */
export function niceTicks(lo: number, hi: number, n = 4): number[] {
  if (!(hi > lo)) return [lo];
  const raw = (hi - lo) / n;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = (raw / p < 1.5 ? 1 : raw / p < 3.5 ? 2 : raw / p < 7.5 ? 5 : 10) * p;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step - 1e-6) * step; v <= hi + step * 1e-6; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}

/** Time ticks at whole hours or days, about n across. */
export function timeTicks(t0: number, t1: number, n = 5): number[] {
  const H = 3_600_000;
  const steps = [H, 2 * H, 3 * H, 6 * H, 12 * H, 24 * H, 2 * 24 * H, 7 * 24 * H, 14 * 24 * H, 30 * 24 * H];
  const step = steps.find((s) => (t1 - t0) / s <= n) ?? steps[steps.length - 1]!;
  return zoneTicks(t0, t1, step);
}

export type RoiState = "hot" | "anomalous" | "normal" | "none";
export function roiState(roi: Pick<Roi, "metric" | "threshold_c">, s: Sample | null): RoiState {
  if (!s) return "none";
  if (roi.threshold_c !== null && metricOf(s, roi.metric) >= roi.threshold_c) return "hot";
  return s.anomalous ? "anomalous" : "normal";
}
export const metricOf = (s: Sample, m: Roi["metric"]) => (m === "max" ? s.max_c : m === "p95" ? s.p95_c : s.mean_c);
export const STATE_COLOR: Record<RoiState, string> = { hot: "var(--c-bad)", anomalous: "var(--c-warn)", normal: "var(--th-roi)", none: "var(--c-fg-subtle)" };
export const roiName = (t: TT, roi: Pick<Roi, "id" | "label">) => (roi.id === FRAME_ROI ? t("wholeFrame") : roi.label || roi.id);

/** A temperature on the ironbow ramp between lo and hi. */
export function rampColor(c: number, lo: number, hi: number): string {
  const f = hi > lo ? Math.max(0, Math.min(1, (c - lo) / (hi - lo))) : 0;
  return `var(--th-ramp-${Math.min(5, 1 + Math.floor(f * 5))})`;
}

export function Panel({ title, actions, children, id, className = "" }: { title: string; actions?: ReactNode; children: ReactNode; id?: string; className?: string }) {
  return (
    <section aria-labelledby={id} className={`min-w-0 rounded-xl border border-line bg-surface p-[min(1rem,var(--d-pad))] shadow-card ${className}`}>
      <div className="mb-[var(--d-gap-s)] flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={id} className="type-heading text-fg">{title}</h2>
        <div data-figure-actions className="flex flex-wrap items-center gap-2 empty:hidden">
          {actions}
          <FigureButton title={title} />
        </div>
      </div>
      {children}
    </section>
  );
}

export function LevelBadge({ level }: { level: "watch" | "warning" }) {
  const t = useTT();
  return <Badge tone={level === "warning" ? "bad" : "warn"}>{t(`level_${level}`)}</Badge>;
}

export function StateBadge({ state }: { state: RoiState }) {
  const t = useTT();
  const tone = state === "hot" ? "bad" : state === "anomalous" ? "warn" : state === "normal" ? "ok" : "neutral";
  return <Badge tone={tone}>{t(`rs_${state}`)}</Badge>;
}

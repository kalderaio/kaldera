import { useEffect, useRef, useState, type ReactNode } from "react";
import { formatNumber } from "@openkaldera/app-sdk";
import { Badge, FigureButton } from "@openkaldera/ui";
import type { Quality, SampleState } from "../api/schemas";
import { useGT } from "./frame";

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
export const td = (v: number) => `${num(v)} t/d`;
export const ratio = (v: number | null | undefined, digits = 2) => (v === null || v === undefined ? "—" : num(v, digits));

/** Round axis steps: 1, 2 or 5 × 10ⁿ, about n per axis. */
export function niceTicks(lo: number, hi: number, n = 4): number[] {
  if (!(hi > lo)) return [lo];
  const raw = (hi - lo) / n;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = (raw / p < 1.5 ? 1 : raw / p < 3.5 ? 2 : raw / p < 7.5 ? 5 : 10) * p;
  const out: number[] = [];
  for (let v = Math.floor(lo / step + 1e-6) * step; v < hi + step - step * 1e-6; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}

const QUALITY_TONE = { good: "ok", fair: "warn", poor: "bad" } as const;
export const QUALITY_COLOR: Record<Quality, string> = { good: "var(--c-ok)", fair: "var(--c-warn)", poor: "var(--c-bad)" };

export function QualityBadge({ q }: { q: Quality }) {
  const t = useGT();
  return <Badge tone={QUALITY_TONE[q]}>{t(`q_${q}`)}</Badge>;
}

export function LevelBadge({ level }: { level: "watch" | "warning" }) {
  const t = useGT();
  return <Badge tone={level === "warning" ? "bad" : "warn"}>{t(`level_${level}`)}</Badge>;
}

export function SampleBadge() {
  const t = useGT();
  return <Badge tone="info">{t("sampleData")}</Badge>;
}

const STATE_TONE: Record<SampleState, "ok" | "warn" | "info" | "neutral" | "bad"> = { collected: "neutral", in_transit: "info", at_lab: "warn", analysed: "ok", discarded: "bad" };
export function SampleStateBadge({ s }: { s: SampleState }) {
  const t = useGT();
  return <Badge tone={STATE_TONE[s]}>{t(`st_${s}`)}</Badge>;
}

export const INSTRUMENT_STATE_COLOR: Record<string, string> = { ok: "var(--c-ok)", stale: "var(--c-warn)", offline: "var(--c-bad)", inactive: "var(--c-fg-subtle)", field: "var(--c-info)", night: "var(--c-fg-subtle)" };

/** A column density on the SO2 ramp, relative to the profile's peak. */
export function columnColor(v: number, peak: number): string {
  const f = peak > 0 ? Math.max(0, Math.min(1, v / peak)) : 0;
  return `var(--gs-col-${Math.min(5, 1 + Math.floor(f * 5))})`;
}

/** Fumarole temperatures: cool to hot on a fixed scale, 80 to 600 °C. */
export const TEMP_STOPS = [100, 200, 300, 400, 500] as const;
export function tempColor(c: number | null): string {
  if (c === null) return "var(--c-surface-2)";
  const i = TEMP_STOPS.findIndex((s) => c < s);
  return `var(--gs-col-${i === -1 ? 5 : i + 1})`;
}

export function Panel({ title, actions, children, id }: { title: string; actions?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section aria-labelledby={id} className="min-w-0 rounded-xl border border-line bg-surface p-[min(1rem,var(--d-pad))] shadow-card">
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

/** Compass bearing as text, e.g. 252° WSW. */
export function bearingText(deg: number): string {
  const pts = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
  return `${Math.round(deg)}° ${pts[Math.round(((deg % 360) + 360) % 360 / 22.5) % 16]}`;
}

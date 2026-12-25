/**
 * Noise by time of day: the median PSD of each half hour of the day (rows) at every period (columns), so cultural
 * noise shows as a daytime band at short periods. Relative mode colours each cell by its departure from the period's
 * median over the day; absolute mode by its level.
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { formatNumber, useT } from "@openkaldera/app-sdk";
import type { NoisePpsd } from "@openkaldera/sdk";
import { noiseMessages } from "./messages";
import { decadeTicks, diverging, logX, nearestIndex, periodRange, periodText, rgb, sequential, useWidth } from "./plot";

const M = { top: 8, right: 12, bottom: 30, left: 46 };

export type TodMode = "relative" | "absolute";

function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Rows rotated to the shown zone (shift in half hours) and the colour of each cell, with the scale's limits. */
export function todCells(rows: (number | null)[][], shift: number, mode: TodMode): { cells: (number | null)[][]; lo: number; hi: number } {
  const n = rows.length;
  const rotated = Array.from({ length: n }, (_, h) => rows[(((h - shift) % n) + n) % n]!);
  const cols = rotated[0]?.length ?? 0;
  const ref: (number | null)[] = [];
  for (let j = 0; j < cols; j++) ref.push(mode === "relative" ? median(rotated.map((r) => r[j]).filter((v): v is number => v !== null)) : 0);
  const cells = rotated.map((r) => r.map((v, j) => (v === null || ref[j] === null ? null : v - ref[j]!)));
  const all = cells.flat().filter((v): v is number => v !== null).sort((a, b) => a - b);
  if (all.length === 0) return { cells, lo: 0, hi: 1 };
  const q = (p: number) => all[Math.min(all.length - 1, Math.floor(p * (all.length - 1)))]!;
  if (mode === "relative") {
    const m = Math.max(3, Math.abs(q(0.02)), Math.abs(q(0.98)));
    return { cells, lo: -m, hi: m };
  }
  return { cells, lo: q(0.02), hi: Math.max(q(0.98), q(0.02) + 1) };
}

export function TimeOfDayChart({ data, height, mode, shift, zone }: { data: NoisePpsd; height: number; mode: TodMode; shift: number; zone: string }) {
  const t = useT(noiseMessages);
  const [wrap, width] = useWidth<HTMLDivElement>(480);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState<{ h: number; j: number } | null>(null);
  const descId = useId();
  const { periods } = data;
  const range = periodRange(periods, data.time_of_day) ?? [0.05, 100];
  const iw = Math.max(40, width - M.left - M.right);
  const ih = Math.max(40, height - M.top - M.bottom);
  const X = logX(range, M.left, iw);
  const { cells, lo, hi } = useMemo(() => todCells(data.time_of_day, shift, mode), [data.time_of_day, shift, mode]);
  const color = (v: number) => (mode === "relative" ? diverging((v - lo) / (hi - lo)) : sequential((v - lo) / (hi - lo)));
  const rowH = ih / Math.max(1, cells.length);

  useEffect(() => {
    const c = canvas.current;
    const ctx = c?.getContext("2d");
    if (!c || !ctx) return;
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    c.width = Math.round(iw * dpr);
    c.height = Math.round(ih * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, iw, ih);
    const step = Math.SQRT2 ** (1 / 4);
    cells.forEach((row, h) =>
      row.forEach((v, j) => {
        const p = periods[j]!;
        if (v === null || p < range[0] / step || p > range[1] * step) return;
        const x0 = X.x(p / step) - M.left;
        const x1 = X.x(p * step) - M.left;
        ctx.fillStyle = rgb(color(v));
        ctx.fillRect(x0, h * rowH, Math.max(1, x1 - x0 + 0.5), rowH + 0.5);
      }),
    );
  }, [cells, iw, ih, lo, hi, range[0], range[1], mode]); // eslint-disable-line react-hooks/exhaustive-deps

  const hours = [0, 6, 12, 18, 24];
  const cell = hover ? cells[hover.h]?.[hover.j] : null;
  const hhmm = (h: number) => `${String(Math.floor(h / 2)).padStart(2, "0")}:${h % 2 ? "30" : "00"}`;
  const empty = cells.every((r) => r.every((v) => v === null));

  return (
    <div>
      <div ref={wrap} className="relative w-full" style={{ height }}>
        <canvas ref={canvas} aria-hidden className="absolute rounded-sm" style={{ left: M.left, top: M.top, width: iw, height: ih }} />
        <svg
          role="img"
          aria-label={t("todLabel", { zone })}
          aria-describedby={descId}
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          className="absolute inset-0 block"
          onPointerMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            const px = e.clientX - r.left;
            const py = e.clientY - r.top;
            if (px < M.left || px > M.left + iw || py < M.top || py > M.top + ih) return setHover(null);
            setHover({ h: Math.min(cells.length - 1, Math.floor((py - M.top) / rowH)), j: nearestIndex(periods, X.inv(px)) });
          }}
          onPointerLeave={() => setHover(null)}
        >
          {decadeTicks(range).map((p) => (
            <g key={p}>
              <line x1={X.x(p)} x2={X.x(p)} y1={M.top} y2={M.top + ih} stroke="var(--c-line)" strokeOpacity={0.5} />
              <text x={X.x(p)} y={M.top + ih + 14} textAnchor="middle" fontSize={12} fill="var(--c-fg-muted)">{periodText(p)}</text>
            </g>
          ))}
          {hours.map((h) => (
            <g key={h}>
              <line x1={M.left - 3} x2={M.left} y1={M.top + (h / 24) * ih} y2={M.top + (h / 24) * ih} stroke="var(--c-fg-muted)" />
              <text x={M.left - 5} y={M.top + (h / 24) * ih + 4} textAnchor="end" fontSize={12} fill="var(--c-fg-muted)">{`${String(h).padStart(2, "0")}h`}</text>
            </g>
          ))}
          <rect x={M.left} y={M.top} width={iw} height={ih} fill="none" stroke="var(--c-line)" />
          {empty && (
            <text x={M.left + iw / 2} y={M.top + ih / 2} textAnchor="middle" fontSize={12} fill="var(--c-fg-muted)">{t("todEmpty")}</text>
          )}
          <text x={M.left + iw} y={height - 2} textAnchor="end" fontSize={12} fill="var(--c-fg-muted)">{t("axisPeriod")}</text>
          <text x={4} y={height - 2} fontSize={12} fill="var(--c-fg-muted)">{zone}</text>
        </svg>
        {hover && cell !== null && cell !== undefined && (
          <div aria-live="polite" className="pointer-events-none absolute top-2 right-3 z-10 rounded-md border border-line bg-surface px-2 py-1 text-xs tabular-nums shadow-card">
            <div className="font-semibold text-fg">{t("todRead", { time: hhmm(hover.h), p: periodText(periods[hover.j]!) })}</div>
            <div className="text-fg-muted">{mode === "relative" ? t("todReadRelative", { v: formatNumber(cell, { maximumFractionDigits: 1, signDisplay: "exceptZero" }) }) : t("readMedian", { v: formatNumber(cell, { maximumFractionDigits: 1 }) })}</div>
          </div>
        )}
      </div>
      <p id={descId} className="sr-only">{t("todDescription")}</p>
      <div className="mt-2 flex items-center gap-2 text-xs text-fg-muted">
        <span className="tabular-nums">{formatNumber(lo, { maximumFractionDigits: 0, signDisplay: mode === "relative" ? "exceptZero" : "auto" })}</span>
        <span aria-hidden className="inline-block h-2.5 w-24 rounded-sm" style={{ background: `linear-gradient(to right, ${[0, 0.25, 0.5, 0.75, 1].map((v) => rgb(mode === "relative" ? diverging(v) : sequential(v))).join(",")})` }} />
        <span className="tabular-nums">{formatNumber(hi, { maximumFractionDigits: 0, signDisplay: mode === "relative" ? "exceptZero" : "auto" })}</span>
        <span>{mode === "relative" ? t("todScaleRelative") : t("todScaleAbsolute")}</span>
      </div>
    </div>
  );
}

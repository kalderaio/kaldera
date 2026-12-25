/**
 * The probabilistic PSD: per period, how often each 1 dB level occurred (the heat), with Peterson's low and high noise
 * models, the median and mode, and the hour still open. A crosshair follows the pointer or the arrow keys.
 */
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { formatNumber, useT } from "@openkaldera/app-sdk";
import type { NoiseGrid, NoisePpsd } from "@openkaldera/sdk";
import { noiseMessages } from "./messages";
import { decadeTicks, gridPath, logX, nearestIndex, periodRange, periodText, rgb, sequential, useWidth } from "./plot";

const M = { top: 8, right: 12, bottom: 30, left: 46 };

/** The dB range worth showing: the data and the models over the shown periods, in whole tens. */
export function dbRange(periods: number[], range: [number, number], series: NoiseGrid[], lo = -200, hi = -50): [number, number] {
  let a = Infinity;
  let b = -Infinity;
  for (const s of series)
    s.forEach((v, i) => {
      if (v === null || periods[i]! < range[0] || periods[i]! > range[1]) return;
      a = Math.min(a, v);
      b = Math.max(b, v);
    });
  if (!Number.isFinite(a)) return [lo, hi];
  return [Math.max(lo, Math.floor((a - 8) / 10) * 10), Math.min(hi, Math.ceil((b + 8) / 10) * 10)];
}

export function PpsdChart({ data, height }: { data: NoisePpsd; height: number }) {
  const t = useT(noiseMessages);
  const [wrap, width] = useWidth<HTMLDivElement>(480);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const descId = useId();
  const { periods, nlnm, nhnm, summary, histogram, live } = data;
  const range = periodRange(periods, [summary.median, live?.db ?? []]) ?? [0.05, 100];
  const db = dbRange(periods, range, [summary.p10, summary.p90, live?.db ?? [], nlnm.map((v, i) => (v !== null && periods[i]! >= range[0] ? v : null))]);
  const iw = Math.max(40, width - M.left - M.right);
  const ih = Math.max(40, height - M.top - M.bottom);
  const X = logX(range, M.left, iw);
  const y = (v: number) => M.top + ((db[1] - v) / (db[1] - db[0])) * ih;

  // Each period's histogram as shares of its segments; the colour scale tops out at the largest share.
  const shares = useMemo(() => {
    let top = 0;
    const rows = histogram.map((r) => {
      const total = r.c.reduce((a, b) => a + b, 0);
      const s = r.c.map((c) => (total ? c / total : 0));
      for (const v of s) top = Math.max(top, v);
      return { o: r.o, s };
    });
    return { rows, top: top || 1 };
  }, [histogram]);

  useEffect(() => {
    const c = canvas.current;
    const ctx = c?.getContext("2d");
    if (!c || !ctx) return;
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    c.width = Math.round(iw * dpr);
    c.height = Math.round(ih * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, iw, ih);
    const step = Math.SQRT2 ** (1 / 4); // half of an eighth octave on each side
    shares.rows.forEach((r, i) => {
      const p = periods[i]!;
      if (p < range[0] / step || p > range[1] * step) return;
      const x0 = X.x(p / step) - M.left;
      const x1 = X.x(p * step) - M.left;
      r.s.forEach((v, k) => {
        if (v <= 0) return;
        const lvl = data.db_min + r.o + k;
        if (lvl + 1 < db[0] || lvl > db[1]) return;
        ctx.fillStyle = rgb(sequential(0.15 + 0.85 * Math.sqrt(v / shares.top)));
        const ya = y(lvl + 1) - M.top;
        const yb = y(lvl) - M.top;
        ctx.fillRect(x0, ya, Math.max(1, x1 - x0 + 0.5), Math.max(1, yb - ya + 0.5));
      });
    });
  }, [shares, iw, ih, range[0], range[1], db[0], db[1]]); // eslint-disable-line react-hooks/exhaustive-deps

  const dbTicks: number[] = [];
  for (let v = Math.ceil(db[0] / 20) * 20; v <= db[1]; v += 20) dbTicks.push(v);
  const idx = cursor === null ? null : nearestIndex(periods, cursor);
  const at = (g: NoiseGrid) => (idx === null ? null : (g[idx] ?? null));
  const fmt = (v: number | null) => (v === null ? "–" : formatNumber(v, { maximumFractionDigits: 1 }));
  const onKey = (e: KeyboardEvent) => {
    const step = e.shiftKey ? 2 : 2 ** (1 / 8);
    const c = cursor ?? Math.sqrt(range[0] * range[1]);
    if (e.key === "ArrowRight") setCursor(Math.min(range[1], c * step));
    else if (e.key === "ArrowLeft") setCursor(Math.max(range[0], c / step));
    else if (e.key === "Escape") setCursor(null);
    else return;
    e.preventDefault();
  };
  const median = gridPath(periods, summary.median, X.x, y, range);
  const mode = gridPath(periods, summary.mode, X.x, y, range);
  const liveD = live ? gridPath(periods, live.db, X.x, y, range) : "";
  const cx = cursor === null ? 0 : X.x(cursor);

  return (
    <div>
      <div ref={wrap} className="relative w-full" style={{ height }}>
        <canvas ref={canvas} aria-hidden className="absolute rounded-sm" style={{ left: M.left, top: M.top, width: iw, height: ih }} />
        <svg
          role="img"
          aria-label={t("ppsdLabel", { sid: data.sid, segments: summary.segments })}
          aria-describedby={descId}
          tabIndex={0}
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          className="absolute inset-0 block rounded-sm focus-visible:outline-2 focus-visible:outline-accent"
          onPointerMove={(e) => {
            const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
            setCursor(px >= M.left && px <= M.left + iw ? X.inv(px) : null);
          }}
          onPointerLeave={() => setCursor(null)}
          onKeyDown={onKey}
          onBlur={() => setCursor(null)}
        >
          {decadeTicks(range).map((p) => (
            <g key={p}>
              <line x1={X.x(p)} x2={X.x(p)} y1={M.top} y2={M.top + ih} stroke="var(--c-line)" strokeOpacity={0.6} />
              <text x={X.x(p)} y={M.top + ih + 14} textAnchor="middle" fontSize={12} fill="var(--c-fg-muted)">{periodText(p)}</text>
            </g>
          ))}
          {dbTicks.map((v) => (
            <g key={v}>
              <line x1={M.left} x2={M.left + iw} y1={y(v)} y2={y(v)} stroke="var(--c-line)" strokeOpacity={0.6} />
              <text x={M.left - 4} y={y(v) + 4} textAnchor="end" fontSize={12} fill="var(--c-fg-muted)">{v}</text>
            </g>
          ))}
          <rect x={M.left} y={M.top} width={iw} height={ih} fill="none" stroke="var(--c-line)" />
          <path d={gridPath(periods, nlnm, X.x, y, range)} fill="none" stroke="var(--c-fg-muted)" strokeWidth={1.5} strokeDasharray="6 3" />
          <path d={gridPath(periods, nhnm, X.x, y, range)} fill="none" stroke="var(--c-fg-muted)" strokeWidth={1.5} strokeDasharray="6 3" />
          {mode && <path d={mode} fill="none" stroke="var(--c-surface)" strokeWidth={1.25} strokeDasharray="2 2" />}
          {median && (
            <>
              <path d={median} fill="none" stroke="var(--c-surface)" strokeWidth={4} strokeLinejoin="round" />
              <path d={median} fill="none" stroke="var(--c-fg)" strokeWidth={2} strokeLinejoin="round" />
            </>
          )}
          {liveD && <path d={liveD} fill="none" stroke="var(--c-warn)" strokeWidth={2} strokeDasharray="5 3" strokeLinejoin="round" />}
          <text x={M.left + iw} y={height - 2} textAnchor="end" fontSize={12} fill="var(--c-fg-muted)">{t("axisPeriod")}</text>
          <text x={4} y={height - 2} fontSize={12} fill="var(--c-fg-muted)">{t("axisDb")}</text>
          {cursor !== null && <line x1={cx} x2={cx} y1={M.top} y2={M.top + ih} stroke="var(--c-fg)" strokeOpacity={0.7} pointerEvents="none" />}
        </svg>
        {idx !== null && (
          <div
            aria-live="polite"
            className="pointer-events-none absolute top-2 z-10 rounded-md border border-line bg-surface px-2 py-1 text-xs tabular-nums shadow-card"
            style={cx > width / 2 ? { right: width - cx + 8 } : { left: cx + 8 }}
          >
            <div className="font-semibold text-fg">{t("readPeriod", { p: periodText(periods[idx]!), f: formatNumber(1 / periods[idx]!, { maximumSignificantDigits: 3 }) })}</div>
            <div className="text-fg-muted">{t("readMedian", { v: fmt(at(summary.median)) })}</div>
            <div className="text-fg-muted">{t("readRange", { lo: fmt(at(summary.p10)), hi: fmt(at(summary.p90)) })}</div>
            {live && <div className="text-fg-muted">{t("readLive", { v: fmt(at(live.db)) })}</div>}
            <div className="text-fg-muted">{t("readModels", { lo: fmt(at(nlnm)), hi: fmt(at(nhnm)) })}</div>
          </div>
        )}
      </div>
      <p id={descId} className="sr-only">{t("ppsdDescription")}</p>
      <div className="mt-2 flex flex-wrap items-center gap-x-[var(--d-gap)] gap-y-1 text-xs text-fg-muted">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="inline-block h-2.5 w-16 rounded-sm" style={{ background: `linear-gradient(to right, ${[0, 0.25, 0.5, 0.75, 1].map((v) => rgb(sequential(0.15 + 0.85 * v))).join(",")})` }} />
          {t("legendProbability", { top: formatNumber(shares.top * 100, { maximumFractionDigits: 0 }) })}
        </span>
        <LegendLine color="var(--c-fg)" label={t("legendMedian")} />
        <LegendLine color="var(--c-fg-muted)" dashed label={t("legendModels")} />
        {live && <LegendLine color="var(--c-warn)" dashed label={t("legendLive", { windows: live.windows })} />}
      </div>
    </div>
  );
}

export function LegendLine({ color, dashed, label }: { color: string; dashed?: boolean; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <svg aria-hidden width={18} height={6}>
        <line x1={0} x2={18} y1={3} y2={3} stroke={color} strokeWidth={2} strokeDasharray={dashed ? "4 2" : undefined} />
      </svg>
      {label}
    </span>
  );
}

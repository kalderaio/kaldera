import { useState } from "react";
import { formatDateTime, formatNumber } from "@kalderaio/app-sdk";
import type { RainEvent, Thresholds } from "../api/schemas";
import { idIntensity } from "../model/rain";
import { useWidth } from "../shared/charts";
import { useLT } from "../shared/frame";

const XS = [0.2, 0.5, 1, 2, 5, 10, 24, 48];
const YS = [1, 2, 5, 10, 20, 50, 100];

/**
 * Storms on intensity-duration axes (both logarithmic) against the watch and warning curves: each storm is a dot at
 * its duration and mean intensity; the ongoing storm is the large ringed one.
 */
export function IdChart({ events, th }: { events: RainEvent[]; th: Thresholds["id_curve"] }) {
  const t = useLT();
  const [ref, w] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const h = 260;
  const pad = { l: 44, r: 14, t: 10, b: 34 };
  const iw = Math.max(10, w - pad.l - pad.r);
  const ih = h - pad.t - pad.b;
  const lx = (v: number) => pad.l + ((Math.log10(v) - Math.log10(XS[0]!)) / (Math.log10(XS[XS.length - 1]!) - Math.log10(XS[0]!))) * iw;
  const ly = (v: number) => pad.t + ih - ((Math.log10(Math.max(v, 1)) - 0) / (Math.log10(YS[YS.length - 1]!) - 0)) * ih;
  const curve = (c: { a: number; b: number }) =>
    Array.from({ length: 40 }, (_, i) => {
      const d = XS[0]! * Math.pow(XS[XS.length - 1]! / XS[0]!, i / 39);
      return `${i ? "L" : "M"}${lx(d).toFixed(1)},${ly(Math.min(YS[YS.length - 1]!, idIntensity(c, d))).toFixed(1)}`;
    }).join("");
  const sel = hover !== null ? events[hover] : null;
  return (
    <figure className="min-w-0">
      <figcaption className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-semibold text-fg">{t("idTitle")}</span>
        <span className="flex flex-wrap gap-x-3 text-xs text-fg-muted">
          <span className="inline-flex items-center gap-1"><span aria-hidden className="inline-block h-0.5 w-4 bg-warn" />{t("alarm_watch")}</span>
          <span className="inline-flex items-center gap-1"><span aria-hidden className="inline-block h-0.5 w-4 bg-bad" />{t("alarm_warning")}</span>
          <span className="inline-flex items-center gap-1"><span aria-hidden className="inline-block size-2.5 rounded-full border-2 border-fg bg-[var(--lh-rain-3)]" />{t("idCurrent")}</span>
        </span>
      </figcaption>
      <div ref={ref} className="relative">
        {w > 0 && (
          <svg width={w} height={h} role="img" aria-label={t("idSummary", { n: events.length, current: events.some((e) => e.ongoing) ? 1 : 0 })} className="block">
            {YS.map((v) => (
              <g key={v}>
                <line x1={pad.l} x2={pad.l + iw} y1={ly(v)} y2={ly(v)} stroke="var(--c-line)" />
                <text x={pad.l - 6} y={ly(v) + 4} textAnchor="end" fontSize={12} fill="var(--c-fg-muted)">{v}</text>
              </g>
            ))}
            {XS.map((v) => (
              <g key={v}>
                <line x1={lx(v)} x2={lx(v)} y1={pad.t} y2={pad.t + ih} stroke="var(--c-line)" />
                <text x={lx(v)} y={h - 18} textAnchor="middle" fontSize={12} fill="var(--c-fg-muted)">{formatNumber(v)}</text>
              </g>
            ))}
            <text x={pad.l + iw / 2} y={h - 2} textAnchor="middle" fontSize={12} fill="var(--c-fg-muted)">{t("idAxisX")}</text>
            <text x={12} y={pad.t + ih / 2} textAnchor="middle" fontSize={12} fill="var(--c-fg-muted)" transform={`rotate(-90 12 ${pad.t + ih / 2})`}>{t("idAxisY")}</text>
            <path d={curve(th.watch)} fill="none" stroke="var(--c-warn)" strokeWidth={2} strokeDasharray="6 4" />
            <path d={curve(th.warning)} fill="none" stroke="var(--c-bad)" strokeWidth={2} />
            {events.map((e, i) => {
              const cx = lx(Math.min(Math.max(e.duration_h, XS[0]!), XS[XS.length - 1]!));
              const cy = ly(Math.min(e.mean_mm_h, YS[YS.length - 1]!));
              return (
                <g key={e.start} onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)}>
                  <circle cx={cx} cy={cy} r={14} fill="transparent" />
                  <circle cx={cx} cy={cy} r={e.ongoing ? 8 : 5} fill={e.ongoing ? "var(--lh-rain-3)" : "var(--c-fg-muted)"} fillOpacity={e.ongoing ? 1 : 0.55} stroke={e.ongoing ? "var(--c-fg)" : "var(--c-surface)"} strokeWidth={2} />
                </g>
              );
            })}
          </svg>
        )}
        {sel && (
          <div aria-hidden className="pointer-events-none absolute end-2 top-1 rounded-md border border-line bg-surface px-2 py-1 text-xs tabular-nums text-fg shadow-card">
            {t("idTip", { when: formatDateTime(sel.start, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }), mm: sel.total_mm, h: sel.duration_h, i: sel.mean_mm_h })}
          </div>
        )}
      </div>
    </figure>
  );
}

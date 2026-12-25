/**
 * The volcano drawn side-on with its ash column to scale: summit elevation, column top in metres and feet (and
 * flight level), drift direction on a compass, and the aviation colour code on the drawing. The same scale and
 * cone are used for plume observations over time (PlumeTimeline in the observations page).
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { CodeOrNil, Movement } from "../model/vona";
import { FT_PER_M } from "../model/vona";
import { fmt, useAT } from "../text";
import { CODE_COLOR, onColor, useCodeName } from "./codes";

export function useWidth(initial = 600) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(initial);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(260, Math.round(e!.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

export const ASH = { dark: "#495057", grey: "#9aa1a9", white: "#e9ecef", unknown: "#9aa1a9" } as const;

const STEPS_M = [250, 500, 1000, 2000, 2500, 5000, 10000];
const STEPS_FT = [1000, 2000, 5000, 10000, 20000, 25000, 50000];
const pick = (steps: number[], span: number, most: number) => steps.find((s) => span / s <= most) ?? steps[steps.length - 1]!;

/** The height scale: sea level at the bottom, a top that leaves room above the highest thing drawn. */
export function heightScale(summitM: number | null, topM: number | null, top: number, bottom: number) {
  const base = Math.max(summitM !== null ? summitM * 1.8 : 4000, 3000);
  const max = Math.max(base, topM !== null ? topM * 1.15 : 0);
  const step = pick(STEPS_M, max, 6);
  const yMax = Math.ceil(max / step) * step;
  const y = (m: number) => bottom - (Math.max(0, m) / yMax) * (bottom - top);
  const ticksM = Array.from({ length: Math.floor(yMax / step) + 1 }, (_, i) => i * step);
  const ftMax = yMax * FT_PER_M;
  const stepFt = pick(STEPS_FT, ftMax, 6);
  const ticksFt = Array.from({ length: Math.floor(ftMax / stepFt) + 1 }, (_, i) => i * stepFt);
  return { y, yMax, ticksM, ticksFt };
}

/** A cone with slightly concave flanks and a crater, centred on cx. */
export function conePath(cx: number, ySummit: number, ground: number, halfBase: number) {
  const c = 7;
  const l = cx - halfBase;
  const r = cx + halfBase;
  return `M${l},${ground} Q${cx - halfBase * 0.35},${ground - (ground - ySummit) * 0.25} ${cx - c},${ySummit} L${cx - c * 0.4},${ySummit + 3} L${cx + c * 0.4},${ySummit + 3} L${cx + c},${ySummit} Q${cx + halfBase * 0.35},${ground - (ground - ySummit) * 0.25} ${r},${ground} Z`;
}

export const COMPASS_DEG: Record<string, number> = { N: 0, NE: 45, E: 90, SE: 135, S: 180, SW: 225, W: 270, NW: 315 };
/** Side-on, drift with an eastward part goes right, a westward part left; north and south go right, shorter. */
export const driftSide = (m: string) => (["W", "NW", "SW"].includes(m) ? -1 : ["E", "NE", "SE"].includes(m) ? 1 : ["N", "S"].includes(m) ? 0.5 : 0);

export function Compass({ x, y, r, movement }: { x: number; y: number; r: number; movement: string }) {
  const t = useAT();
  const deg = COMPASS_DEG[movement];
  return (
    <g aria-hidden>
      <circle cx={x} cy={y} r={r} fill="var(--color-surface)" stroke="currentColor" strokeOpacity={0.5} />
      <text x={x} y={y - r - 3} fontSize={12} textAnchor="middle" fill="currentColor">
        {t("compassN")}
      </text>
      {deg !== undefined ? (
        <g transform={`rotate(${deg} ${x} ${y})`}>
          <line x1={x} y1={y + r * 0.55} x2={x} y2={y - r * 0.6} stroke="var(--color-fg)" strokeWidth={2} />
          <path d={`M${x},${y - r * 0.85} L${x - 4.5},${y - r * 0.4} L${x + 4.5},${y - r * 0.4} Z`} fill="var(--color-fg)" />
        </g>
      ) : movement === "vertical" ? (
        <>
          <circle cx={x} cy={y} r={3} fill="var(--color-fg)" />
          <circle cx={x} cy={y} r={7} fill="none" stroke="var(--color-fg)" strokeWidth={1.5} />
        </>
      ) : (
        <text x={x} y={y + 4} fontSize={12} textAnchor="middle" fill="currentColor">
          {t("compassUnknown")}
        </text>
      )}
    </g>
  );
}

export type Column = {
  kind: "height" | "unknown" | "none";
  /** Above sea level. */
  topM: number | null;
  above: boolean;
  movement: Movement;
  colour?: keyof typeof ASH;
};

export function PlumeProfile({
  summitM,
  code,
  column,
  height = 240,
  showFL = false,
  caption,
  observed,
}: {
  summitM: number | null;
  code: CodeOrNil;
  column: Column;
  height?: number;
  showFL?: boolean;
  caption?: string;
  /** A recent observation, drawn as a mark beside the column. */
  observed?: { topM: number; label: string } | null;
}) {
  const t = useAT();
  const codeName = useCodeName();
  const [ref, width] = useWidth();
  const L = 50;
  const R = 58;
  const top = 30;
  const ground = height - 20;
  const plotW = width - L - R;
  const topM = column.kind === "height" ? column.topM : null;
  const s = heightScale(summitM, Math.max(topM ?? 0, observed?.topM ?? 0) || null, top, ground);
  const summit = summitM ?? s.yMax * 0.45;
  const ySummit = s.y(summit);
  const cx = L + plotW * (driftSide(column.movement) < 0 ? 0.62 : 0.36);
  const halfBase = Math.min(plotW * 0.34, (ground - ySummit) * 2.4);
  const ft = (m: number) => Math.round((m * FT_PER_M) / 100) * 100;
  const heightText = (m: number) => {
    const parts = [t("hM", { v: fmt.num(Math.round(m / 10) * 10) }), t("hFt", { v: fmt.num(ft(m)) })];
    if (showFL) parts.push(t("hFL", { v: String(Math.round((m * FT_PER_M) / 100)).padStart(3, "0") }));
    return parts.join(" · ");
  };

  const side = driftSide(column.movement);
  const ash = ASH[column.colour ?? "grey"];
  let plume: ReactNode = null;
  let summary = "";
  const movementName = t(`mov_${column.movement}`);
  if (column.kind === "height" && topM !== null) {
    const yTop = s.y(topM);
    const wTop = Math.max(18, Math.min(46, plotW * 0.1));
    const tail = side !== 0 ? Math.min(plotW * 0.42, 190) * Math.abs(side) * Math.sign(side) : 0;
    const capH = Math.max(10, Math.min(26, (ySummit - yTop) * 0.25));
    plume = (
      <g>
        <path d={`M${cx - 5},${ySummit} L${cx - wTop / 2},${yTop + capH} L${cx + wTop / 2},${yTop + capH} L${cx + 5},${ySummit} Z`} fill={ash} fillOpacity={0.85} />
        {tail !== 0 ? (
          <path
            d={`M${cx - wTop / 2},${yTop + capH} Q${cx - wTop / 2},${yTop} ${cx},${yTop} Q${cx + tail * 0.55},${yTop - 3} ${cx + tail},${yTop + capH * 0.3} Q${cx + tail + Math.sign(tail) * 9},${yTop + capH * 0.55} ${cx + tail},${yTop + capH * 0.8} Q${cx + tail * 0.5},${yTop + capH * 1.25} ${cx + wTop / 2},${yTop + capH} Z`}
            fill={ash}
            fillOpacity={0.85}
          />
        ) : (
          <ellipse cx={cx} cy={yTop + capH / 2} rx={wTop * 0.9} ry={capH / 2 + 2} fill={ash} fillOpacity={0.85} />
        )}
        <line x1={L} x2={cx + (tail > 0 ? tail : wTop)} y1={yTop} y2={yTop} stroke="var(--color-fg)" strokeDasharray={column.above ? "2 3" : "5 3"} strokeWidth={1.25} />
        {column.above && <path d={`M${cx},${yTop - 4} l-5,6 h10 Z`} fill="var(--color-fg)" transform={`translate(0 -8)`} />}
        <text x={L + 4} y={yTop - 5} fontSize={12} fontWeight={600} fill="var(--color-fg)">
          {(column.above ? t("plumeAbove") + " " : "") + heightText(topM)}
        </text>
      </g>
    );
    summary = t("plumeAriaHeight", { height: heightText(topM), above: column.above ? t("plumeAbove") : "", movement: movementName });
  } else if (column.kind === "unknown") {
    const yTop = s.y(summit + (s.yMax - summit) * 0.45);
    plume = (
      <g>
        <path d={`M${cx - 5},${ySummit} L${cx - 16},${yTop} L${cx + 16},${yTop} L${cx + 5},${ySummit} Z`} fill="none" stroke="var(--color-fg)" strokeDasharray="4 3" />
        <text x={cx} y={yTop - 6} fontSize={12} textAnchor="middle" fill="var(--color-fg)">
          {t("plumeHeightUnknown")}
        </text>
      </g>
    );
    summary = t("plumeAriaUnknown", { movement: movementName });
  } else {
    plume = (
      <text x={cx} y={ySummit - 10} fontSize={12} textAnchor="middle" fill="currentColor">
        {t("plumeNone")}
      </text>
    );
    summary = t("plumeAriaNone");
  }
  const badgeText = codeName(code).toUpperCase();
  const badgeW = Math.max(64, badgeText.length * 8 + 18);
  const label = [caption, t("plumeAriaSummit", { height: summitM !== null ? heightText(summitM) : t("plumeSummitUnknown") }), summary, t("plumeAriaCode", { code: codeName(code) })].filter(Boolean).join(". ");

  return (
    <div ref={ref} className="w-full">
      <svg role="img" aria-label={label} width={width} height={height} className="block text-fg-muted">
        <title>{label}</title>
        {s.ticksM.map((m) => (
          <g key={`m${m}`}>
            <line x1={L} x2={width - R} y1={s.y(m)} y2={s.y(m)} stroke="currentColor" strokeOpacity={m === 0 ? 0.5 : 0.12} />
            <text x={L - 6} y={s.y(m) + 4} fontSize={12} textAnchor="end" fill="currentColor">
              {fmt.num(m)}
            </text>
          </g>
        ))}
        <text x={L - 6} y={top - 14} fontSize={12} textAnchor="end" fill="currentColor">
          {t("hMShort")}
        </text>
        {s.ticksFt.map((f) => (
          <text key={`f${f}`} x={width - R + 6} y={s.y(f / FT_PER_M) + 4} fontSize={12} fill="currentColor">
            {f >= 1000 ? t("hKft", { v: fmt.num(f / 1000) }) : fmt.num(f)}
          </text>
        ))}
        <text x={width - R + 6} y={top - 14} fontSize={12} fill="currentColor">
          {t("hFtShort")}
        </text>
        <path d={conePath(cx, ySummit, ground, halfBase)} fill="var(--color-surface-2)" stroke={CODE_COLOR[code]} strokeWidth={2.5} strokeLinejoin="round" />
        <line x1={cx + 10} x2={width - R} y1={ySummit} y2={ySummit} stroke="currentColor" strokeOpacity={0.5} strokeDasharray="1 3" />
        {summitM !== null && (
          <text x={width - R - 4} y={ySummit + 15} fontSize={12} textAnchor="end" fill="currentColor">
            {t("plumeSummit", { height: t("hM", { v: fmt.num(summitM) }) })}
          </text>
        )}
        {plume}
        {observed && (
          <g>
            <line x1={cx + 30} x2={cx + 60} y1={s.y(observed.topM)} y2={s.y(observed.topM)} stroke="var(--color-info)" strokeWidth={2} />
            <circle cx={cx + 45} cy={s.y(observed.topM)} r={4} fill="var(--color-surface)" stroke="var(--color-info)" strokeWidth={2} />
            <text x={cx + 64} y={s.y(observed.topM) + 4} fontSize={12} fill="var(--color-fg)">
              {observed.label}
            </text>
          </g>
        )}
        <g>
          <rect x={L + 6} y={top + 2} width={badgeW} height={22} rx={5} fill={CODE_COLOR[code]} />
          <text x={L + 6 + badgeW / 2} y={top + 17} fontSize={12} fontWeight={700} textAnchor="middle" fill={onColor(CODE_COLOR[code])}>
            {badgeText}
          </text>
        </g>
        {column.kind !== "none" && <Compass x={width - R - 26} y={top + 34} r={18} movement={String(column.movement)} />}
      </svg>
    </div>
  );
}

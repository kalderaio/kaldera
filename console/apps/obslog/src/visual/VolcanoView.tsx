/**
 * A post's view of the volcano: the cone as seen from the post, the plume over the summit to scale in metres above
 * it and leaning with its drift, each run of avalanches or rockfalls drawn down the flank it went, as far as it ran,
 * incandescence at the crater and cloud over the summit when it was covered. Flows on the far flank are dashed.
 */
import { useId } from "react";
import type { Activity, Direction, Plume } from "../api/schemas";
import { fmt, useOT, type OT } from "../text";
import { useWidth } from "./useWidth";
import { bearingName, DIR_DEG, flankMetres, flowEnd, heightTop, project } from "./geometry";

export type View = { summit: "clear" | "partly_covered" | "covered"; plume: Plume; activity: Activity[]; incandescence: string } | null;

export const PLUME_FILL: Record<string, string> = { white: "#f1f3f5", grey: "#adb5bd", dark_grey: "#6c757d", black: "#343a40", "": "#ced4da" };
const OPACITY: Record<string, number> = { thin: 0.5, moderate: 0.75, thick: 0.95, "": 0.75 };
export const FLOW_COLOR: Record<Activity["kind"], string> = { avalanche: "var(--c-warn)", rockfall: "#a0785a", pyroclastic_flow: "var(--c-bad)" };
const GLOW: Record<string, number> = { none: 0, weak: 0.35, moderate: 0.6, strong: 0.9 };

export function describeView(t: OT, postName: string, azimuth: number, v: View): string {
  const parts = [t("viewFrom", { post: postName, dir: t(`dir${bearingName(azimuth)}`) })];
  if (!v) return [...parts, t("viewNoEntry")].join(" ");
  parts.push(t(`summit_${v.summit}`));
  if (v.plume.observed) parts.push(v.plume.height_m !== null ? t("viewPlume", { height: fmt.num(v.plume.height_m), drift: v.plume.drift ? t(`drift_${v.plume.drift}`) : "" }) : t("viewPlumeNoHeight"));
  for (const a of v.activity) parts.push(t("viewFlow", { count: a.count, kind: t(`kind_${a.kind}`), dir: t(`dir${a.direction}`), runout: a.runout_m !== null ? fmt.num(a.runout_m) : "?" }));
  if (v.incandescence !== "none") parts.push(t(`glow_${v.incandescence}` as "glow_weak"));
  return parts.join(". ");
}

export function VolcanoView({ postName, azimuth, view, height = 260, compact = false }: { postName: string; azimuth: number; view: View; height?: number; compact?: boolean }) {
  const t = useOT();
  const uid = useId().replace(/:/g, "");
  const [ref, width] = useWidth(compact ? 320 : 560);
  const W = width;
  const H = height;
  const L = compact ? 8 : 52;
  const ground = H - 30;
  const cx = L + (W - L) / 2;
  const halfBase = Math.min((W - L) * 0.44, 340);
  const coneH = Math.min(H * 0.4, halfBase * 0.75);
  const ySummit = ground - coneH;
  const plume = view?.plume ?? null;
  const hTop = heightTop(plume?.height_m ?? null);
  const skyTop = 22;
  const yOf = (m: number) => ySummit - (m / hTop) * (ySummit - skyTop);
  const flank = flankMetres((view?.activity ?? []).map((a) => a.runout_m ?? 0));
  const leftDir = bearingName(azimuth - 90);
  const rightDir = bearingName(azimuth + 90);
  const ticks = Array.from({ length: 5 }, (_, i) => (hTop / 4) * i).filter((m) => m > 0);
  const label = describeView(t, postName, azimuth, view);

  return (
    <div ref={ref} className="w-full">
      <svg role="img" aria-label={label} width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="block max-w-full text-fg">
        <defs>
          <radialGradient id={`glow-${uid}`}>
            <stop offset="0%" stopColor="#ff922b" stopOpacity={1} />
            <stop offset="60%" stopColor="#f76707" stopOpacity={0.5} />
            <stop offset="100%" stopColor="#f76707" stopOpacity={0} />
          </radialGradient>
          <linearGradient id={`cone-${uid}`} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="var(--c-fg-muted)" stopOpacity={0.55} />
            <stop offset="100%" stopColor="var(--c-fg-muted)" stopOpacity={0.25} />
          </linearGradient>
        </defs>
        {!compact &&
          ticks.map((m) => (
            <g key={m} aria-hidden>
              <line x1={L} x2={W - 4} y1={yOf(m)} y2={yOf(m)} stroke="var(--c-line)" strokeDasharray="2 4" />
              <text x={L - 6} y={yOf(m) + 4} fontSize={12} textAnchor="end" fill="var(--c-fg-muted)">
                {t("plusMetres", { m: fmt.num(m) })}
              </text>
            </g>
          ))}
        <line x1={4} x2={W - 4} y1={ground} y2={ground} stroke="var(--c-line)" strokeWidth={1.5} aria-hidden />
        <path d={cone(cx, ySummit, ground, halfBase)} fill={`url(#cone-${uid})`} stroke="var(--c-fg-muted)" strokeWidth={1.5} aria-hidden />

        {view && GLOW[view.incandescence]! > 0 && (
          <circle cx={cx} cy={ySummit + 2} r={18 + 26 * GLOW[view.incandescence]!} fill={`url(#glow-${uid})`} opacity={GLOW[view.incandescence]} aria-hidden />
        )}

        {view?.activity.map((a, i) => {
          const p = project(a.direction, azimuth);
          const end = flowEnd(p, a.runout_m ?? flank * 0.25, flank, cx, ySummit, ground, halfBase);
          const mid = { x: cx + (end.x - cx) * 0.45 + p.side * 6, y: ySummit + (end.y - ySummit) * 0.55 };
          const anchor = end.x < cx - 4 ? "end" : end.x > cx + 4 ? "start" : "middle";
          const dx = anchor === "end" ? -6 : anchor === "start" ? 6 : 0;
          return (
            <g key={i} aria-hidden opacity={p.hidden ? 0.55 : 1}>
              <path d={`M${cx},${ySummit + 3} Q${mid.x},${mid.y} ${end.x},${end.y}`} fill="none" stroke={FLOW_COLOR[a.kind]} strokeWidth={Math.min(7, 2.5 + a.count)} strokeLinecap="round" strokeDasharray={p.hidden ? "5 5" : undefined} />
              <circle cx={end.x} cy={end.y} r={4} fill={FLOW_COLOR[a.kind]} />
              {!compact && (
                <text x={end.x + dx} y={end.y + (anchor === "middle" ? 16 : 4)} fontSize={12} textAnchor={anchor} fill="var(--c-fg)">
                  {t("flowLabel", { dir: a.direction, km: a.runout_m !== null ? fmt.num(a.runout_m / 1000, 1) : "?", count: a.count })}
                </text>
              )}
            </g>
          );
        })}

        {plume?.observed && <PlumeColumn plume={plume} cx={cx} ySummit={ySummit} yTop={plume.height_m !== null ? yOf(plume.height_m) : yOf(hTop * 0.3)} azimuth={azimuth} compact={compact} />}

        {view?.summit === "covered" && <Cloud cx={cx} cy={ySummit + 4} w={halfBase * 0.9} label={compact ? null : t("summitCoveredShort")} />}
        {view?.summit === "partly_covered" && <Cloud cx={cx + halfBase * 0.3} cy={ySummit + coneH * 0.25} w={halfBase * 0.5} label={null} />}

        <text x={8} y={ground + 20} fontSize={12} fill="var(--c-fg-muted)" aria-hidden>
          {`← ${leftDir}`}
        </text>
        <text x={W - 8} y={ground + 20} fontSize={12} textAnchor="end" fill="var(--c-fg-muted)" aria-hidden>
          {`${rightDir} →`}
        </text>
        <text x={cx} y={ground + 20} fontSize={12} textAnchor="middle" fill="var(--c-fg-muted)" aria-hidden>
          {t("lookingDir", { dir: bearingName(azimuth) })}
        </text>
        {!view && (
          <text x={cx} y={skyTop + 18} fontSize={12} textAnchor="middle" fill="var(--c-fg-muted)" aria-hidden>
            {t("viewNoEntryShort")}
          </text>
        )}
      </svg>
    </div>
  );
}

function cone(cx: number, ys: number, ground: number, hb: number) {
  const c = 9;
  return `M${cx - hb},${ground} Q${cx - hb * 0.32},${ground - (ground - ys) * 0.28} ${cx - c},${ys} L${cx - c * 0.4},${ys + 4} L${cx + c * 0.4},${ys + 4} L${cx + c},${ys} Q${cx + hb * 0.32},${ground - (ground - ys) * 0.28} ${cx + hb},${ground} Z`;
}

function PlumeColumn({ plume, cx, ySummit, yTop, azimuth, compact }: { plume: Plume; cx: number; ySummit: number; yTop: number; azimuth: number; compact: boolean }) {
  const t = useOT();
  const h = ySummit - yTop;
  const lean = plume.drift && plume.drift !== "vertical" ? Math.sin(((DIR_DEG[plume.drift as Direction] - azimuth) * Math.PI) / 180) * h * 0.7 : 0;
  const topW = Math.max(16, h * 0.32);
  const fill = PLUME_FILL[plume.colour] ?? PLUME_FILL[""];
  const d = `M${cx - 6},${ySummit} C${cx - 10},${ySummit - h * 0.4} ${cx + lean * 0.5 - topW * 0.6},${yTop + h * 0.25} ${cx + lean - topW},${yTop + 6}
    Q${cx + lean},${yTop - 10} ${cx + lean + topW},${yTop + 6} C${cx + lean * 0.5 + topW * 0.6},${yTop + h * 0.25} ${cx + 10},${ySummit - h * 0.4} ${cx + 6},${ySummit} Z`;
  return (
    <g aria-hidden>
      <path d={d} fill={fill} fillOpacity={OPACITY[plume.intensity]} stroke="var(--c-fg-muted)" strokeWidth={1} strokeDasharray={plume.height_m === null ? "4 3" : undefined} />
      {!compact && (
        <text x={cx + lean + topW + 6} y={yTop + 8} fontSize={12} fill="var(--c-fg)">
          {plume.height_m !== null ? t("plumeLabel", { m: fmt.num(plume.height_m), drift: plume.drift || "–" }) : t("plumeNoHeight")}
        </text>
      )}
    </g>
  );
}

function Cloud({ cx, cy, w, label }: { cx: number; cy: number; w: number; label: string | null }) {
  const r = w / 4;
  return (
    <g aria-hidden>
      <g fill="var(--c-surface-2)" stroke="var(--c-line)" strokeWidth={1}>
        <ellipse cx={cx - r * 1.4} cy={cy + 4} rx={r * 1.3} ry={r * 0.6} />
        <ellipse cx={cx + r * 1.3} cy={cy + 6} rx={r * 1.4} ry={r * 0.62} />
        <ellipse cx={cx} cy={cy - 4} rx={r * 1.6} ry={r * 0.8} />
      </g>
      {label && (
        <text x={cx} y={cy + 4} fontSize={12} textAnchor="middle" fill="var(--c-fg-muted)">
          {label}
        </text>
      )}
    </g>
  );
}

/** Where avalanches and rockfalls went over a period: a petal per compass point, as long as the count, with the longest run-out. */
import type { Direction } from "../api/schemas";
import { DIRECTIONS } from "../api/schemas";
import { fmt, useOT } from "../text";
import { DIR_DEG } from "./geometry";

export type DirTotal = { direction: Direction; count: number; max_runout_m: number | null };

export function CompassRose({ totals, size = 200 }: { totals: DirTotal[]; size?: number }) {
  const t = useOT();
  const c = size / 2;
  const R = c - 40;
  const most = Math.max(1, ...totals.map((d) => d.count));
  const total = totals.reduce((s, d) => s + d.count, 0);
  const by = new Map(totals.map((d) => [d.direction, d]));
  const label = total === 0 ? t("roseEmpty") : t("roseLabel", { count: total, parts: totals.map((d) => t("rosePart", { dir: t(`dir${d.direction}`), count: d.count, km: d.max_runout_m !== null ? fmt.num(d.max_runout_m / 1000, 1) : "?" })).join(", ") });
  return (
    <svg role="img" aria-label={label} width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="block max-w-full">
      {[0.33, 0.66, 1].map((k) => (
        <circle key={k} cx={c} cy={c} r={R * k} fill="none" stroke="var(--c-line)" aria-hidden />
      ))}
      {DIRECTIONS.map((d) => {
        const deg = DIR_DEG[d];
        const v = by.get(d);
        const len = v ? Math.max(0.12, v.count / most) * R : 0;
        const a = ((deg - 90) * Math.PI) / 180;
        const lx = c + Math.cos(a) * (R + 16);
        const ly = c + Math.sin(a) * (R + 16) + (v?.max_runout_m != null ? -2 : 4);
        return (
          <g key={d} aria-hidden>
            {v && (
              <path
                d={`M${c},${c} L${c + Math.cos(a - 0.26) * len},${c + Math.sin(a - 0.26) * len} A${len},${len} 0 0 1 ${c + Math.cos(a + 0.26) * len},${c + Math.sin(a + 0.26) * len} Z`}
                fill="var(--c-warn)"
                fillOpacity={0.75}
                stroke="var(--c-warn)"
              />
            )}
            <text x={lx} y={ly} fontSize={12} textAnchor="middle" fill={v ? "var(--c-fg)" : "var(--c-fg-subtle)"} fontWeight={v ? 600 : 400}>
              {d}
            </text>
            {v?.max_runout_m != null && (
              <text x={lx} y={ly + 13} fontSize={12} textAnchor="middle" fill="var(--c-fg-muted)">
                {fmt.num(v.max_runout_m / 1000, 1)}
              </text>
            )}
          </g>
        );
      })}
      <circle cx={c} cy={c} r={3} fill="var(--c-fg)" aria-hidden />
    </svg>
  );
}

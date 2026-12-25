import { useState } from "react";
import { formatDateTime } from "@openkaldera/app-sdk";
import { rainClass } from "../model/rain";
import { useWidth } from "../shared/charts";
import { useLT } from "../shared/frame";
import { mm, rainFill } from "../shared/ui";

export type MatrixRow = { id: string; label: string; values: (number | null)[] };

/**
 * Gauges by hour: each cell is the hour's rain in its intensity class, hatched where the gauge sent nothing, so a
 * storm moving across the catchments and the gaps in the record read at a glance.
 */
export function RainMatrix({ rows, from, onPick, selected }: { rows: MatrixRow[]; from: number; onPick?: (id: string) => void; selected?: string | null }) {
  const t = useLT();
  const [ref, w] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<{ r: number; c: number } | null>(null);
  const cols = Math.max(0, ...rows.map((r) => r.values.length));
  const labelW = Math.min(150, Math.max(90, w * 0.22));
  const cw = cols ? Math.max(3, (w - labelW) / cols) : 0;
  const rh = 26;
  const h = rows.length * rh + 22;
  const tip = hover ? rows[hover.r] : null;
  const tipV = tip && hover ? tip.values[hover.c] : undefined;
  return (
    <div ref={ref} className="relative min-w-0">
      {w > 0 && (
        <svg width={w} height={h} role="img" aria-label={t("matrixSummary", { gauges: rows.length, hours: cols })} className="block">
          <defs>
            <pattern id="lh-mgap" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="5" height="5" fill="var(--c-surface)" />
              <line x1="0" y1="0" x2="0" y2="5" stroke="var(--c-fg-subtle)" strokeOpacity="0.5" strokeWidth="1.5" />
            </pattern>
          </defs>
          {rows.map((r, ri) => (
            <g key={r.id}>
              <text x={0} y={ri * rh + 17} fontSize={12} fontWeight={r.id === selected ? 700 : 400} fill="var(--c-fg)">
                {r.label.length > 18 ? `${r.label.slice(0, 17)}…` : r.label}
              </text>
              {r.values.map((v, ci) => (
                <rect
                  key={ci}
                  x={labelW + ci * cw}
                  y={ri * rh + 3}
                  width={Math.max(1, cw - 1)}
                  height={rh - 6}
                  rx={cw > 8 ? 2 : 0}
                  fill={v === null ? "url(#lh-mgap)" : rainFill(rainClass(v))}
                  onPointerEnter={() => setHover({ r: ri, c: ci })}
                  onPointerLeave={() => setHover(null)}
                  onClick={() => onPick?.(r.id)}
                />
              ))}
            </g>
          ))}
          {Array.from({ length: cols }, (_, c) => c)
            .filter((c) => (from + c * 3_600_000) % (6 * 3_600_000) === 0)
            .map((c) => (
              <text key={c} x={labelW + c * cw} y={h - 4} fontSize={12} fill="var(--c-fg-muted)">
                {formatDateTime(from + c * 3_600_000, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}
              </text>
            ))}
        </svg>
      )}
      {tip && hover && (
        <div aria-hidden className="pointer-events-none absolute end-2 top-0 rounded-md border border-line bg-surface px-2 py-1 text-xs tabular-nums text-fg shadow-card">
          {tip.label} · {formatDateTime(from + hover.c * 3_600_000, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })} · {tipV === null ? t("noData") : t("valueMm", { v: mm(tipV) })}
        </div>
      )}
    </div>
  );
}

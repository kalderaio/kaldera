import { short, useWidth } from "../shared/frame";

/** From the end of the data to the forecast window: the 95 % interval shaded (to the edge when open-ended), tf
 * marked. */
export function WindowBar({ from, tf, lo, hi, label }: { from: string; tf: string | null; lo: string | null; hi: string | null; label: string }) {
  const [ref, width] = useWidth<HTMLDivElement>(280);
  const W = Math.max(160, width);
  const a = Date.parse(from);
  const b = Math.max(Date.parse(hi ?? "") || 0, Date.parse(tf ?? "") || 0, Date.parse(lo ?? "") || 0, a + 3600_000);
  const end = b + (b - a) * (hi ? 0.15 : 0.4);
  const x = (iso: string | null) => (iso ? 4 + ((Date.parse(iso) - a) / Math.max(end - a, 1)) * (W - 8) : W - 4);
  return (
    <div ref={ref} className="min-w-0">
      <svg width={W} height={34} role="img" aria-label={label} className="block">
        <line x1={4} x2={W - 4} y1={12} y2={12} stroke="var(--c-line)" strokeWidth={2} />
        <rect x={x(lo)} y={6} width={Math.max(2, x(hi) - x(lo))} height={12} rx={3} fill="var(--c-warn)" opacity={0.3} />
        {!hi && <path d={`M${W - 10},8 L${W - 4},12 L${W - 10},16`} fill="none" stroke="var(--c-warn)" strokeWidth={1.5} />}
        <line x1={x(tf)} x2={x(tf)} y1={2} y2={22} stroke="var(--c-bad)" strokeWidth={2} />
        <circle cx={4} cy={12} r={3} fill="var(--c-fg-muted)" />
        <text x={4} y={32} fontSize={12} fill="var(--c-fg-muted)">
          {short(from)}
        </text>
        <text x={Math.min(Math.max(x(tf), 150), W - 60)} y={32} fontSize={12} textAnchor="middle" fill="var(--c-bad)">
          {short(tf)}
        </text>
      </svg>
    </div>
  );
}

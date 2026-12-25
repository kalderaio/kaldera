import type { Matrix } from "../api/schemas";
import { num, short, useST, useWidth } from "../shared/frame";

const MAX = 80;

/** CC from the storage floor (pale) to 1 (deep); below the floor, not stored. */
export function ccColor(v: number | null, floor: number): string {
  if (v === null) return "var(--c-surface-2)";
  const f = Math.max(0, Math.min(1, (v - floor) / (1 - floor)));
  return `color-mix(in srgb, var(--c-accent) ${Math.round(12 + f * 88)}%, var(--c-surface))`;
}

/** The members' network CC, in time order (the latest MAX when there are more); cells at or above the linkage
 * threshold are outlined. */
export function CcHeatmap({ data }: { data: Matrix }) {
  const t = useST();
  const [ref, width] = useWidth<HTMLDivElement>(360);
  const skip = Math.max(0, data.events.length - MAX);
  const evs = data.events.slice(skip);
  const m = data.matrix.slice(skip).map((row) => row.slice(skip));
  const n = evs.length;
  const side = Math.max(120, Math.min(width - 8, 360, Math.max(160, n * 24)));
  const c = side / Math.max(n, 1);
  const thr = data.threshold ?? 1;
  const vals = m.flatMap((row, i) => row.filter((v, j) => j > i && v !== null) as number[]);
  const mean = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  const below = vals.filter((v) => v < thr).length;
  return (
    <div ref={ref} className="flex min-w-0 flex-col gap-2">
      <svg width={side} height={side} role="img" aria-label={t("matrixLabel", { n, mean: num(mean, 2), below })} className="block">
        {m.map((row, i) =>
          row.map((v, j) => (
            <rect key={`${i}-${j}`} x={j * c} y={i * c} width={c + 0.3} height={c + 0.3} fill={ccColor(v, data.floor)} stroke={v !== null && v >= thr && i !== j && c >= 6 ? "var(--c-surface)" : "none"} strokeWidth={0.5}>
              <title>{`${evs[i]!.id} × ${evs[j]!.id}: ${v === null ? "—" : num(v, 3)}`}</title>
            </rect>
          )),
        )}
      </svg>
      <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
        <span>{num(data.floor, 1)}</span>
        <span aria-hidden className="h-2.5 w-28 rounded-sm" style={{ background: `linear-gradient(to right, ${ccColor(data.floor, data.floor)}, ${ccColor(1, data.floor)})` }} />
        <span>1.0</span>
        <span>{t("matrixKey", { thr: num(thr, 2) })}</span>
        {skip > 0 && <span>{t("matrixLatest", { n: MAX, total: data.events.length })}</span>}
      </div>
      {n > 0 && (
        <p className="text-xs text-fg-muted">
          {t("matrixSpan", { first: short(evs[0]!.time), last: short(evs[n - 1]!.time) })}
        </p>
      )}
    </div>
  );
}

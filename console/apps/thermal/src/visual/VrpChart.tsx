import type { Vrp } from "../api/schemas";
import { useTT } from "../shared/frame";
import { dayText, mw, niceTicks, useWidth } from "../shared/ui";

/** Volcanic radiative power: the day's strongest overpass as a bar, every overpass as a dot, and the warning level. */
export function VrpChart({ vrp, warning, height = 180 }: { vrp: Vrp; warning?: number | null; height?: number }) {
  const t = useTT();
  const [ref, cw] = useWidth<HTMLDivElement>();
  const W = Math.max(260, cw || 520);
  const H = height;
  const L = 44, R = 8, T = 10, B = 20;
  const days = vrp.daily;
  const peak = Math.max(1, ...days.map((d) => d.vrp_max_mw ?? 0), warning ?? 0);
  const ticks = niceTicks(0, peak * 1.08, 3);
  const hi = Math.max(peak * 1.08, ticks[ticks.length - 1] ?? peak);
  const t0 = Date.parse(`${days[0]?.day ?? vrp.from.slice(0, 10)}T00:00:00Z`);
  const t1 = Date.parse(`${days[days.length - 1]?.day ?? vrp.to.slice(0, 10)}T00:00:00Z`) + 86_400_000;
  const x = (ms: number) => L + ((ms - t0) / Math.max(1, t1 - t0)) * (W - L - R);
  const y = (v: number) => T + (1 - v / hi) * (H - T - B);
  const bw = Math.max(1, (W - L - R) / Math.max(1, days.length) - 1);
  const withHeat = days.filter((d) => d.vrp_max_mw !== null);
  const strongest = withHeat.reduce<(typeof days)[number] | null>((a, b) => (!a || (b.vrp_max_mw ?? 0) > (a.vrp_max_mw ?? 0) ? b : a), null);
  const energy = days.reduce((s, d) => s + d.energy_j, 0);
  const label = strongest
    ? t("vrpLabel", { days: days.length, n: withHeat.length, peak: mw(strongest.vrp_max_mw), day: dayText(`${strongest.day}T00:00:00Z`), gj: Math.round(energy / 1e9) })
    : t("vrpEmpty", { days: days.length });
  const step = Math.max(1, Math.ceil(days.length / (W < 420 ? 4 : 8)));
  return (
    <div ref={ref} className="min-w-0">
      <svg role="img" aria-label={label} viewBox={`0 0 ${W} ${H}`} width="100%" height={H}>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="var(--c-line)" />
            <text x={L - 6} y={y(v) + 4} textAnchor="end" fontSize={12} fill="var(--c-fg-muted)">{v}</text>
          </g>
        ))}
        <text x={L + 4} y={T + 12} fontSize={12} fill="var(--c-fg-muted)">MW</text>
        {days.map((d, i) => {
          const at = Date.parse(`${d.day}T00:00:00Z`);
          return (
            <g key={d.day}>
              {d.vrp_max_mw !== null && <rect x={x(at) + 0.5} y={y(d.vrp_max_mw)} width={bw} height={Math.max(1, H - B - y(d.vrp_max_mw))} fill="var(--th-ramp-4)" fillOpacity={0.75} rx={1} />}
              {i % step === 0 && <text x={x(at) + bw / 2} y={H - 4} textAnchor="middle" fontSize={12} fill="var(--c-fg-muted)">{dayText(`${d.day}T00:00:00Z`)}</text>}
            </g>
          );
        })}
        {vrp.overpasses.map((p) => p.vrp_mw !== null && (
          <circle key={`${p.at}-${p.satellite}`} cx={x(Date.parse(p.at))} cy={y(p.vrp_mw)} r={2.5} fill="var(--th-ramp-2)" stroke="var(--c-surface)" strokeWidth={0.8} />
        ))}
        {warning ? (
          <g>
            <line x1={L} x2={W - R} y1={y(warning)} y2={y(warning)} stroke="var(--c-bad)" strokeWidth={1.5} strokeDasharray="8 4" />
            <text x={W - R - 2} y={y(warning) - 4} textAnchor="end" fontSize={12} fill="var(--c-bad)">{t("level_warning")} {mw(warning, 0)}</text>
          </g>
        ) : null}
      </svg>
    </div>
  );
}

export function VrpKey() {
  const t = useTT();
  return (
    <p className="flex flex-wrap gap-x-[var(--d-gap)] gap-y-1 text-xs text-fg-muted">
      <span className="inline-flex items-center gap-1.5"><span aria-hidden className="h-2.5 w-2 rounded-sm bg-[var(--th-ramp-4)]" />{t("keyDayPeak")}</span>
      <span className="inline-flex items-center gap-1.5"><span aria-hidden className="size-2 rounded-full bg-[var(--th-ramp-2)]" />{t("keyOverpass")}</span>
    </p>
  );
}

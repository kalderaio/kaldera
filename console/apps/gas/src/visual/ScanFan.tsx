import { useId } from "react";
import type { Geometry, Profile, Scan } from "../api/schemas";
import { useGT } from "../shared/frame";
import { bearingText, columnColor, niceTicks, num, useWidth } from "../shared/ui";

const rad = (d: number) => (d * Math.PI) / 180;

/** The profile's caption and the gap over it. */
const CAPTION = 32;

/**
 * A DOAS scan as its geometry: the instrument on the ground, its rays fanning across the sky in the scan plane, each
 * coloured by the SO2 column it saw, and the plume's cross-section at its height where the columns say it is. Below,
 * the column-density profile by scan angle. The two share `height`.
 */
export function ScanFan({ scan, profile, geometry, height = 452 }: { scan: Scan; profile: Profile | null; geometry: Geometry | null; height?: number }) {
  const t = useGT();
  const clip = useId().replace(/:/g, "");
  const [ref, w] = useWidth<HTMLDivElement>();
  const W = Math.max(300, w || 640);
  const room = height - CAPTION;
  const H = profile ? Math.max(130, Math.round(room * 0.6)) : Math.max(130, room);
  const ground = H - 34;
  const H_M = scan.plume_height_m;
  const scale = (ground - 40) / (H_M * 1.35);
  const cx = W / 2;
  const angles = profile?.angles ?? [];
  const cols = profile?.columns ?? [];
  const peak = Math.max(1, ...cols);
  const plumeY = ground - H_M * scale;
  const centre = scan.plume_centre_deg ?? 0;
  const halfW = (scan.plume_width_deg ?? 20) / 2;
  const x0 = cx + H_M * Math.tan(rad(Math.max(-80, centre - halfW))) * scale;
  const x1 = cx + H_M * Math.tan(rad(Math.min(80, centre + halfW))) * scale;
  const across = geometry ? Math.abs(Math.sin(rad(scan.plume_direction_deg - geometry.plane_bearing_deg))) : null;
  const label = t("scanFanLabel", { flux: num(scan.flux_t_d), err: num(scan.flux_err_t_d), centre: num(centre, 0), height: num(H_M), n: angles.length });
  return (
    <div ref={ref} className="flex flex-col gap-2">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} className="block w-full">
        <defs>
          <clipPath id={clip}><rect x={0} y={0} width={W} height={ground} /></clipPath>
        </defs>
        <rect x={0} y={0} width={W} height={ground} fill="var(--gs-sky)" />
        <g clipPath={`url(#${clip})`}>
          {angles.map((a, i) => {
            const len = (ground - 8) / Math.max(0.2, Math.cos(rad(a)));
            return (
              <line key={a} x1={cx} y1={ground} x2={cx + Math.sin(rad(a)) * len} y2={ground - Math.cos(rad(a)) * len}
                stroke={columnColor(cols[i] ?? 0, peak)} strokeWidth={Math.abs(a) < 80 ? 2.5 : 1} opacity={0.9} />
            );
          })}
          <ellipse cx={(x0 + x1) / 2} cy={plumeY} rx={Math.max(8, (x1 - x0) / 2)} ry={Math.max(8, Math.min(40, (x1 - x0) / 5))}
            fill="var(--gs-plume)" stroke="var(--gs-plume-edge)" strokeWidth={2} strokeDasharray="5 3" />
          <line x1={0} y1={plumeY} x2={W} y2={plumeY} stroke="var(--c-fg-subtle)" strokeDasharray="2 4" />
        </g>
        <text x={8} y={plumeY - 6} fontSize={12} fill="var(--c-fg-muted)">{t("plumeHeightAt", { m: num(H_M) })}</text>
        <text x={(x0 + x1) / 2} y={Math.max(16, plumeY - 46)} fontSize={13} fontWeight={700} textAnchor="middle" fill="var(--c-fg)">
          {`${num(scan.flux_t_d)} ± ${num(scan.flux_err_t_d)} t/d`}
        </text>
        <path d={`M0,${ground} H${W} V${H} H0 Z`} fill="var(--gs-ground)" opacity={0.6} />
        <g transform={`translate(${cx},${ground})`}>
          <rect x={-9} y={-6} width={18} height={12} rx={2} fill="var(--c-fg)" />
          <circle cy={-6} r={4} fill="var(--c-accent)" />
        </g>
        <text x={cx} y={H - 10} textAnchor="middle" fontSize={12} fill="var(--c-fg)">
          {geometry ? t("scanPlane", { bearing: bearingText(geometry.plane_bearing_deg) }) : ""}
        </text>
        <text x={W - 8} y={16} textAnchor="end" fontSize={12} fill="var(--c-fg-muted)">
          {t("plumeToward", { dir: bearingText(scan.plume_direction_deg), speed: num(scan.plume_speed_ms, 1) })}
        </text>
        {across !== null && (
          <text x={W - 8} y={32} textAnchor="end" fontSize={12} fill={across < 0.5 ? "var(--c-warn)" : "var(--c-fg-muted)"}>
            {t("crossingAngle", { deg: num((Math.asin(Math.min(1, across)) * 180) / Math.PI) })}
          </text>
        )}
        <text x={8} y={16} fontSize={12} fill="var(--c-fg-muted)">{t("fanLeft", { deg: num(geometry?.min_angle_deg ?? -90) })}</text>
      </svg>
      {profile && <ColumnProfile angles={angles} cols={cols} errs={profile.column_err} centre={scan.plume_centre_deg} width={W} height={Math.max(90, room - H)} />}
    </div>
  );
}

function ColumnProfile({ angles, cols, errs, centre, width, height: H }: { angles: number[]; cols: number[]; errs: number[] | null; centre: number | null; width: number; height: number }) {
  const t = useGT();
  const pad = { l: 48, r: 10, t: 10, b: 30 };
  const lo = Math.min(0, ...cols);
  const hi = Math.max(10, ...cols.map((c, i) => c + (errs?.[i] ?? 0)));
  const ticks = niceTicks(lo, hi, H < 130 ? 2 : 4);
  const top = Math.max(hi, ticks[ticks.length - 1] ?? hi) * 1.05;
  const x = (a: number) => pad.l + ((a + 90) / 180) * (width - pad.l - pad.r);
  const y = (v: number) => pad.t + (1 - (v - lo) / (top - lo || 1)) * (H - pad.t - pad.b);
  const line = angles.map((a, i) => `${i ? "L" : "M"}${x(a)},${y(cols[i] ?? 0)}`).join(" ");
  const band = errs && errs.length === cols.length
    ? `${angles.map((a, i) => `${i ? "L" : "M"}${x(a)},${y((cols[i] ?? 0) + (errs[i] ?? 0))}`).join(" ")} ${[...angles].reverse().map((a, j) => { const i = angles.length - 1 - j; return `L${x(a)},${y((cols[i] ?? 0) - (errs[i] ?? 0))}`; }).join(" ")} Z`
    : null;
  const peakAt = cols.indexOf(Math.max(...cols));
  return (
    <figure className="m-0">
      <svg viewBox={`0 0 ${width} ${H}`} role="img" aria-label={t("profileLabel", { peak: num(Math.max(...cols)), angle: num(angles[peakAt] ?? 0) })} className="block w-full">
        {ticks.map((v) => (
          <g key={v}>
            <line x1={pad.l} x2={width - pad.r} y1={y(v)} y2={y(v)} stroke="var(--c-line)" />
            <text x={pad.l - 6} y={y(v) + 4} textAnchor="end" fontSize={12} fill="var(--c-fg-subtle)">{num(v)}</text>
          </g>
        ))}
        {[-90, -60, -30, 0, 30, 60, 90].map((a) => (
          <text key={a} x={x(a)} y={H - 10} textAnchor="middle" fontSize={12} fill="var(--c-fg-subtle)">{`${a}°`}</text>
        ))}
        {band && <path d={band} fill="var(--gs-plume)" />}
        <path d={line} fill="none" stroke="var(--gs-so2)" strokeWidth={2} />
        {centre !== null && <line x1={x(centre)} x2={x(centre)} y1={pad.t} y2={H - pad.b} stroke="var(--c-fg-muted)" strokeDasharray="3 3" />}
      </svg>
      <figcaption className="text-xs text-fg-muted">{t("profileCaption")}</figcaption>
    </figure>
  );
}

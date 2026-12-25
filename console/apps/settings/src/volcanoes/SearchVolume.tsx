/**
 * The locator's search volume as a cross-section: the summit's height above sea level, the radius around it and
 * the deepest depth searched, to scale, so a misconfigured volume (a 1 km radius, a 100 km depth) is obvious.
 */
import { useT } from "@openkaldera/app-sdk";
import { settingsMessages } from "../messages";

export function SearchVolume({ radiusKm, depthKm, summitM, label }: { radiusKm: number; depthKm: number; summitM: number; label: string }) {
  const t = useT(settingsMessages);
  const W = 220;
  const H = 110;
  const top = summitM / 1000;
  const span = Math.max(1, top + depthKm);
  const ky = (H - 16) / span;
  const kx = (W - 20) / (2 * radiusKm);
  const k = Math.min(kx, ky * 1.6);
  const cx = W / 2;
  const y = (km: number) => 8 + (top - km) * ky;
  const w = radiusKm * k;
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${W} ${H}`} className="h-auto w-full max-w-[220px] text-fg-muted">
      <rect x={cx - w} y={y(top)} width={2 * w} height={y(-depthKm) - y(top)} rx={4} className="fill-accent/10 stroke-accent/50" strokeDasharray="3 3" />
      <line x1={cx - w - 6} x2={cx + w + 6} y1={y(0)} y2={y(0)} stroke="currentColor" strokeOpacity={0.4} />
      <text x={cx + w + 4} y={y(0) - 3} className="fill-current text-xs" textAnchor="end">{t("seaLevel")}</text>
      <path d={`M ${cx - 34} ${y(0)} L ${cx} ${y(top)} L ${cx + 34} ${y(0)} Z`} className="fill-current" fillOpacity={0.25} />
      <circle cx={cx} cy={y(top)} r={2.5} className="fill-accent" />
      <text x={cx} y={y(-depthKm) - 4} className="fill-current text-xs" textAnchor="middle">{t("km", { n: depthKm })}</text>
      <text x={cx - w + 3} y={y(-depthKm / 2)} className="fill-current text-xs">{t("km", { n: 2 * radiusKm })}</text>
    </svg>
  );
}

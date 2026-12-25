import type { Hotspot } from "../api/schemas";
import { useTT } from "../shared/frame";
import { mw, num, niceTicks, useWidth, when } from "../shared/ui";

const kmOf = (lon0: number, lat0: number, lon: number, lat: number) => ({
  x: (lon - lon0) * 111.32 * Math.cos((lat0 * Math.PI) / 180),
  y: (lat - lat0) * 110.57,
});

/**
 * Satellite hotspots seen from above around the summit, true to scale: the circle that counts as the volcano, each
 * pixel sized by its radiative power and coloured by age (red within a day, amber older and fading).
 */
export function HotspotMap({ volcano, radiusKm, hotspots, now, selected, height = 360 }: {
  volcano: { name: string; lon: number; lat: number };
  radiusKm: number;
  hotspots: Hotspot[];
  now: number;
  selected?: string | null;
  height?: number;
}) {
  const t = useTT();
  const [ref, cw] = useWidth<HTMLDivElement>();
  const W = Math.max(260, cw || 480);
  const H = Math.min(height, W);
  const placed = hotspots.map((h) => ({ h, ...kmOf(volcano.lon, volcano.lat, h.lon, h.lat) }));
  const far = Math.max(radiusKm * 1.25, ...placed.map((p) => Math.hypot(p.x, p.y) * 1.1));
  const scale = (Math.min(W, H) / 2 - 18) / far;
  const cx = W / 2, cy = H / 2;
  const sx = (km: number) => cx + km * scale;
  const sy = (km: number) => cy - km * scale;
  const rings = niceTicks(0, far, 3).filter((r) => r > 0 && r < far);
  const maxFrp = Math.max(1, ...hotspots.map((h) => h.frp_mw ?? 0));
  const r = (frp: number | null) => 3 + 9 * Math.sqrt(Math.max(0, frp ?? 0) / maxFrp);
  const age = (h: Hotspot) => (now - Date.parse(h.acquired_at)) / 3_600_000;
  const inside = hotspots.filter((h) => h.distance_km <= radiusKm).length;
  const newest = hotspots.length ? hotspots.reduce((a, b) => (a.acquired_at > b.acquired_at ? a : b)) : null;
  const label = hotspots.length
    ? t("mapLabel", { volcano: volcano.name, n: hotspots.length, inside, radius: num(radiusKm, 1), peak: mw(Math.max(...hotspots.map((h) => h.frp_mw ?? 0))), last: newest ? when(newest.acquired_at) : "—" })
    : t("mapEmpty", { volcano: volcano.name, radius: num(radiusKm, 1) });
  const bar = niceTicks(0, far / 2, 1)[1] ?? 1;
  const order = [...placed].sort((a, b) => age(b.h) - age(a.h));
  return (
    <div ref={ref} className="min-w-0">
      <svg role="img" aria-label={label} viewBox={`0 0 ${W} ${H}`} width="100%" height={H}>
        <rect x={0} y={0} width={W} height={H} fill="var(--c-surface-2)" rx={8} />
        {rings.map((k) => (
          <g key={k}>
            <circle cx={cx} cy={cy} r={k * scale} fill="none" stroke="var(--c-line)" />
            <text x={cx + 4} y={sy(k) - 3} fontSize={12} fill="var(--c-fg-muted)">{num(k, 1)} km</text>
          </g>
        ))}
        <circle cx={cx} cy={cy} r={radiusKm * scale} fill="var(--th-radius)" stroke="var(--th-roi)" strokeWidth={1.5} strokeDasharray="6 4" />
        <path d={`M${cx},${cy - 9} L${cx + 8},${cy + 6} L${cx - 8},${cy + 6} Z`} fill="var(--c-fg)" />
        <text x={cx} y={cy + 20} textAnchor="middle" fontSize={12} fontWeight={600} fill="var(--c-fg)">{volcano.name}</text>
        {order.map(({ h, x, y }) => {
          const a = age(h);
          const fresh = a <= 24;
          const on = selected === h.id;
          return (
            <circle key={h.id} cx={sx(x)} cy={sy(y)} r={r(h.frp_mw)} fill={fresh ? "var(--th-hot-new)" : "var(--th-hot-old)"} fillOpacity={fresh ? 0.85 : Math.max(0.25, 0.75 - a / 24 / 40)}
              stroke={on ? "var(--c-fg)" : "var(--c-surface)"} strokeWidth={on ? 2.5 : 1}>
              <title>{t("hotspotTitle", { when: when(h.acquired_at), sat: h.satellite, frp: mw(h.frp_mw), km: num(h.distance_km, 1) })}</title>
            </circle>
          );
        })}
        <g transform={`translate(${W - 26}, 26)`} aria-hidden>
          <path d="M0,-12 L5,4 L0,0 L-5,4 Z" fill="var(--c-fg-muted)" />
          <text y={16} textAnchor="middle" fontSize={12} fill="var(--c-fg-muted)">N</text>
        </g>
        <g transform={`translate(12, ${H - 14})`} aria-hidden>
          <line x1={0} x2={bar * scale} y1={0} y2={0} stroke="var(--c-fg-muted)" strokeWidth={2} />
          <text x={bar * scale + 6} y={4} fontSize={12} fill="var(--c-fg-muted)">{num(bar, 1)} km</text>
        </g>
      </svg>
    </div>
  );
}

export function MapKey() {
  const t = useTT();
  return (
    <p className="flex flex-wrap gap-x-[var(--d-gap)] gap-y-1 text-xs text-fg-muted">
      <span className="inline-flex items-center gap-1.5"><span aria-hidden className="size-2.5 rounded-full bg-[var(--th-hot-new)]" />{t("keyNew")}</span>
      <span className="inline-flex items-center gap-1.5"><span aria-hidden className="size-2.5 rounded-full bg-[var(--th-hot-old)] opacity-60" />{t("keyOld")}</span>
      <span className="inline-flex items-center gap-1.5"><span aria-hidden className="size-3 rounded-full border border-dashed border-[var(--th-roi)]" />{t("keyRadius")}</span>
      <span>{t("keySize")}</span>
    </p>
  );
}

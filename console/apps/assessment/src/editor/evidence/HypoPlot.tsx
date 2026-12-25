/**
 * Where the period's located events were: an epicentre map around the summit and a west–east depth section on one
 * horizontal scale, dots coloured by type. Kilometres from the summit (or from the events' centre when the volcano
 * has no summit configured); depth below sea level, negative above it.
 */
import { useT } from "@openkaldera/app-sdk";
import type { Hypocentre } from "../../api/schemas";
import { assessmentMessages } from "../../messages";
import { formatKm } from "../../shared/format";

type Ref = { lat: number; lon: number; elevationKm: number };

export function toKm(h: { latitude: number; longitude: number }, r: Ref): { x: number; y: number } {
  return { x: (h.longitude - r.lon) * 111.32 * Math.cos((r.lat * Math.PI) / 180), y: (h.latitude - r.lat) * 110.57 };
}

export function HypoPlot({ rows, summit, color }: { rows: Hypocentre[]; summit: { lat?: number | null; lon?: number | null; elevation_m?: number | null } | null; color: (code: string) => string }) {
  const t = useT(assessmentMessages);
  if (!rows.length) return <p className="text-sm text-fg-muted">{t("hypoNone")}</p>;
  const ref: Ref =
    summit?.lat != null && summit.lon != null
      ? { lat: summit.lat, lon: summit.lon, elevationKm: (summit.elevation_m ?? 0) / 1000 }
      : { lat: rows.reduce((s, r) => s + r.latitude, 0) / rows.length, lon: rows.reduce((s, r) => s + r.longitude, 0) / rows.length, elevationKm: 0 };
  const pts = rows.map((r) => ({ ...r, ...toKm(r, ref) }));
  const half = Math.max(2, ...pts.map((p) => Math.max(Math.abs(p.x), Math.abs(p.y)) + 0.5));
  const top = Math.min(-ref.elevationKm, ...pts.map((p) => p.depth_km)) - 0.3;
  const bottom = Math.max(2, ...pts.map((p) => p.depth_km)) + 0.3;
  const S = 220;
  const mx = (x: number) => ((x + half) / (2 * half)) * S;
  const my = (y: number) => S - ((y + half) / (2 * half)) * S;
  const D = Math.max(90, Math.min(220, ((bottom - top) / (2 * half)) * S));
  const dy = (d: number) => ((d - top) / (bottom - top)) * D;
  const dot = (p: (typeof pts)[number], cx: number, cy: number) => (
    <circle key={p.id} cx={cx} cy={cy} r={3.5} fill={color(p.type)} fillOpacity={0.85} className="stroke-surface" strokeWidth={0.75}>
      <title>{`${p.type} · ${formatKm(p.depth_km)}`}</title>
    </circle>
  );
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <figure>
        <svg role="img" aria-label={t("hypoMapLabel", { count: rows.length })} viewBox={`-28 -8 ${S + 36} ${S + 30}`} className="w-full">
          <rect x={0} y={0} width={S} height={S} className="fill-surface-2 stroke-line" />
          <line x1={mx(0)} x2={mx(0)} y1={0} y2={S} className="stroke-line" strokeDasharray="3 3" />
          <line x1={0} x2={S} y1={my(0)} y2={my(0)} className="stroke-line" strokeDasharray="3 3" />
          <path d={`M ${mx(0)} ${my(0) - 7} l 6 10 h -12 z`} className="fill-none stroke-fg" strokeWidth={1.5} />
          {pts.map((p) => dot(p, mx(p.x), my(p.y)))}
          <text x={S / 2} y={S + 16} textAnchor="middle" className="fill-fg-muted text-xs">{t("hypoEast", { km: Math.round(half) })}</text>
          <text x={4} y={14} className="fill-fg-muted text-xs">{t("hypoNorth", { km: Math.round(half) })}</text>
        </svg>
        <figcaption className="mt-1 text-xs text-fg-muted">{t("hypoMapCaption")}</figcaption>
      </figure>
      <figure>
        <svg role="img" aria-label={t("hypoSectionLabel")} viewBox={`-28 -8 ${S + 36} ${D + 30}`} className="w-full">
          <rect x={0} y={0} width={S} height={D} className="fill-surface-2 stroke-line" />
          {top < 0 && <line x1={0} x2={S} y1={dy(0)} y2={dy(0)} className="stroke-line" strokeDasharray="3 3" />}
          <line x1={0} x2={S} y1={dy(-ref.elevationKm)} y2={dy(-ref.elevationKm)} className="stroke-fg-subtle" strokeDasharray="1 3" />
          {pts.map((p) => dot(p, mx(p.x), dy(p.depth_km)))}
          <text x={-6} y={dy(top) + 8} textAnchor="end" className="fill-fg-muted text-xs">{top.toFixed(0)}</text>
          <text x={-6} y={dy(bottom)} textAnchor="end" className="fill-fg-muted text-xs">{bottom.toFixed(0)}</text>
          <text x={S / 2} y={D + 16} textAnchor="middle" className="fill-fg-muted text-xs">{t("hypoSectionAxis")}</text>
        </svg>
        <figcaption className="mt-1 text-xs text-fg-muted">{t("hypoSectionCaption")}</figcaption>
      </figure>
    </div>
  );
}

import { formatNumber } from "@openkaldera/i18n";
import { useT } from "@openkaldera/app-sdk";
import { infrasoundMessages } from "./messages";
import { niceStep } from "./model";
import { useWidth } from "./useWidth";

export type GeoElement = { sid: string; x: number; y: number };

/** The array seen from above: elements east and north of the centre, a scale bar, north, and the way to the vent. */
export function ArrayGeometry({ elements, vent, label, maxHeight = 300 }: { elements: GeoElement[]; vent: { azimuth_deg: number; distance_km: number } | null; label: string; maxHeight?: number }) {
  const t = useT(infrasoundMessages);
  const [ref, w] = useWidth<HTMLDivElement>(360);
  const h = Math.min(maxHeight, Math.max(200, w * 0.75));
  const cx = w / 2;
  const cy = h / 2 + 6;
  const r = Math.max(40, Math.min(w, h) / 2 - 44);
  const extent = Math.max(1, ...elements.map((e) => Math.hypot(e.x, e.y)));
  const k = r / extent;
  const bar = niceStep(extent);
  const code = (sid: string) => sid.split(".")[1] ?? sid;
  const az = vent ? (vent.azimuth_deg * Math.PI) / 180 : 0;
  const vx = cx + Math.sin(az) * (r + 26);
  const vy = cy - Math.cos(az) * (r + 26);
  const summary = vent
    ? t("geoSummary", { n: elements.length, aperture: formatNumber(Math.round(extent * 2)), azimuth: formatNumber(Math.round(vent.azimuth_deg)), km: formatNumber(vent.distance_km, { maximumFractionDigits: 1 }) })
    : t("geoSummaryNoVent", { n: elements.length });
  return (
    <div ref={ref} className="w-full">
      {w > 0 && (
        <svg width={w} height={h} role="img" aria-label={`${label}. ${summary}`} className="block text-fg">
          <circle cx={cx} cy={cy} r={r} fill="none" className="stroke-line" strokeDasharray="3 4" />
          <line x1={cx - r} y1={cy} x2={cx + r} y2={cy} className="stroke-line" />
          <line x1={cx} y1={cy - r} x2={cx} y2={cy + r} className="stroke-line" />
          <g transform="translate(18 18)" aria-hidden>
            <path d="M0 16 L6 0 L12 16 L6 12 Z" className="fill-fg-muted" />
            <text x={6} y={30} textAnchor="middle" fontSize={12} className="fill-fg-muted">
              {t("north")}
            </text>
          </g>
          {vent && (
            <g aria-hidden>
              <defs>
                <marker id="vent-head" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
                  <path d="M0 0 L10 5 L0 10 z" className="fill-bad" />
                </marker>
              </defs>
              <line x1={cx} y1={cy} x2={vx} y2={vy} className="stroke-bad" strokeWidth={2} markerEnd="url(#vent-head)" />
              <text x={Math.min(w - 4, Math.max(4, vx))} y={Math.max(14, Math.min(h - 4, vy + (vy < cy ? -8 : 16)))} textAnchor={vx > cx + 10 ? "end" : vx < cx - 10 ? "start" : "middle"} fontSize={12} className="fill-bad font-medium">
                {t("ventLabel", { azimuth: formatNumber(Math.round(vent.azimuth_deg)), km: formatNumber(vent.distance_km, { maximumFractionDigits: 1 }) })}
              </text>
            </g>
          )}
          {elements.map((e) => {
            const x = cx + e.x * k;
            const y = cy - e.y * k;
            return (
              <g key={e.sid}>
                <path d={`M${x} ${y - 7} L${x + 6} ${y + 5} L${x - 6} ${y + 5} Z`} className="fill-accent stroke-surface" strokeWidth={1.5}>
                  <title>{e.sid}</title>
                </path>
                <text x={x + 9} y={y + 4} fontSize={12} className="fill-fg">
                  {code(e.sid)}
                </text>
              </g>
            );
          })}
          <g transform={`translate(${16} ${h - 14})`} aria-hidden>
            <line x1={0} y1={0} x2={bar * k} y2={0} className="stroke-fg" strokeWidth={2} />
            <line x1={0} y1={-4} x2={0} y2={4} className="stroke-fg" />
            <line x1={bar * k} y1={-4} x2={bar * k} y2={4} className="stroke-fg" />
            <text x={bar * k + 6} y={4} fontSize={12} className="fill-fg-muted">
              {t("metres", { m: formatNumber(bar) })}
            </text>
          </g>
        </svg>
      )}
    </div>
  );
}

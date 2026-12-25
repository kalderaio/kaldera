/**
 * Velocities on the network map: horizontal arrows with their 1-sigma ellipses at the tips, vertical motion as a
 * warm (uplift) or cool (subsidence) bar beside each station, and a fitted source. Arrow lengths keep a constant
 * on-screen scale, shown in the key below the map.
 */
import { GeoMap, type MapPoint } from "@openkaldera/ui";
import type { Station } from "../api/schemas";
import { errorEllipse } from "../model/geo";
import { DOWN, UP, plain, signed } from "./format";
import { useDT } from "./frame";

export type Vector = { station: string; ve: number; vn: number; vu: number; se: number; sn: number; su: number; corr?: number };
export type SourceMark = { lon: number; lat: number; depth_km: number; label: string };

const FRESH = { reporting: "ok", late: "late", stopped: "stopped" } as const;

/** Rounds to 1, 2 or 5 × 10ⁿ for the key's reference arrow. */
function nice(v: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(Math.max(v, 1e-6))));
  const n = v / p;
  return (n >= 5 ? 5 : n >= 2 ? 2 : 1) * p;
}

export function VectorMap({
  label,
  figureId,
  volcano,
  stations,
  vectors,
  modelled,
  source,
  selected,
  onSelect,
  ellipses = true,
  vertical = true,
}: {
  label: string;
  figureId: string;
  volcano: { lon: number; lat: number; name: string };
  stations: Station[];
  vectors: Vector[];
  modelled?: Vector[];
  source?: SourceMark | null;
  selected?: string | null;
  onSelect?: (code: string) => void;
  ellipses?: boolean;
  vertical?: boolean;
}) {
  const t = useDT();
  // A far reference station would shrink the network to a corner: it stays off the map and is named in the key.
  const away = stations.filter((s) => s.role === "reference");
  stations = stations.filter((s) => s.role !== "reference");
  const points: MapPoint[] = [
    { id: "volcano", name: volcano.name, kind: "volcano", status: "facility", lon: volcano.lon, lat: volcano.lat, faint: true },
    ...stations.map((s) => {
      const v = vectors.find((x) => x.station === s.code);
      return {
        id: s.code,
        name: s.code,
        kind: "station" as const,
        status: "online" as const,
        freshness: FRESH[s.state],
        lon: s.lon,
        lat: s.lat,
        detail: v ? t("mapVectorDetail", { e: signed(v.ve), n: signed(v.vn), u: signed(v.vu) }) : s.role === "reference" ? t("mapReference") : undefined,
      };
    }),
  ];
  const all = [...vectors, ...(modelled ?? [])];
  const maxH = Math.max(1, ...all.map((v) => Math.hypot(v.ve, v.vn)));
  const maxU = Math.max(1, ...all.map((v) => Math.abs(v.vu)));
  // CSS pixels per mm/yr: the longest arrow is about 60 px, the tallest bar 44 px (inside the map's margin).
  const kH = 60 / maxH;
  const kU = 44 / maxU;
  const refH = nice(maxH / 2);
  const refU = nice(maxU / 2);
  // An arrow ends in its ellipse: together they stay on the map, clear of the coordinates along its edges.
  const reach = Math.max(0, ...all.map((v) => Math.hypot(v.ve, v.vn) * kH + (ellipses ? errorEllipse(v.se, v.sn, v.corr ?? 0).major * kH : 0)));
  const pos = new Map(stations.map((s) => [s.code, s]));

  return (
    <figure className="min-w-0">
      <div data-figure-wrap={figureId}>
        <GeoMap
          label={label}
          points={points}
          links={[]}
          hiddenCount={0}
          reach={Math.min(110, reach)}
          selectedId={selected}
          onSelect={onSelect ? (id) => id !== "volcano" && onSelect(id) : undefined}
          underlay={({ project, unit }) =>
            ellipses &&
            vectors.map((v) => {
              const s = pos.get(v.station);
              if (!s) return null;
              const p = project(s);
              const k = kH * unit;
              const el = errorEllipse(v.se, v.sn, v.corr ?? 0);
              return <ellipse key={v.station} cx={p.x + v.ve * k} cy={p.y - v.vn * k} rx={Math.max(el.major * k, unit)} ry={Math.max(el.minor * k, unit)} transform={`rotate(${el.azimuth - 90} ${p.x + v.ve * k} ${p.y - v.vn * k})`} fill="var(--c-fg)" fillOpacity={0.08} stroke="var(--c-fg-muted)" strokeWidth={unit} />;
            })
          }
          overlay={({ project, unit }) => (
            <g aria-hidden>
              {source && <SourceGlyph at={project(source)} unit={unit} />}
              {modelled?.map((v) => {
                const s = pos.get(v.station);
                return s ? <Arrow key={`m-${v.station}`} at={project(s)} dx={v.ve * kH * unit} dy={-v.vn * kH * unit} unit={unit} color="var(--c-accent)" dashed /> : null;
              })}
              {vectors.map((v) => {
                const s = pos.get(v.station);
                if (!s) return null;
                const p = project(s);
                return (
                  <g key={v.station}>
                    <Arrow at={p} dx={v.ve * kH * unit} dy={-v.vn * kH * unit} unit={unit} color="var(--c-fg)" />
                    {vertical && <VerticalBar at={p} h={v.vu * kU * unit} sigma={v.su * kU * unit} unit={unit} />}
                    {modelled && vertical && (() => {
                      const m = modelled.find((x) => x.station === v.station);
                      return m ? <line x1={p.x + 9 * unit} x2={p.x + 23 * unit} y1={p.y - m.vu * kU * unit} y2={p.y - m.vu * kU * unit} stroke="var(--c-accent)" strokeWidth={2.5 * unit} strokeDasharray={`${3 * unit} ${2 * unit}`} /> : null;
                    })()}
                  </g>
                );
              })}
            </g>
          )}
        />
      </div>
      <figcaption className="mt-2 flex flex-wrap items-center gap-x-[min(1.25rem,var(--d-gap-l))] gap-y-2 text-xs text-fg-muted">
        <span className="inline-flex items-center gap-2">
          <svg aria-hidden width={refH * kH + 10} height={12}>
            <line x1={1} y1={6} x2={refH * kH - 2} y2={6} stroke="var(--c-fg)" strokeWidth={2} />
            <path d={`M${refH * kH},6 l-7,-4 v8 z`} fill="var(--c-fg)" />
          </svg>
          {t("keyHorizontal", { value: plain(refH, 0) })}
        </span>
        {vertical && (
          <span className="inline-flex items-center gap-2">
            <svg aria-hidden width={26} height={Math.max(14, refU * kU) + 2}>
              <rect x={4} y={1} width={7} height={Math.max(4, refU * kU)} fill={UP} />
              <rect x={15} y={1} width={7} height={Math.max(4, refU * kU)} fill={DOWN} />
            </svg>
            {t("keyVertical", { value: plain(refU, 0) })}
          </span>
        )}
        {ellipses && (
          <span className="inline-flex items-center gap-2">
            <svg aria-hidden width={20} height={12}><ellipse cx={10} cy={6} rx={8} ry={4} fill="var(--c-fg)" fillOpacity={0.08} stroke="var(--c-fg-muted)" /></svg>
            {t("keyEllipse")}
          </span>
        )}
        {modelled && (
          <span className="inline-flex items-center gap-2">
            <svg aria-hidden width={30} height={12}><line x1={1} y1={6} x2={24} y2={6} stroke="var(--c-accent)" strokeWidth={2} strokeDasharray="4 3" /><path d="M29,6 l-7,-4 v8 z" fill="var(--c-accent)" /></svg>
            {t("keyModelled")}
          </span>
        )}
        {away.length > 0 && <span>{t("mapRefAway", { stations: away.map((s) => s.code).join(", ") })}</span>}
        {source && (
          <span className="inline-flex items-center gap-2">
            <svg aria-hidden width={16} height={16}><circle cx={8} cy={8} r={6} fill="none" stroke="var(--c-accent)" strokeWidth={2} /><path d="M8,2 V14 M2,8 H14" stroke="var(--c-accent)" strokeWidth={1.5} /></svg>
            {source.label}
          </span>
        )}
      </figcaption>
    </figure>
  );
}

function Arrow({ at, dx, dy, unit, color, dashed }: { at: { x: number; y: number }; dx: number; dy: number; unit: number; color: string; dashed?: boolean }) {
  const len = Math.hypot(dx, dy);
  if (len < 2 * unit) return null;
  const head = Math.min(9 * unit, len * 0.45);
  const ang = Math.atan2(dy, dx);
  const tip = { x: at.x + dx, y: at.y + dy };
  const bx = tip.x - head * Math.cos(ang);
  const by = tip.y - head * Math.sin(ang);
  const w = head * 0.5;
  return (
    <g>
      <line x1={at.x} y1={at.y} x2={bx} y2={by} stroke="var(--c-surface)" strokeWidth={5 * unit} strokeLinecap="round" />
      <line x1={at.x} y1={at.y} x2={bx} y2={by} stroke={color} strokeWidth={2.25 * unit} strokeDasharray={dashed ? `${5 * unit} ${3 * unit}` : undefined} />
      <path d={`M${tip.x},${tip.y} L${bx - w * Math.sin(ang)},${by + w * Math.cos(ang)} L${bx + w * Math.sin(ang)},${by - w * Math.cos(ang)} Z`} fill={color} stroke="var(--c-surface)" strokeWidth={unit} />
    </g>
  );
}

function VerticalBar({ at, h, sigma, unit }: { at: { x: number; y: number }; h: number; sigma: number; unit: number }) {
  const x = at.x + 12 * unit;
  const up = h >= 0;
  const color = up ? UP : DOWN;
  const y1 = at.y;
  const y2 = at.y - h;
  return (
    <g>
      <rect x={x} y={Math.min(y1, y2)} width={8 * unit} height={Math.max(unit, Math.abs(h))} fill={color} stroke="var(--c-surface)" strokeWidth={unit} />
      <line x1={x + 4 * unit} x2={x + 4 * unit} y1={y2 - sigma} y2={y2 + sigma} stroke="var(--c-fg)" strokeWidth={1.25 * unit} />
      <path d={up ? `M${x - unit},${y2} h${10 * unit} l${-5 * unit},${-6 * unit} z` : `M${x - unit},${y2} h${10 * unit} l${-5 * unit},${6 * unit} z`} fill={color} />
    </g>
  );
}

function SourceGlyph({ at, unit }: { at: { x: number; y: number }; unit: number }) {
  return (
    <g>
      <circle cx={at.x} cy={at.y} r={11 * unit} fill="var(--c-accent)" fillOpacity={0.15} stroke="var(--c-accent)" strokeWidth={2.5 * unit} />
      <path d={`M${at.x},${at.y - 16 * unit} V${at.y + 16 * unit} M${at.x - 16 * unit},${at.y} H${at.x + 16 * unit}`} stroke="var(--c-accent)" strokeWidth={1.5 * unit} />
    </g>
  );
}

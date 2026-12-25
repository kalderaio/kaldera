import { useMemo } from "react";
import { useT } from "@openkaldera/app-sdk";
import { GeoMap, type LonLat, type MapOverlay } from "@openkaldera/ui";
import type { MapBlock } from "../../contract_gen";
import { assistantMessages } from "../../messages";
import { num, seriesColour, timeText, type Row } from "./rows";

type Layer = MapBlock["layers"][number]["layer"];
export type MapMark = LonLat & { layer: Layer; layerIndex: number; name: string; magnitude: number | null };

/** Each layer's own mark, so layers differ in shape as well as colour. */
const STYLE: Record<Layer, { colour: () => string }> = {
  stations: { colour: () => "var(--c-fg)" },
  events: { colour: () => seriesColour(0) },
  hotspots: { colour: () => seriesColour(1) },
  points: { colour: () => seriesColour(6) },
};

const str = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : "");

export function markName(r: Row): string {
  const base = str(r.name) || str(r.label) || str(r.code) || str(r.id);
  const extra = [r.time ? timeText(r.time) : "", num(r.magnitude) !== null ? `M ${num(r.magnitude)}` : ""].filter(Boolean).join(", ");
  return [base, extra].filter(Boolean).join(" · ");
}

/** The positioned rows of every layer, in layer order. */
export function mapMarks(block: MapBlock, layers: Row[][]): MapMark[] {
  return block.layers.flatMap((l, li) =>
    (layers[li] ?? []).flatMap((r) => {
      const lat = num(r.lat);
      const lon = num(r.lon);
      return lat === null || lon === null ? [] : [{ lat, lon, layer: l.layer, layerIndex: li, name: markName(r), magnitude: num(r.magnitude) }];
    }),
  );
}

function Shape({ layer, size = 7, colour }: { layer: Layer; size?: number; colour: string }) {
  const s = size;
  if (layer === "stations") return <polygon points={`0,${s} ${-s},${-s * 0.7} ${s},${-s * 0.7}`} fill={colour} stroke="var(--c-surface)" strokeWidth={1.5} strokeLinejoin="round" />;
  if (layer === "hotspots") return <polygon points={`0,${-s} ${s},0 0,${s} ${-s},0`} fill={colour} stroke="var(--c-surface)" strokeWidth={1.5} strokeLinejoin="round" />;
  if (layer === "points") return <rect x={-s * 0.75} y={-s * 0.75} width={s * 1.5} height={s * 1.5} rx={1.5} fill={colour} stroke="var(--c-surface)" strokeWidth={1.5} />;
  return <circle r={s} fill={colour} fillOpacity={0.75} stroke="var(--c-surface)" strokeWidth={1.5} />;
}

/** Stations, events, hotspots and points over the offline map; events sized by magnitude; a legend names each layer. */
export function MapView({ block, layers, label }: { block: MapBlock; layers: Row[][]; label: string }) {
  const t = useT(assistantMessages);
  const marks = useMemo(() => mapMarks(block, layers), [block, layers]);
  const layerName = (i: number) => block.layers[i]?.label || t(`layer_${block.layers[i]!.layer}`);
  const overlay: MapOverlay = ({ project, unit }) => (
    <>
      {[...marks]
        .sort((a, b) => (b.magnitude ?? 0) - (a.magnitude ?? 0))
        .map((m, i) => {
          const p = project(m);
          const size = m.layer === "events" && m.magnitude !== null ? Math.max(4, Math.min(14, 4 + 2 * m.magnitude)) : 7;
          const name = t("mapMark", { layer: layerName(m.layerIndex), name: m.name });
          return (
            <g key={i} transform={`translate(${p.x} ${p.y}) scale(${unit})`} role="img" aria-label={name}>
              <Shape layer={m.layer} size={size} colour={STYLE[m.layer].colour()} />
              <title>{name}</title>
            </g>
          );
        })}
    </>
  );
  return (
    <div className="flex flex-col gap-1">
      <GeoMap label={label} points={[]} links={[]} hiddenCount={0} overlay={overlay} extent={marks} />
      <ul aria-label={t("legend")} className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-fg-muted">
        {block.layers.map((l, i) => (
          <li key={i} className="flex items-center gap-1">
            <svg aria-hidden width="14" height="14" viewBox="-8 -8 16 16" className="shrink-0">
              <Shape layer={l.layer} size={6} colour={STYLE[l.layer].colour()} />
            </svg>
            {t("layerCount", { label: layerName(i), count: (layers[i] ?? []).length })}
          </li>
        ))}
      </ul>
    </div>
  );
}

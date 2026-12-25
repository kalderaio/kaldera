import { useEffect, useMemo, useState } from "react";
import { Globe, LocateFixed } from "lucide-react";
import { format } from "@openkaldera/i18n";
import { uiMessages } from "../messages";
import { Button } from "../primitives";
import { GeoMap, type MapPoint } from "./GeoMap";
import { distanceM } from "./layout";
import type { LonLat } from "./projection";

const WORLD: LonLat[] = [{ lon: -179, lat: -58 }, { lon: 179, lat: 78 }];
/** Half the height, in degrees, of the view after each click on the world map. */
const STEPS = [12, 1.5];

function around(c: LonLat, half: number): LonLat[] {
  const lat = Math.max(-80, Math.min(80, c.lat));
  const w = half / Math.cos((lat * Math.PI) / 180);
  return [{ lon: c.lon - w, lat: lat - half }, { lon: c.lon + w, lat: lat + half }];
}

/**
 * Places a point by clicking a map. With `near` (a summit) the map is the area around it, with distance rings;
 * without, it is the world's coastlines, and each click comes closer. The caller shows the coordinates in fields,
 * which give the exact position and serve those who cannot use a pointer.
 */
export function PointPicker({ label, value, onChange, near, others = [], rings = [2, 5, 10] }: {
  label: string;
  value: LonLat | null;
  onChange: (p: LonLat) => void;
  near?: LonLat & { name: string };
  others?: MapPoint[];
  /** Distances from `near`, in km. */
  rings?: number[];
}) {
  const [land, setLand] = useState<string | null>(null);
  const [view, setView] = useState<{ centre: LonLat; step: number } | null>(null);
  useEffect(() => {
    if (near) return;
    let live = true;
    void import("./land").then((m) => live && setLand(m.LAND));
    return () => {
      live = false;
    };
  }, [near]);

  const nearLon = near?.lon;
  const nearLat = near?.lat;
  const reachKm = Math.max(...rings) * 1.1;
  const extent = useMemo(() => {
    if (nearLon !== undefined && nearLat !== undefined) return around({ lon: nearLon, lat: nearLat }, reachKm / 111.2);
    return view ? around(view.centre, STEPS[view.step]!) : WORLD;
  }, [nearLon, nearLat, reachKm, view]);
  const points = useMemo<MapPoint[]>(
    () => [...(nearLon !== undefined && nearLat !== undefined ? [{ id: "near", name: near?.name ?? "", kind: "volcano" as const, status: "facility" as const, lon: nearLon, lat: nearLat }] : []), ...others],
    [near?.name, nearLon, nearLat, others],
  );

  const pick = (p: LonLat) => {
    const at = { lon: Math.round(Math.max(-180, Math.min(180, p.lon)) * 1e4) / 1e4, lat: Math.round(p.lat * 1e4) / 1e4 };
    onChange(at);
    if (!near && (view?.step ?? -1) < STEPS.length - 1) setView({ centre: at, step: (view?.step ?? -1) + 1 });
  };

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <GeoMap
        key={`${extent[0]!.lon},${extent[0]!.lat},${extent[1]!.lat}`}
        label={label}
        points={points}
        links={[]}
        hiddenCount={0}
        extent={extent}
        onPick={pick}
        underlay={({ project, unit }) => {
          if (near) {
            const c = project(near);
            return rings.map((km) => {
              const r = c.y - project({ lon: near.lon, lat: near.lat + km / 111.2 }).y;
              return (
                <g key={km} aria-hidden className="pointer-events-none">
                  <circle cx={c.x} cy={c.y} r={r} className="fill-none stroke-fg-subtle" strokeWidth={unit} strokeDasharray={`${4 * unit} ${4 * unit}`} />
                  <text x={c.x + r * 0.71 + 3 * unit} y={c.y - r * 0.71} className="fill-fg-muted" style={{ fontSize: 12 * unit }}>
                    {km} km
                  </text>
                </g>
              );
            });
          }
          if (!land) return null;
          const o = project({ lon: 0, lat: 0 });
          const k = (project({ lon: 90, lat: 0 }).x - o.x) / 9000;
          return <path aria-hidden d={land} transform={`translate(${o.x} ${o.y}) scale(${k})`} className="fill-surface stroke-fg-subtle" strokeWidth={1} vectorEffect="non-scaling-stroke" />;
        }}
        overlay={({ project, unit }) => {
          if (!value) return null;
          const p = project(value);
          return (
            <g data-picked aria-hidden transform={`translate(${p.x} ${p.y}) scale(${unit})`} className="pointer-events-none">
              <circle r={11} className="fill-none stroke-accent" strokeWidth={3} />
              <path d="M-18,0 H-6 M6,0 H18 M0,-18 V-6 M0,6 V18" className="stroke-accent" strokeWidth={2.5} strokeLinecap="round" />
            </g>
          );
        }}
      />
      <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
        <span className="min-w-0 flex-1">
          {near && value
            ? format(uiMessages, "pickDistance", { distance: (distanceM(near, value) / 1000).toFixed(1), name: near.name })
            : format(uiMessages, near ? "pickNearHint" : (view?.step ?? -1) < STEPS.length - 1 ? "pickWorldHint" : "pickCloseHint")}
        </span>
        {!near && value && (
          <Button type="button" size="sm" variant="ghost" onClick={() => setView({ centre: value, step: STEPS.length - 1 })}>
            <LocateFixed aria-hidden className="size-4" />
            {format(uiMessages, "pickShow")}
          </Button>
        )}
        {!near && view && (
          <Button type="button" size="sm" variant="ghost" onClick={() => setView(null)}>
            <Globe aria-hidden className="size-4" />
            {format(uiMessages, "pickWorld")}
          </Button>
        )}
      </div>
    </div>
  );
}

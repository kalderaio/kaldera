import { GeoMap, type MapPoint } from "@openkaldera/ui";
import { useT } from "@openkaldera/app-sdk";
import type { ArraysResponse, Detection } from "./api";
import { infrasoundMessages } from "./messages";
import { destination } from "./model";

/** Arrays and vents on the map, each detection a ray from its array's centre along the back-azimuth: solid with a
 * dot at the end for an explosion, dashed for degassing. */
export function ArrayMap({ data, detections, selected, onSelect }: { data: ArraysResponse; detections: Detection[]; selected: string | null; onSelect: (arrayId: string) => void }) {
  const t = useT(infrasoundMessages);
  const points: MapPoint[] = [];
  for (const v of data.volcanoes) if (v.vent) points.push({ id: `vent:${v.id}`, name: v.display_name, lon: v.vent.lon, lat: v.vent.lat, kind: "volcano", status: "facility" });
  const centres = new Map<string, { lon: number; lat: number; reach: number }>();
  for (const a of data.arrays) {
    if (!a.centre) continue;
    centres.set(a.id, { ...a.centre, reach: Math.max(1, (a.vent?.distance_km ?? 5) * 1150) });
    points.push({ id: a.id, name: a.label, lon: a.centre.lon, lat: a.centre.lat, kind: "station", status: a.error ? "offline" : "online", detail: t("mapArrayDetail", { n: a.elements.length }) });
  }
  const rays = detections.slice(0, 300).flatMap((d) => {
    const c = centres.get(d.array_id);
    return c ? [{ d, from: c, to: destination(c.lon, c.lat, d.baz_deg, c.reach) }] : [];
  });
  return (
    <GeoMap
      label={t("mapLabel", { n: rays.length })}
      points={points}
      links={[]}
      hiddenCount={0}
      selectedId={selected}
      onSelect={(id) => !id.startsWith("vent:") && onSelect(id)}
      underlay={({ project, unit }) => (
        <g aria-hidden>
          {rays.map(({ d, from, to }) => {
            const a = project(from);
            const b = project(to);
            const exp = d.kind === "explosion";
            return (
              <g key={d.id} opacity={0.75}>
                <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} className={exp ? "stroke-bad" : "stroke-warn"} strokeWidth={(exp ? 2 : 1.5) * unit} strokeDasharray={exp ? undefined : `${6 * unit} ${4 * unit}`} />
                {exp && <circle cx={b.x} cy={b.y} r={3 * unit} className="fill-bad" />}
              </g>
            );
          })}
        </g>
      )}
    />
  );
}

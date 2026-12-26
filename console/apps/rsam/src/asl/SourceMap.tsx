/**
 * The volcano map: the source track coloured by time and sized by amplitude, each window's uncertainty ellipse, the
 * search grid, the ASL stations, the lahar rivers' channels and the observation posts.
 */
import { displayZone, zoneName } from "@openkaldera/app-sdk";
import { GeoMap, type MapPoint } from "@openkaldera/ui";
import type { Grid, Location, Post, River } from "./api";
import { lineSwatch, Legend, rampSwatch } from "./charts";
import { useAT } from "./messages";
import { offset, radius, sequential } from "./model";

const ELLIPSES = 40;

export function SourceMap({
  grid,
  locations,
  selected,
  rivers,
  posts,
  start,
  end,
  a0,
  fmtTime,
}: {
  grid: Grid;
  locations: Location[];
  selected: number;
  rivers: River[];
  posts: Post[];
  start: number;
  end: number;
  a0: { lo: number; hi: number } | null;
  fmtTime: (sec: number) => string;
}) {
  const t = useAT();
  const summit = grid.summit;
  const hw = grid.half_width_m;
  const corners = [offset(summit, -hw, -hw), offset(summit, hw, hw)];
  const points: MapPoint[] = [
    { id: "summit", name: t("summit"), kind: "volcano", status: "facility", lat: summit.lat, lon: summit.lon },
    ...grid.stations.map((s): MapPoint => ({ id: `st:${s.code}`, name: s.code, kind: "station", status: "online", lat: s.lat, lon: s.lon, detail: t("siteFactorDetail", { factor: s.site_factor.toFixed(2) }) })),
    ...posts.filter((p) => p.active).map((p): MapPoint => ({ id: `post:${p.id}`, name: p.display_name, kind: "post", status: "facility", lat: p.lat, lon: p.lon })),
  ];
  const span = Math.max(1, end - start);
  const tone = (l: Location) => sequential((Date.parse(l.time) / 1000 - start) / span);
  const sel = locations[selected];
  const recent = locations.slice(-ELLIPSES);

  return (
    <div>
      <GeoMap
        label={t("mapLabel")}
        points={points}
        links={[]}
        hiddenCount={0}
        underlay={({ project, unit }) => {
          const o = project(summit);
          const e1 = project(offset(summit, 1000, 0));
          const k = Math.hypot(e1.x - o.x, e1.y - o.y) / 1000;
          const sw = project(corners[0]!);
          const ne = project(corners[1]!);
          const ellipse = (l: Location, strong: boolean) => {
            const p = project(l);
            return (
              <ellipse
                key={`${l.time}${strong ? "s" : ""}`}
                cx={p.x}
                cy={p.y}
                rx={Math.max(l.semi_major_m * k, 2 * unit)}
                ry={Math.max(l.semi_minor_m * k, 2 * unit)}
                transform={`rotate(${l.azimuth_deg - 90} ${p.x} ${p.y})`}
                fill={tone(l)}
                fillOpacity={strong ? 0.25 : 0.06}
                stroke={strong ? "var(--c-fg)" : tone(l)}
                strokeOpacity={strong ? 1 : 0.5}
                strokeWidth={(strong ? 1.5 : 0.75) * unit}
              />
            );
          };
          return (
            <g aria-hidden>
              <rect x={Math.min(sw.x, ne.x)} y={Math.min(sw.y, ne.y)} width={Math.abs(ne.x - sw.x)} height={Math.abs(ne.y - sw.y)} fill="none" stroke="var(--c-fg-muted)" strokeDasharray={`${4 * unit} ${3 * unit}`} strokeWidth={unit} />
              {rivers.map((r) => (
                <polyline key={r.id} points={r.channel.map(([lon, lat]) => project({ lon, lat })).map((p) => `${p.x},${p.y}`).join(" ")} fill="none" stroke="var(--c-info)" strokeWidth={2 * unit} strokeOpacity={0.7} strokeLinejoin="round" />
              ))}
              {recent.map((l) => ellipse(l, false))}
              {sel && ellipse(sel, true)}
            </g>
          );
        }}
        overlay={({ project, unit }) => {
          const pts = locations.map((l) => ({ l, p: project(l) }));
          return (
            <g aria-hidden>
              <polyline points={pts.map(({ p }) => `${p.x},${p.y}`).join(" ")} fill="none" stroke="var(--c-fg-muted)" strokeOpacity={0.45} strokeWidth={unit} />
              {pts.map(({ l, p }) => (
                <circle key={l.time} cx={p.x} cy={p.y} r={radius(l.a0, a0?.lo ?? 0, a0?.hi ?? 0) * unit} fill={tone(l)} fillOpacity={l.at_edge ? 0.25 : 0.9} stroke="var(--c-surface)" strokeWidth={0.75 * unit} />
              ))}
              {sel &&
                (() => {
                  const p = project(sel);
                  return <circle cx={p.x} cy={p.y} r={(radius(sel.a0, a0?.lo ?? 0, a0?.hi ?? 0) + 4) * unit} fill="none" stroke="var(--c-fg)" strokeWidth={2 * unit} />;
                })()}
            </g>
          );
        }}
      />
      <div className="mt-2">
        <Legend
          items={[
            { label: t("legendTime", { zone: zoneName(displayZone()) }), swatch: rampSwatch(fmtTime(start), fmtTime(end)) },
            {
              label: t("legendSize", { lo: a0 ? a0.lo.toFixed(1) : "—", hi: a0 ? a0.hi.toFixed(1) : "—" }),
              swatch: (
                <svg aria-hidden width={30} height={14}>
                  <circle cx={5} cy={7} r={3} fill="var(--c-fg-muted)" />
                  <circle cx={20} cy={7} r={7} fill="var(--c-fg-muted)" />
                </svg>
              ),
            },
            {
              label: t("legendEllipse"),
              swatch: (
                <svg aria-hidden width={20} height={12}>
                  <ellipse cx={10} cy={6} rx={8} ry={4} fill="var(--c-fg)" fillOpacity={0.1} stroke="var(--c-fg)" />
                </svg>
              ),
            },
            { label: t("legendGrid"), swatch: lineSwatch("var(--c-fg-muted)", 1, "4 3") },
            ...(rivers.length ? [{ label: t("legendRiver"), swatch: lineSwatch("var(--c-info)", 2) }] : []),
          ]}
        />
      </div>
    </div>
  );
}

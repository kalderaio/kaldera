import { Lock } from "lucide-react";
import { useT, formatNumber } from "@openkaldera/app-sdk";
import { Container, FloorPlan, GeoMap, type MapLink, type MapPoint, type PlanAsset, type PlanRoom } from "@openkaldera/ui";
import { registryMessages } from "./messages";
import { lifecycleLabel, roomsOf, siteLabel } from "./sites";
import { fromSummit, locate, neighbours, summitFor, type LonLat, type Target } from "./location";
import type { NetworkDocument, Site } from "./schema";

type Key = keyof (typeof registryMessages)["en"];

function coord(v: number, neg: string, pos: string): string {
  return `${formatNumber(Math.abs(v), { minimumFractionDigits: 4, maximumFractionDigits: 4 })}° ${v < 0 ? neg : pos}`;
}

function mapKind(s: Site): MapPoint["kind"] {
  return s.kind === "station" ? "station" : s.kind === "post" ? "post" : "office";
}

/**
 * Where an object is, on its detail page (see location.ts). The map comes with a text alternative: coordinates,
 * elevation, and distance and direction from the summit.
 */
export function LocationPanel({ doc, target, name, onSelect }: { doc: NetworkDocument; target: Target; name: string; onSelect?: (id: string) => void }) {
  const t = useT(registryMessages);
  const loc = locate(doc, target);
  return <Container title={t("locTitle")}>{body()}</Container>;

  function body() {
    if (loc.kind === "restricted") {
      return (
        <div className="flex items-start gap-3 rounded-lg border border-dashed border-line p-4">
          <Lock aria-hidden className="mt-0.5 size-5 shrink-0 text-fg-muted" />
          <div>
            <p className="font-medium text-fg">{t("locRestricted")}</p>
            <p className="text-sm text-fg-muted">{t("locRestrictedBody")}</p>
          </div>
        </div>
      );
    }
    if (loc.kind === "storage") return <p className="text-sm text-fg">{t("locStorage", { store: loc.store || "—" })}</p>;
    if (loc.kind === "none") return <p className="text-sm text-fg-muted">{t("locNone")}</p>;
    if (loc.kind === "room") return <RoomLocation doc={doc} room={loc.room} building={loc.building} x={loc.x} y={loc.y} assetId={target.type === "asset" ? target.id : null} />;
    return <GeoLocation doc={doc} at={loc.at} elevation={loc.elevation} site={loc.site} selfId={target.id} name={name} isVolcano={target.type === "volcano"} onSelect={onSelect} />;
  }
}

function GeoLocation({
  doc,
  at,
  elevation,
  site,
  selfId,
  name,
  isVolcano,
  onSelect,
  height,
}: {
  doc: NetworkDocument;
  at: LonLat;
  elevation: number | null;
  site: Site | null;
  selfId: string;
  name: string;
  isVolcano: boolean;
  onSelect?: (id: string) => void;
  height?: "inset";
}) {
  const t = useT(registryMessages);
  const volcano = isVolcano ? null : summitFor(doc, at, site);
  const n = neighbours(doc, at, site, volcano);
  const points: MapPoint[] = [{ id: selfId, name, kind: isVolcano ? "volcano" : site ? mapKind(site) : "station", lon: at.lon, lat: at.lat, status: "facility" }];
  if (n.volcano) points.push({ id: n.volcano.id, name: n.volcano.display_name, kind: "volcano", lon: (n.volcano.placement as LonLat).lon, lat: (n.volcano.placement as LonLat).lat, status: "facility", faint: true });
  for (const s of [n.hub, n.post]) if (s) points.push({ id: s.id, name: siteLabel(s), kind: mapKind(s), lon: (s.placement as LonLat).lon, lat: (s.placement as LonLat).lat, status: "facility", faint: true });
  const links: MapLink[] = n.hub ? [{ id: `${selfId}>${n.hub.id}`, fromId: selfId, toId: n.hub.id, kind: doc.links.find((l) => l.from_site_id === selfId)?.kind ?? "" }] : [];
  const rel = volcano ? fromSummit(volcano.placement as LonLat, at) : null;
  const summitText = volcano
    ? rel
      ? t("locSummit", { distance: `${formatNumber(rel.km, { maximumFractionDigits: rel.km < 10 ? 1 : 0 })} km`, direction: t(`dir_${rel.direction}` as Key), volcano: volcano.display_name })
      : t("locAtSummit", { volcano: volcano.display_name })
    : null;
  const textAlt = [`${coord(at.lat, "S", "N")}, ${coord(at.lon, "W", "E")}`, elevation !== null ? `${formatNumber(elevation)} m` : null, summitText].filter(Boolean).join(" · ");
  return (
    <div className={height === "inset" ? "" : "grid gap-4 lg:grid-cols-[3fr_2fr]"}>
      <GeoMap label={`${t("locMap", { name })}. ${textAlt}`} points={points} links={links} hiddenCount={0} selectedId={selfId} onSelect={onSelect} />
      {height !== "inset" && (
        <dl className="grid grid-cols-[auto_1fr] content-start gap-x-4 gap-y-2 text-sm">
          <dt className="text-fg-muted">{t("locCoordinates")}</dt>
          <dd className="font-mono text-fg">{`${coord(at.lat, "S", "N")}, ${coord(at.lon, "W", "E")}`}</dd>
          {elevation !== null && (
            <>
              <dt className="text-fg-muted">{t("locElevation")}</dt>
              <dd className="text-fg">{`${formatNumber(elevation)} m`}</dd>
            </>
          )}
          {summitText && (
            <>
              <dt className="text-fg-muted">{t("locFromSummit")}</dt>
              <dd className="text-fg">{summitText}</dd>
            </>
          )}
          {n.hub && (
            <>
              <dt className="text-fg-muted">{t("locHub")}</dt>
              <dd className="text-fg">{siteLabel(n.hub)}</dd>
            </>
          )}
          {n.post && (
            <>
              <dt className="text-fg-muted">{t("locNearestPost")}</dt>
              <dd className="text-fg">{siteLabel(n.post)}</dd>
            </>
          )}
        </dl>
      )}
    </div>
  );
}

function RoomLocation({ doc, room, building, x, y, assetId }: { doc: NetworkDocument; room: Site; building: Site | null; x: number | null; y: number | null; assetId: string | null }) {
  const t = useT(registryMessages);
  const rooms = building ? roomsOf(doc, building.id) : [room];
  const planRooms: PlanRoom[] = rooms.map((r) => ({
    id: r.id,
    name: r.display_name,
    kind: r.plan?.use ? t(`use.${r.plan.use}` as Key) : "",
    x: r.placement.x ?? 0,
    y: r.placement.y ?? 0,
    w: r.plan?.width_m ?? 1,
    d: r.plan?.depth_m ?? 1,
  }));
  // The asset is marked in its real state, so the plan's legend and summary stay true.
  const asset = assetId ? doc.assets.find((a) => a.id === assetId) : undefined;
  const TONE: Record<string, PlanAsset["tone"]> = { installed: "ok", in_stock: "info", in_repair: "bad", decommissioned: "neutral" };
  const planAssets: PlanAsset[] =
    asset && x !== null && y !== null ? [{ id: asset.id, label: asset.asset_tag, roomId: room.id, x, y, tone: TONE[asset.lifecycle] ?? "neutral", state: lifecycleLabel(asset.lifecycle) }] : [];
  const bName = building ? building.display_name : room.display_name;
  const words = x !== null && y !== null ? t("locRoomAt", { room: room.display_name, building: bName, x: formatNumber(x), y: formatNumber(y) }) : t("locRoom", { room: room.display_name, building: bName });
  const bGeo = building && building.placement.kind === "geo" && typeof building.placement.lon === "number" && typeof building.placement.lat === "number";
  return (
    <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
      <div>
        <p className="mb-2 text-sm text-fg">{words}</p>
        <FloorPlan rooms={planRooms} assets={planAssets} selectedRoomId={room.id} />
      </div>
      {bGeo && building && (
        <div>
          <p className="mb-2 text-xs text-fg-muted">{t("locInset", { building: building.display_name })}</p>
          <GeoLocation doc={doc} at={{ lon: building.placement.lon!, lat: building.placement.lat! }} elevation={building.placement.elevation_m ?? null} site={building} selfId={building.id} name={building.display_name} isVolcano={false} height="inset" />
        </div>
      )}
    </div>
  );
}

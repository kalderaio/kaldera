import { Link, useNavigate } from "react-router";
import { useMemo, useState } from "react";
import { hasGeo, hazardUnderlay, HazardFailed, HazardLegend, HazardToggle, useHazardMaps, zoneAt, type NetworkDocument } from "@openkaldera/registry";
import { ageText, Card, CardHeader, FillHeight, freshnessLabel, GeoMap, StatusLegend, type Freshness, type MapPoint } from "@openkaldera/ui";
import type { Station } from "./model";
import { useET, volcanoLink } from "./shared";

export function StationMap({ doc, volcano, name, stations, wall }: { doc: NetworkDocument | undefined; volcano: string; name: string; stations: Station[]; wall: boolean }) {
  const t = useET();
  const navigate = useNavigate();
  const hazards = useHazardMaps([volcano]);
  const [zones, setZones] = useState(true);
  const shown = zones ? hazards.maps : [];
  const underlay = useMemo(() => hazardUnderlay(zones ? hazards.maps : []), [zones, hazards.maps]);
  const inZone = (p: { lon: number; lat: number }) => shown.map((m) => zoneAt(m, p)?.name).find(Boolean);
  const summit = doc?.volcanoes.find((v) => v.id === volcano)?.placement;
  const points: MapPoint[] = stations.flatMap(({ site, code, state }) =>
    hasGeo(site.placement)
      ? [{ id: site.id, name: code || site.display_name, kind: "station" as const, lon: site.placement.lon, lat: site.placement.lat, status: "facility" as const, freshness: state?.status ?? "unknown", detail: [ageText(state?.age ?? null, state?.status ?? "unknown"), inZone(site.placement)].filter(Boolean).join(", ") }]
      : [],
  );
  const drawn = points.length > 0;
  if (summit && hasGeo(summit)) points.push({ id: volcano, name, kind: "volcano", lon: summit.lon, lat: summit.lat, status: "facility" });
  return (
    <Card className="flex flex-col overflow-hidden lg:min-h-0 lg:flex-1">
      <CardHeader title={t("mapTitle")} actions={<span className="flex items-center gap-3">{!wall && hazards.maps.length > 0 && <HazardToggle on={zones} onChange={setZones} />}<Link to={volcanoLink("/network", volcano)} className="text-sm text-link hover:underline">{t("openMap")}</Link></span>} />
      {drawn ? (
        <div className="flex flex-col gap-2 p-3 lg:min-h-0 lg:flex-1">
          <FillHeight fallback={0} min={120}>
            {(height) => <GeoMap height={height || undefined} label={t("mapLabel", { name })} points={points} links={[]} underlay={underlay} hiddenCount={stations.length - (points.length - (summit && hasGeo(summit) ? 1 : 0))} onSelect={(id) => id !== volcano && navigate(`/network/sites/${encodeURIComponent(id)}`)} />}
          </FillHeight>
          <StatusLegend label={t("mapTitle")} items={(["ok", "late", "stopped", "unknown"] as Freshness[]).map((s) => ({ status: s, text: freshnessLabel(s) }))} />
          {hazards.failed && <HazardFailed />}
          <HazardLegend maps={shown} compact />
        </div>
      ) : (
        <p className="px-4 py-3 text-sm text-fg-muted">{doc ? t("noMap") : t("loading")}</p>
      )}
    </Card>
  );
}

import { useT } from "@openkaldera/app-sdk";
import { Container, ErrorState, Field, GeoMap, Input, Loading, MultiSelect, type MapPoint } from "@openkaldera/ui";
import { useFdsnStations } from "../api/volcanoSettings";
import { settingsMessages } from "../messages";
import { Num, type Edit } from "./fields";

const NEAR_KM = 60;

/** Every station the inventory knows; the volcano's stations are drawn solid, the rest faint. A click adds or removes one. */
export function StationsMap({ d, set, disabled }: Edit) {
  const t = useT(settingsMessages);
  const fdsn = useFdsnStations();
  const members = new Set(d.stations ?? []);
  const s = d.location?.summit;
  const known = new Set((fdsn.data ?? []).map((x) => x.code));
  // Stations far from the summit (another volcano's, a gateway's) would shrink the map to a dot: they are left out.
  const near = (x: { lat: number; lon: number }) => s?.lat === undefined || s.lon === undefined || Math.hypot((x.lat - s.lat) * 111, (x.lon - s.lon) * 111 * Math.cos((s.lat * Math.PI) / 180)) <= NEAR_KM;
  const points: MapPoint[] = (fdsn.data ?? [])
    .filter((x) => members.has(x.code) || near(x))
    .map((x) => ({
      id: x.code,
      name: x.code,
      lat: x.lat,
      lon: x.lon,
      kind: "station",
      status: members.has(x.code) ? "online" : "planned",
      faint: !members.has(x.code),
      detail: members.has(x.code) ? t("stationIn") : t("stationOut"),
    }));
  if (s?.lat !== undefined && s.lon !== undefined) points.push({ id: "summit", name: d.display_name || t("summit"), lat: s.lat, lon: s.lon, kind: "volcano", status: "facility" });
  const toggle = (code: string) => {
    if (disabled || code === "summit") return;
    set((v) => {
      const cur = v.stations ?? [];
      return { ...v, stations: cur.includes(code) ? cur.filter((x) => x !== code) : [...cur, code].sort() };
    });
  };
  const missing = [...members].filter((c) => fdsn.data && !known.has(c));
  return (
    <Container title={t("stationsTitle")} description={t("stationsDescription", { n: members.size })} flush>
      {fdsn.isError ? (
        <div className="p-5">
          <ErrorState error={fdsn.error} onRetry={() => fdsn.refetch()} />
        </div>
      ) : fdsn.isPending ? (
        <Loading label={t("loading")} />
      ) : points.length === 0 ? (
        <p className="p-5 text-sm text-fg-muted">{t("noStationsKnown")}</p>
      ) : (
        <GeoMap label={t("stationsTitle")} points={points} links={[]} hiddenCount={0} onSelect={toggle} />
      )}
      <div className="flex flex-col gap-1.5 border-t border-line px-5 py-3">
        <MultiSelect
          label={t("stationsTitle")}
          options={[...new Set([...known, ...members])].sort().map((c) => ({ value: c, label: c }))}
          value={[...members].sort()}
          onChange={(stations) => set((v) => ({ ...v, stations }))}
          disabled={disabled}
        />
        {members.size === 0 && <p className="text-sm text-fg-muted">{t("noStationsPicked")}</p>}
        {missing.length > 0 && <p className="text-xs text-warn">{t("stationsMissing", { count: missing.length, codes: missing.join(", ") })}</p>}
      </div>
    </Container>
  );
}

export function Identity({ d, set, disabled }: Edit) {
  const t = useT(settingsMessages);
  const s = d.location?.summit ?? {};
  const summit = (k: "lat" | "lon" | "elevation_m", v: number | undefined) => set((x) => ({ ...x, location: { ...x.location, summit: { ...x.location?.summit, [k]: v } } }));
  return (
    <Container title={t("identityTitle")}>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-2">
        <div className="col-span-2">
          <Field label={t("displayName")}>
            <Input value={d.display_name ?? ""} disabled={disabled} onChange={(e) => set((x) => ({ ...x, display_name: e.target.value }))} />
          </Field>
        </div>
        <Field label={t("timeZoneOf")}>
          <Input value={d.timezone ?? ""} disabled={disabled} onChange={(e) => set((x) => ({ ...x, timezone: e.target.value.trim() }))} />
        </Field>
        <Num label={t("summitLat")} value={s.lat} onChange={(v) => summit("lat", v)} disabled={disabled} />
        <Num label={t("summitLon")} value={s.lon} onChange={(v) => summit("lon", v)} disabled={disabled} />
        <Num label={t("summitElevation")} value={s.elevation_m} onChange={(v) => summit("elevation_m", v)} disabled={disabled} step="1" />
        <Num label={t("mainsHz")} hint={t("mainsHint")} value={d.waveforms?.mains_hz} onChange={(v) => set((x) => ({ ...x, waveforms: v === undefined ? undefined : { ...x.waveforms, mains_hz: v } }))} disabled={disabled} step="1" />
      </div>
    </Container>
  );
}

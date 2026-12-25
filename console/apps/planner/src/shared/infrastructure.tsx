import { useMemo } from "react";
import { Link } from "react-router";
import { Cpu, MapPin, Package, Radio, type LucideIcon } from "lucide-react";
import { siteLocation, useNetwork } from "@openkaldera/registry";
import { usePT } from "./text";
import { useStations } from "./usePlanner";

/** A registry object a task or schedule is about, with where it opens in the other apps. */
export type InfraRef = { kind: "station" | "site" | "asset" | "instrument"; id: string; label: string; detail: string; href: string };

const ICON: Record<InfraRef["kind"], LucideIcon> = { station: Radio, site: MapPin, asset: Package, instrument: Cpu };

/**
 * The registry's places and equipment, for pickers and links. Stations open in Stations, other places in Network,
 * assets in Assets, and an instrument (which has no page of its own) at its place.
 */
export function useInfrastructure() {
  const net = useNetwork();
  const stations = useStations();
  return useMemo(() => {
    const doc = net.data;
    const sites = (doc?.sites ?? []).filter((s) => !s.retired_at && !s.planned_only);
    const siteById = new Map(sites.map((s) => [s.id, s]));
    const siteHref = (id: string) => {
      const s = siteById.get(id);
      return s?.kind === "station" && s.code ? `/stations/${encodeURIComponent(s.code)}` : `/network/sites/${encodeURIComponent(id)}`;
    };
    const placeLabel = (id: string) => (doc ? siteLocation(doc, id) : id);
    const assets = new Map<string, InfraRef & { siteId: string }>();
    for (const a of doc?.assets ?? []) {
      if (a.lifecycle === "decommissioned") continue;
      assets.set(a.id, { kind: "asset", id: a.id, label: `${a.asset_tag} · ${a.model}`, detail: a.site_id ? placeLabel(a.site_id) : "", href: `/assets/${encodeURIComponent(a.id)}`, siteId: a.site_id ?? "" });
    }
    for (const i of doc?.instruments ?? []) {
      assets.set(i.id, { kind: "instrument", id: i.id, label: `${i.model}`, detail: placeLabel(i.site_id), href: siteHref(i.site_id), siteId: i.site_id });
    }
    const stationSite = new Map(sites.filter((s) => s.kind === "station" && s.code).map((s) => [s.code!, s.id]));
    const station = (code: string): InfraRef => ({ kind: "station", id: code, label: stations.label(code), detail: "", href: `/stations/${encodeURIComponent(code)}` });
    const site = (id: string): InfraRef => {
      const s = siteById.get(id);
      if (s?.kind === "station" && s.code) return station(s.code);
      return { kind: "site", id, label: s ? placeLabel(id) : id, detail: "", href: siteHref(id) };
    };
    const asset = (id: string): InfraRef => assets.get(id) ?? { kind: "asset", id, label: id, detail: "", href: `/assets/${encodeURIComponent(id)}` };
    /** A schedule's place by its key (a station code, or a site id): a short code, a name and a full label. */
    const place = (key: string) => {
      const s = siteById.get(key);
      if (s && !(s.kind === "station" && s.code)) return { short: s.display_name, name: placeLabel(key), label: placeLabel(key), href: siteHref(key) };
      const code = s?.code ?? key;
      return { short: code, name: stations.nameOf(code), label: stations.label(code), href: `/stations/${encodeURIComponent(code)}` };
    };
    return {
      ready: !!doc,
      place,
      /** Places that are not stations: posts, offices, repeaters, rooms and depots. */
      places: sites.filter((s) => s.kind !== "station").map((s) => ({ value: s.id, label: placeLabel(s.id) })).sort((a, b) => a.label.localeCompare(b.label)),
      /** Every place, stations first by code. */
      allPlaces: sites
        .map((s) => ({ value: s.id, label: s.kind === "station" && s.code ? stations.label(s.code) : placeLabel(s.id), station: s.kind === "station" }))
        .sort((a, b) => Number(b.station) - Number(a.station) || a.label.localeCompare(b.label)),
      /** Assets and instruments, optionally only those at one place. */
      equipment: (at?: string) =>
        [...assets.values()].filter((a) => !at || a.siteId === at).map((a) => ({ value: a.id, label: a.detail && !at ? `${a.label} — ${a.detail}` : a.label, kind: a.kind })).sort((a, b) => a.label.localeCompare(b.label)),
      siteOfStation: (code: string) => stationSite.get(code) ?? "",
      station,
      site,
      asset,
    };
  }, [net.data, stations]);
}

/** Links to the stations, places and equipment a task or schedule names, each opening in its own app. */
export function InfraLinks({ refs, empty = "—" }: { refs: InfraRef[]; empty?: string }) {
  const t = usePT();
  // A station's site names the same station as its code: show it once.
  refs = refs.filter((r, i) => refs.findIndex((x) => x.kind === r.kind && x.id === r.id) === i);
  if (refs.length === 0) return <span className="text-fg-subtle">{empty}</span>;
  return (
    <ul className="flex flex-col gap-1">
      {refs.map((r) => {
        const Icon = ICON[r.kind];
        return (
          <li key={`${r.kind}:${r.id}`} className="flex min-w-0 items-start gap-1.5">
            <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-fg-muted" />
            <span className="min-w-0">
              <Link to={r.href} className="text-link hover:underline">
                <span className="sr-only">{t(`infra_${r.kind}`)}: </span>
                {r.label}
              </Link>
              {r.detail && <span className="block truncate text-xs text-fg-muted">{r.detail}</span>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** What a schedule is grouped and filtered by: its station, or its place when that is not a station. */
export const placeKey = (s: { station: string; site_id: string }) => s.station || s.site_id;

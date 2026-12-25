import type { NetworkDocument, Site } from "@openkaldera/registry";

const geo = (lon: number, lat: number) => ({ kind: "geo" as const, lon, lat });
const site = (id: string, kind: Site["kind"], display_name: string, lon: number, lat: number, extra: Partial<Site> = {}): Site => ({
  id, kind, display_name, roles: [], name: "", station_name: "", parent_id: "", owner_unit_id: "", monitors: [], network_code: "", code: "", disciplines: [], plan: null,
  placement: geo(lon, lat), classification: "internal", planned_only: false, ...extra,
});
const station = (code: string, name: string, lon: number, lat: number) => site(`site-${code.toLowerCase()}`, "station", name, lon, lat, { code, network_code: "XX", roles: ["instrument-host"] });
const link = (id: string, kind: string, from: string, to: string) => ({ id, name: "", kind, from_site_id: from, to_site_id: to, probe: null });

/** The network the preview shows when the registry does not answer: the demo's six stations, three posts and an office. */
export const FALLBACK_NETWORK: NetworkDocument = {
  organization: { id: "org", display_name: "Observatory" },
  units: [],
  volcanoes: [{ id: "volcano", name: "", display_name: "Volcano", gvp_number: "", country: "", type: "stratovolcano", placement: geo(100.4457, -7.5407), classification: "public" }],
  networks: [],
  sites: [
    site("site-office", "office", "Operations centre", 100.38, -7.78, { roles: ["operations-centre", "data-centre"] }),
    site("site-post-north", "post", "Post North", 100.38, -7.53, { roles: ["staffed-post", "telemetry-hub"] }),
    site("site-post-south", "post", "Post South", 100.43, -7.6, { roles: ["staffed-post", "telemetry-hub"] }),
    site("site-post-east", "post", "Post East", 100.47, -7.5, { roles: ["staffed-post", "telemetry-hub"] }),
    station("ST01", "Summit west", 100.4368, -7.5462),
    station("ST02", "Summit east", 100.4621, -7.5216),
    station("ST03", "Southern flank", 100.471, -7.559),
    station("ST04", "Northern flank", 100.429, -7.5105),
    station("ST05", "South valley", 100.455, -7.585),
    station("ST06", "West valley", 100.41, -7.575),
  ],
  instruments: [],
  sensor_channels: [],
  links: [
    link("link-st01", "radio", "site-st01", "site-post-north"),
    link("link-st02", "radio", "site-st02", "site-post-east"),
    link("link-st03", "radio", "site-st03", "site-post-south"),
    link("link-st04", "radio", "site-st04", "site-post-north"),
    link("link-st05", "radio", "site-st05", "site-post-south"),
    link("link-st06", "radio", "site-st06", "site-post-south"),
    link("link-north", "radio", "site-post-north", "site-office"),
    link("link-south", "radio", "site-post-south", "site-office"),
    link("link-east", "cellular", "site-post-east", "site-office"),
  ],
  assets: [],
  acquisitions: [],
  gateways: [],
  events: [],
  attachments: [],
  datasets: [],
  manual_observations: [],
};

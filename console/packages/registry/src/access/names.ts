import { resourceName } from "@openkaldera/sdk";
import type { NetworkDocument, Site } from "../schema";

/** Stations outside any volcano are named under this placeholder, as the registry names them. */
export const NO_VOLCANO = "-";

/** A station's full name: the one its site carries, else built under the volcano the site monitors. */
export function stationResource(doc: Pick<NetworkDocument, "sites"> | null | undefined, code: string | null | undefined): string | undefined {
  if (!code) return undefined;
  const site = doc?.sites.find((s) => s.kind === "station" && s.code === code);
  return site?.station_name || resourceName("station", site?.monitors[0] ?? NO_VOLCANO, code);
}

/** A site's full name: the one it carries, else built from its id. */
export function siteResource(site: string | Pick<Site, "id" | "name"> | null | undefined): string | undefined {
  if (!site) return undefined;
  return typeof site === "string" ? resourceName("site", site) : site.name || resourceName("site", site.id);
}

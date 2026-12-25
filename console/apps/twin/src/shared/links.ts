import { useCurrentApp } from "@openkaldera/app-sdk";
import type { TwinNode } from "../api/schemas";

export const useBase = () => useCurrentApp()?.basePath ?? "/twin";

/** Where the owning app shows a node: the station, the place, the link list, the asset, the gateway. */
export function sourceHref(n: TwinNode): string | null {
  switch (n.kind) {
    case "station":
      return `/stations/${encodeURIComponent(n.station)}`;
    case "post":
    case "office":
    case "repeater":
      return `/network/sites/${encodeURIComponent(n.site_id)}`;
    case "power":
      return n.site_id ? `/network/sites/${encodeURIComponent(n.site_id)}` : null;
    case "link":
      return "/network/links";
    case "host":
      return `/assets/${encodeURIComponent(n.id.replace(/^host:/, ""))}`;
    case "gateway":
      return "/gateways";
    default:
      return null;
  }
}

export const plannerTaskHref = (id: string) => `/planner/tasks/${encodeURIComponent(id)}`;
export const plannerScheduleHref = (id: string) => `/planner/maintenance/${encodeURIComponent(id)}`;

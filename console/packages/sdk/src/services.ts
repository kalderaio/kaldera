import { format } from "@openkaldera/i18n";
import { sdkMessages } from "./messages";

/** Platform services the console manages. `prefix` is the proxy path used by the browser. */
export type ServiceInfo = {
  id: string;
  /** Display name and role in the current locale. */
  name: () => string;
  role: () => string;
  prefix: string;
  /** Health endpoints (/healthz, /readyz) are open and need no token. */
  open: true;
};

type Key = Parameters<typeof format<keyof (typeof sdkMessages)["en"]>>[1];

function service(id: string, key: string, prefix: string): ServiceInfo {
  return {
    id,
    name: () => format(sdkMessages, `name${key}` as Key),
    role: () => format(sdkMessages, `role${key}` as Key),
    prefix,
    open: true,
  };
}

/**
 * Platform services only. Tenant apps are not probed here: they are listed by the data API catalog (Tenant apps)
 * and their health is the health service's "application" layer, so one that is not running is not a platform outage.
 */
export const PLATFORM_SERVICES: ServiceInfo[] = [
  service("ingest", "Ingest", "/api/ingest"),
  service("projector", "Projector", "/api/projector"),
  service("dataapi", "Dataapi", "/api/data"),
  service("device", "Device", "/api/device"),
  service("iam", "Iam", "/api/iam"),
  service("registry", "Registry", "/api/registry"),
  service("fdsnws", "Fdsnws", "/api/fdsnws"),
  service("wavearchive", "Wavearchive", "/api/wavearchive"),
  service("health", "Health", "/api/health"),
  service("seedlink", "Seedlink", "/api/seedlink"),
  service("qc", "Qc", "/api/qc"),
];

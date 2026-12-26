import type { AppDefinition } from "@openkaldera/app-sdk";
import { app as access } from "@openkaldera/app-access";
import { app as acquisition } from "@openkaldera/app-acquisition";
import { app as assessment } from "@openkaldera/app-assessment";
import { app as assets } from "@openkaldera/app-assets";
import { app as assistant } from "@openkaldera/app-assistant";
import { app as audit } from "@openkaldera/app-audit";
import { app as cameras } from "@openkaldera/app-cameras";
import { app as catalog } from "@openkaldera/app-catalog";
import { app as correlate } from "@openkaldera/app-correlate";
import { app as data } from "@openkaldera/app-data";
import { app as eruption } from "@openkaldera/app-eruption";
import { app as eventStreams } from "@openkaldera/app-event-streams";
import { app as help } from "@openkaldera/app-help";
import { app as helloWorld } from "@openkaldera/app-hello-world";
import { app as network } from "@openkaldera/app-network";
import { app as overview } from "@openkaldera/app-overview";
import { app as services } from "@openkaldera/app-services";
import { app as logs } from "@openkaldera/app-logs";
import { app as stations } from "@openkaldera/app-stations";
import { app as storage } from "@openkaldera/app-storage";
import { app as surveys } from "@openkaldera/app-surveys";
import { app as updates } from "@openkaldera/app-updates";
import { app as tenantApps } from "@openkaldera/app-tenant-apps";
import { app as streamHealth } from "@openkaldera/app-stream-health";
import { app as gateways } from "@openkaldera/app-gateways";
import { app as rsam } from "@openkaldera/app-rsam";
import { app as live } from "@openkaldera/app-live";
import { app as picker } from "@openkaldera/app-picker";
import { app as settings } from "@openkaldera/app-settings";
import { app as planner } from "@openkaldera/app-planner";
import { app as broadcast } from "@openkaldera/app-broadcast";
import { app as aviation } from "@openkaldera/app-aviation";
import { app as lahar } from "@openkaldera/app-lahar";
import { app as gas } from "@openkaldera/app-gas";
import { app as thermal } from "@openkaldera/app-thermal";
import { app as infrasound } from "@openkaldera/app-infrasound";
import { app as similarity } from "@openkaldera/app-similarity";
import { app as forecast } from "@openkaldera/app-forecast";
import { app as obslog } from "@openkaldera/app-obslog";
import { app as alarms } from "@openkaldera/app-alarms";
import { app as notebooks } from "@openkaldera/app-notebooks";
import { app as deformation } from "@openkaldera/app-deformation";
import { app as developer } from "@openkaldera/app-developer";
import { app as twin } from "@openkaldera/app-twin";

/**
 * First-party apps compiled into this console. To add one: create apps/<id> (copy apps/hello-world), add it to
 * the workspace, and list it here. Third-party apps are installed at runtime from the App catalog instead.
 */
export const FIRST_PARTY_APPS: AppDefinition[] = [
  overview,
  eruption,
  network,
  twin,
  gateways,
  acquisition,
  streamHealth,
  live,
  cameras,
  picker,
  similarity,
  forecast,
  assessment,
  deformation,
  planner,
  broadcast,
  aviation,
  lahar,
  gas,
  thermal,
  infrasound,
  obslog,
  correlate,
  alarms,
  assistant,
  notebooks,
  assets,
  stations,
  updates,
  data,
  surveys,
  services,
  logs,
  eventStreams,
  storage,
  tenantApps,
  rsam,
  access,
  audit,
  settings,
  catalog,
  developer,
  help,
  // The template for new apps (copy apps/hello-world); shown only in development.
  ...(import.meta.env.DEV ? [helloWorld] : []),
];

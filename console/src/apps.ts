import type { AppDefinition } from "@kalderaio/app-sdk";
import { app as access } from "@kalderaio/app-access";
import { app as acquisition } from "@kalderaio/app-acquisition";
import { app as assessment } from "@kalderaio/app-assessment";
import { app as assets } from "@kalderaio/app-assets";
import { app as assistant } from "@kalderaio/app-assistant";
import { app as audit } from "@kalderaio/app-audit";
import { app as cameras } from "@kalderaio/app-cameras";
import { app as catalog } from "@kalderaio/app-catalog";
import { app as data } from "@kalderaio/app-data";
import { app as eventStreams } from "@kalderaio/app-event-streams";
import { app as help } from "@kalderaio/app-help";
import { app as helloWorld } from "@kalderaio/app-hello-world";
import { app as network } from "@kalderaio/app-network";
import { app as overview } from "@kalderaio/app-overview";
import { app as services } from "@kalderaio/app-services";
import { app as logs } from "@kalderaio/app-logs";
import { app as stations } from "@kalderaio/app-stations";
import { app as storage } from "@kalderaio/app-storage";
import { app as surveys } from "@kalderaio/app-surveys";
import { app as updates } from "@kalderaio/app-updates";
import { app as tenantApps } from "@kalderaio/app-tenant-apps";
import { app as streamHealth } from "@kalderaio/app-stream-health";
import { app as gateways } from "@kalderaio/app-gateways";
import { app as rsam } from "@kalderaio/app-rsam";
import { app as live } from "@kalderaio/app-live";
import { app as picker } from "@kalderaio/app-picker";
import { app as settings } from "@kalderaio/app-settings";
import { app as planner } from "@kalderaio/app-planner";
import { app as broadcast } from "@kalderaio/app-broadcast";
import { app as aviation } from "@kalderaio/app-aviation";
import { app as lahar } from "@kalderaio/app-lahar";
import { app as gas } from "@kalderaio/app-gas";
import { app as thermal } from "@kalderaio/app-thermal";
import { app as infrasound } from "@kalderaio/app-infrasound";
import { app as similarity } from "@kalderaio/app-similarity";
import { app as forecast } from "@kalderaio/app-forecast";
import { app as obslog } from "@kalderaio/app-obslog";
import { app as alarms } from "@kalderaio/app-alarms";
import { app as notebooks } from "@kalderaio/app-notebooks";
import { app as deformation } from "@kalderaio/app-deformation";
import { app as developer } from "@kalderaio/app-developer";
import { app as twin } from "@kalderaio/app-twin";

/**
 * First-party apps compiled into this console. To add one: create apps/<id> (copy apps/hello-world), add it to
 * the workspace, and list it here. Third-party apps are installed at runtime from the App catalog instead.
 */
export const FIRST_PARTY_APPS: AppDefinition[] = [
  overview,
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
